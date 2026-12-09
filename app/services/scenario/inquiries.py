"""关卡询问。每位玩家每关串行执行，整次刷新成功后才替换可见结果。"""
import logging
import time
from copy import deepcopy
from uuid import uuid4

from sqlalchemy import select, update

from app.db.base import async_session_factory
from app.models.scenario_domain import Scenario, ScenarioChallengeRun, ScenarioRosterAbility, ScenarioRosterProgress
from app.services.llm.gateway import Billing, billing_scope, stage_settlement
from app.services.guess.pipeline import VERIFY_FAIL_MISSING, run_guess_matching, run_guess_split, run_guess_verification
from app.services.scenario.views import public_cards, public_guess_rounds


async def abilities(db, level_id):
    rows = await db.scalars(select(ScenarioRosterAbility).where(
        ScenarioRosterAbility.roster_id == level_id
    ).order_by(ScenarioRosterAbility.position))
    return [dict(name=a.name, effect=a.effect, detail=a.detail) for a in rows]


def aligned(previous, arts):
    # 同一位置已揭示的文字保留到主动刷新，未揭示的位置使用当前答案。
    result = []
    for i, art in enumerate(arts):
        card = deepcopy(previous[i]) if i < len(previous) else {}
        if not card.get("cracked"):
            card.update(name=art["name"], effect=art["effect"], cracked=False)
        result.append({**card, "index": i + 1})
    return result


def active(job):
    return bool(job and job.get("token") and time.time() < job["expires"])


def panel(progress, arts, revision):
    job = (progress.inquiry_job if progress else None) or {}
    busy = active(job)
    error = job.get("error", "")
    if job.get("token") and not busy:
        error = "询问已中断，请重试。"
    cards = aligned(progress.cracked_cards if progress else [], arts)
    visible = public_cards(cards)
    for item, card in zip(visible, cards, strict=True):
        if card.get("missing"):
            item["missing"] = card["missing"]
    return dict(
        attempts=progress.attempts if progress else 0, cracked_cards=visible, guess_rounds=public_guess_rounds(progress.guess_rounds if progress else []),
        guess_credits=progress.guess_credits if progress else 0,
        needs_refresh=bool(progress and progress.operations and progress.synced_revision != revision),
        job=dict(done=job["done"], total=job["total"]) if busy else None, error=error,
    )


async def unlock(db, progress, revision):
    if progress.cracked_cards and all(c.get("cracked") for c in progress.cracked_cards):
        await db.execute(update(ScenarioChallengeRun).where(
            ScenarioChallengeRun.roster_id == progress.roster_id,
            ScenarioChallengeRun.challenger_id == progress.challenger_id,
            ScenarioChallengeRun.text_unlocked.is_(False),
            ScenarioChallengeRun.scenario_snapshot["ability_revision"].as_integer() == revision,
        ).values(text_unlocked=True))


async def apply_operation(operation, arts, cards, rounds, trace):
    if operation["kind"] == "verify":
        async def checked(_, verdict):
            if verdict.get("missing") == VERIFY_FAIL_MISSING:
                raise RuntimeError("verification failed")

        await run_guess_verification(
            history=[r["text"] for r in rounds], comments=[r["comments"] for r in rounds],
            abilities=arts, cards=cards, round_no=len(rounds), trace_context=trace, on_result=checked,
        )
        return

    atoms = await run_guess_split(operation["text"])
    matches = await run_guess_matching(items=atoms, abilities=arts, cards=cards, trace_context=trace)
    if any(m["status"] != "complete" for m in matches):
        raise RuntimeError("matching failed")
    groups = {}
    for match in matches:
        index = match["card_index"]
        card = cards[index - 1]
        item = dict(text=match["text"], verdict=match["verdict"])
        groups.setdefault(index, []).append(item)
        card.setdefault("feedback", []).append(dict(**item, round=operation["id"]))
        if item["verdict"] in ("是", "部分是") and item["text"] not in card.get("matched", []):
            card.setdefault("matched", []).append(item["text"])
    rounds.append(dict(id=operation["id"], text=operation["text"], status="complete",
                       comments=[dict(index=i, items=items) for i, items in groups.items()]))


def new_job(kind, text, revision, count):
    return dict(token=uuid4().hex, operation=dict(kind=kind, text=text, id=uuid4().hex),
                revision=revision, done=0, total=count, expires=time.time() + 1800)


async def fail_job(key, token, billing=None):
    async with async_session_factory() as db:
        p = await db.get(ScenarioRosterProgress, key, with_for_update=True)
        if p and (p.inquiry_job or {}).get("token") == token:
            p.inquiry_job = {"error": "询问未完成，原结果和次数已保留，请重试。"}
            if billing is not None:
                stage_settlement(db, Billing(billing.action, billing.user), finish=True)
            await db.commit()


async def run_inquiry(level_id, user_id, token):
    key = (level_id, user_id)
    billing = None
    try:
        async with async_session_factory() as db:
            p = await db.get(ScenarioRosterProgress, key)
            job = (p.inquiry_job if p else None) or {}
            if job.get("token") != token or not active(job):
                return
            arts = await abilities(db, level_id)
            op = job["operation"]
            replay = op["kind"] == "refresh"
            steps = p.operations if replay else [op]
            cards = aligned([] if replay else p.cracked_cards, arts)
            rounds = [] if replay else deepcopy(p.guess_rounds)

        with billing_scope(f"inquiry:{token}", user_id) as billing:
            for n, step in enumerate(steps, 1):
                billing.prefix = f"step-{n}"
                await apply_operation(step, arts, cards, rounds, {"kind": "scenario", "trace_id": str(level_id)})
                async with async_session_factory() as db:
                    level = await db.get(Scenario, level_id, with_for_update=True)
                    p = await db.get(ScenarioRosterProgress, key, with_for_update=True)
                    if (p.inquiry_job or {}).get("token") != token:
                        return
                    if level.ability_revision != job["revision"] or not active(p.inquiry_job):
                        raise RuntimeError("stale inquiry")
                    if n < len(steps):
                        p.inquiry_job = {**job, "done": n, "expires": time.time() + 1800}
                    else:
                        if replay or not p.operations:
                            p.synced_revision = level.ability_revision
                        if not replay:
                            p.operations = [*p.operations, op]
                            if op["kind"] == "guess":
                                p.guess_credits -= 1
                                p.guess_history = [*p.guess_history, op["text"]]
                        p.cracked_cards = cards
                        p.guess_rounds = rounds
                        p.inquiry_job = None
                        await unlock(db, p, level.ability_revision)
                        stage_settlement(db, billing, finish=True)
                    await db.commit()
    except Exception:
        logging.getLogger(__name__).exception("level inquiry failed")
        await fail_job(key, token, billing)
