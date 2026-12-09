"""小天下集挑战的后台编排：预推演分支裁决、推演骨架、三段隔离转写、猜词配对与主动检定。

由 `app.core.tasks.dispatch`（inline 模式）或 arq worker 经 `tasks_registry` 按名调用；
与 HTTP 壳（api/routes/scenario_domain）只通过 dispatch/注册表衔接，不反向依赖路由层。

策略落库后 deduction 先裁定分支，再生成骨架；narration 三路独立转写，按骨架结算，缺失正文单路补写。
旧逐对裁定/战场裁定代码保留用于回滚，不在主链路调用。
"""

import asyncio
from time import time_ns
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select, update

from app.core.logger import get_logger
from app.core.tasks import dispatch
from app.db.base import async_session_factory
from app.models.scenario_domain import ScenarioChallengeRun, ScenarioRoster, ScenarioRosterProgress
from app.services.ability.adjudication import battle_trace, build_adjudication, render_battle_context
from app.services.ability.battle_ruling import arbitrate_battle
from app.services.ability.pair_comparison import compare_pair
from app.services.guess.pipeline import run_guess_matching, run_guess_split, run_guess_verification
from app.services.llm.reliability import ainvoke_with_reliability, astream_with_reliability
from app.services.llm.gateway import Billing, action_id, billing_scope, current_billing, stage_settlement
from app.services.nodes.ability.pair_judge import build_pair_judge_chain, render_pair_report
from app.services.nodes.scenario import (
    BattleSkeleton,
    build_scenario_battle_skeleton_llm,
    build_scenario_narration_challenger_stream_llm,
    build_scenario_narration_global_stream_llm,
    build_scenario_narration_guardian_stream_llm,
    render_outline,
    render_skeleton,
)
from app.services.scenario.narration_guard import narration_info, redact_ability_names
from app.services.scenario.stream import get_scenario_stream
from app.services.scenario.views import (
    guess_cards,
    public_derived,
    public_verdict,
    sees_all,
    visible_turn,
)

logger = get_logger("scenario_flows")
NARRATION_SIDES = ("global", "challenger", "guardian")
DEDUCTION_JOB = "scenario_deduction"
NARRATION_JOB = "scenario_narration"


async def enqueue_scenario_job(name: str, challenge_id: UUID) -> None:
    """任务阶段已落库，入队暂时失败时由恢复扫描补派。"""
    try:
        await dispatch(name, challenge_id)
    except Exception:
        logger.exception("scenario_job_dispatch_failed id=%s job=%s", challenge_id, name)


def _owns_scenario_job(challenge: ScenarioChallengeRun | None, claim: str) -> bool:
    return (
        challenge is not None and challenge.status == "resolving"
        and (challenge.derived or {}).get("scenario_job", {}).get("claimed_at") == claim
    )


async def _claim_scenario_job(db, challenge_id: UUID, name: str) -> tuple[ScenarioChallengeRun, str] | None:
    challenge = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
    if challenge is None or challenge.status != "resolving":
        return None
    if (name == NARRATION_JOB) != bool(challenge.deduction_json):
        return None
    derived = challenge.derived or {}
    job = derived.get("scenario_job", {})
    if job and (job.get("name") != name or job.get("claimed_at")):
        return None
    claim = now().isoformat()
    challenge.derived = {**derived, "scenario_job": {"name": name, "claimed_at": claim}}
    await db.commit()
    return challenge, claim


def battle_billing(challenge: ScenarioChallengeRun) -> str:
    return (challenge.derived or {}).get("llm_action") or f"battle:{challenge.id}"


def finish_battle_billing(db, challenge: ScenarioChallengeRun) -> None:
    statuses = (challenge.derived or {}).get("narration_status", {})
    if challenge.status == "failed" or not {"repairing", "retrying"}.intersection(statuses.values()):
        stage_settlement(db, Billing(battle_billing(challenge), challenge.challenger_id), finish=True)


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _action_fact(name: str, strategy: str) -> str:
    """挑战者策略输入：空策略必须显式标为“未填写”，否则模型会把它当成“不行动”。"""
    if not strategy.strip():
        return f"挑战者奇人“{name}”未填写策略；请按其实力与胜利目标推演最直接的行动。"
    return f"挑战者奇人“{name}”执行行动意图：\n“{strategy}”"


def _battle_context(*, scenario: dict, roster: dict, challenger: dict, action: str) -> dict:
    """战场裁定节点的输入：与推演共享的开场/规则/胜利条件/双方策略。"""
    return {
        "volume": scenario.get("name", "小天下集卷"),
        "opening": scenario.get("background", ""),
        "rules": "\n".join(f"- {rule}" for rule in scenario.get("rules", [])) or "（无额外规则）",
        "victory_condition": scenario.get("victory_condition", ""),
        "judgement_rules": "\n".join(f"- {rule}" for rule in scenario.get("judgement_rules", [])) or "（无补充判定）",
        "challengers": [challenger],
        "action": action,
        "defenders": [roster],
        "brief": roster.get("guidance", ""),
    }


async def compare_scenario_abilities(
    challenger: list[dict],
    guardian: list[dict],
    challenge_id: UUID,
    *,
    context: dict | None = None,
) -> str:
    """逐对奇术比对后收束为战场裁定书；Redis 缓存优先，未命中在并发闸内调比对节点。

    `context` 为空（单测/无开场信息）时只返回逐对裁定，不调战场裁定节点。
    """
    if not challenger and not guardian:
        return ""
    pairs = [(left, right) for left in challenger for right in guardian]
    judge = build_pair_judge_chain()
    semaphore = asyncio.Semaphore(16)

    async def compare(left: dict, right: dict):
        try:
            return await compare_pair(
                left=left, right=right, judge=judge, semaphore=semaphore, challenge_id=challenge_id
            )
        except Exception:  # noqa: BLE001 - 比对不可用时仍可进入情景推演
            return None

    verdicts = [item for item in await asyncio.gather(*(compare(left, right) for left, right in pairs)) if item is not None]
    report = render_pair_report(verdicts)
    if context is None:
        return report
    # 无直接碰撞也走一次战场裁定：推演需要唯一时间线，叙述需要不含对手机制的旁观者记录
    return await arbitrate_battle(
        context=context,
        comparison_report=report or "（无直接碰撞，所有奇术按原文生效）",
        challenge_id=challenge_id,
    )


async def prepare_scenario_challenge(challenge_id: UUID) -> None:
    """旧入口创建的对局等待提交策略。"""
    async with async_session_factory() as db:
        await db.execute(
            update(ScenarioChallengeRun).where(
                ScenarioChallengeRun.id == challenge_id, ScenarioChallengeRun.status == "preparing",
            ).values(status="active")
        )
        await db.commit()


async def stream_narration(
    *, stream, side: str, chain, kwargs: dict, challenge_id: UUID | None, personal: bool = False,
) -> str:
    """全局按片段下发，侧别正文写完才下发。补写通过详情交付。"""
    channel, audience = ("deduction", "challenger") if side == "global" else ("narration", side)
    attempts = 2 if personal else 1
    operation = f"scenario_narration_{side}" + ("_owned" if personal else "")
    for number in range(attempts):
        parts: list[str] = []
        generation = f"{time_ns()}:{uuid4().hex}"
        sequence = 0
        if stream is not None:
            await stream.publish({"type": f"{channel}_reset", "side": audience, "generation": generation,
                                  "sequence": sequence}, replay=False)
        try:
            async for chunk in astream_with_reliability(
                chain, kwargs, operation=operation, require_text=True,
                trace_context=battle_trace(challenge_id), number=number,
            ):
                text = str(chunk)
                parts.append(text)
                if stream is not None and side == "global" and text:
                    sequence += 1
                    await stream.publish(
                        {"type": "deduction_chunk", "side": audience, "text": text, "generation": generation,
                         "sequence": sequence},
                        replay=False,
                    )
        except Exception:
            if stream is not None:
                await stream.publish({"type": f"{channel}_reset", "side": audience,
                                      "generation": f"{time_ns()}:{uuid4().hex}",
                                      "sequence": 0}, replay=False)
            if number + 1 == attempts:
                raise
            continue
        text = "".join(parts).strip()
        if not text:
            raise ValueError("转写正文为空")
        if stream is not None and side != "global":
            await stream.publish({"type": "narration_chunk", "side": side, "text": text, "generation": generation,
                                  "sequence": sequence + 1},
                                 replay=False)
        return text
    raise AssertionError("at least one attempt is required")


async def _failed_challenge(challenge_id: UUID, message: str, claim: str) -> None:
    async with async_session_factory() as db:
        result = await db.execute(update(ScenarioChallengeRun).where(
            ScenarioChallengeRun.id == challenge_id, ScenarioChallengeRun.status == "resolving",
            ScenarioChallengeRun.derived["scenario_job"]["claimed_at"].as_string() == claim,
        ).values(status="failed").returning(ScenarioChallengeRun))
        failed = result.scalar_one_or_none()
        if failed is not None:
            finish_battle_billing(db, failed)
        await db.commit()
    if failed is not None:
        await get_scenario_stream(challenge_id).publish({"type": "error", "status": "failed", "message": message})


def _committed_strategy(challenge: ScenarioChallengeRun) -> str:
    return next((message.get("text", "") for message in reversed(challenge.messages or [])
                 if message.get("role") == "challenger"), "")


async def generate_battle_skeleton(context: dict, adjudication: dict, challenge_id: UUID | None) -> BattleSkeleton:
    kwargs = {
        "battle_context": render_battle_context(context),
        "adjudication": str(adjudication.get("rendered", "")),
    }
    result = await ainvoke_with_reliability(
        build_scenario_battle_skeleton_llm(), kwargs, operation="scenario_battle_skeleton",
        trace_context=battle_trace(challenge_id),
    )
    if not isinstance(result, BattleSkeleton):
        raise RuntimeError("battle skeleton invalid")
    return result


async def run_scenario_deduction(challenge_id: UUID) -> None:
    """基于已提交的同一策略裁定分支并生成推演骨架。"""
    async with async_session_factory() as db:
        claimed = await _claim_scenario_job(db, challenge_id, DEDUCTION_JOB)
    if claimed is None:
        return
    challenge, claim = claimed
    try:
        challenger = challenge.challenger_snapshot
        adjudication = challenge.adjudication_json or {}
        strategy = _committed_strategy(challenge)
        action = _action_fact(challenger.get("character_name", "挑战者奇人"), strategy)
        context = _battle_context(scenario=challenge.scenario_snapshot, roster=challenge.roster_snapshot,
                                  challenger=challenger, action=action)

        if adjudication.get("strategy") != strategy:
            with billing_scope(battle_billing(challenge), challenge.challenger_id) as billing:
                adjudication = {**await build_adjudication(context, challenge_id), "strategy": strategy}
            async with async_session_factory() as db:
                challenge = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
                if not _owns_scenario_job(challenge, claim):
                    return
                challenge.adjudication_json = adjudication
                stage_settlement(db, billing)
                await db.commit()

        with billing_scope(battle_billing(challenge), challenge.challenger_id) as billing:
            skeleton = await generate_battle_skeleton(context, adjudication, challenge_id)

        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
            if not _owns_scenario_job(challenge, claim):
                return
            challenge.deduction_json = skeleton.model_dump()
            stage_settlement(db, billing)
            challenge.derived = {**challenge.derived, "scenario_job": {"name": NARRATION_JOB}}
            await db.commit()
    except Exception:
        logger.exception("scenario_deduction_failed id=%s", challenge_id)
        await _failed_challenge(challenge_id, "本次推演未能完成，请重新开始挑战。", claim)
        return
    await enqueue_scenario_job(NARRATION_JOB, challenge_id)


async def _narrate(challenge: ScenarioChallengeRun, side: str, *, stream=None, personal: bool = False) -> str:
    return await narrate_battle(
        scenario=challenge.scenario_snapshot, roster=challenge.roster_snapshot,
        challenger=challenge.challenger_snapshot, deduction=challenge.deduction_json or {},
        adjudication=challenge.adjudication_json or {}, strategy=_committed_strategy(challenge),
        side=side, stream=stream, challenge_id=challenge.id, personal=personal,
    )


async def narrate_battle(*, scenario: dict, roster: dict, challenger: dict, deduction: dict,
                         adjudication: dict, strategy: str, side: str,
                         challenge_id: UUID | None, stream=None, personal: bool = False) -> str:
    if side == "global":
        action = _action_fact(challenger.get("character_name", "挑战者奇人"), strategy)
        context = _battle_context(scenario=scenario, roster=roster, challenger=challenger, action=action)
        chain = build_scenario_narration_global_stream_llm()
        kwargs = {
            "battle_context": render_battle_context(context),
            "adjudication": str(adjudication.get("rendered", "")),
            "skeleton": render_skeleton(deduction),
        }
    else:
        items = [str(item).strip() for item in deduction.get(f"{side}_outline", []) if str(item).strip()]
        if not items:
            raise ValueError("侧视角大纲为空")
        if side == "challenger":
            own, opponent = challenger, roster
            chain = build_scenario_narration_challenger_stream_llm()
        else:
            own, opponent = roster, challenger
            chain = build_scenario_narration_guardian_stream_llm()
        names = [str(item.get("name", "")) for item in opponent.get("abilities", [])]
        kwargs = {
            "challenger_name": challenger.get("character_name", "挑战者奇人"),
            "guardian_name": roster.get("character_name", "刻印奇人"),
            "info": narration_info(scenario=scenario, self_side=own, opponent_side=opponent),
            "outline": redact_ability_names(render_outline(items), names),
            "repair": "",
        }
    return await stream_narration(stream=stream, side=side, chain=chain, kwargs=kwargs,
                                  challenge_id=challenge_id, personal=personal and side != "global")


async def run_scenario_narration(challenge_id: UUID) -> None:
    """三路各自生成，完成首轮后按骨架结算并保留有效正文。"""
    stream = get_scenario_stream(challenge_id)
    async with async_session_factory() as db:
        claimed = await _claim_scenario_job(db, challenge_id, NARRATION_JOB)
    if claimed is None:
        return
    challenge, claim = claimed
    try:
        derived = challenge.derived or {}
        if not derived.get("narration_done"):
            texts = {**derived.get("narration_texts", {}), "global": challenge.deduction_text or ""}
            missing = [side for side in NARRATION_SIDES if not texts.get(side, "").strip()]
            async with async_session_factory() as db:
                progress = await db.get(
                    ScenarioRosterProgress,
                    {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id},
                )
                roster = await db.get(ScenarioRoster, challenge.roster_id)
                owner_view = roster is not None and roster.owner_id == challenge.challenger_id
                god_live = challenge.text_unlocked if roster and roster.owner_id is None else sees_all(progress, challenge.roster_snapshot.get("abilities", []), owner_view=owner_view)

            async def save_lane(side: str) -> None:
                output_stream = stream if side != "global" or god_live else None
                with billing_scope(battle_billing(challenge), challenge.challenger_id) as billing:
                    text = await _narrate(challenge, side, stream=output_stream, personal=owner_view)
                async with async_session_factory() as db:
                    row = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
                    if not _owns_scenario_job(row, claim):
                        return
                    if side == "global":
                        row.deduction_text = text
                    else:
                        checkpoint = row.derived.get("narration_texts", {})
                        row.derived = {**row.derived, "narration_texts": {**checkpoint, side: text}}
                    stage_settlement(db, billing)
                    await db.commit()

            results = await asyncio.gather(*(save_lane(side) for side in missing), return_exceptions=True)
            for side, result in zip(missing, results, strict=True):
                if isinstance(result, BaseException):
                    logger.warning("scenario_narration_missing id=%s side=%s type=%s", challenge_id, side, type(result).__name__)

            async with async_session_factory() as db:
                challenge = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
                if not _owns_scenario_job(challenge, claim):
                    return
                saved = {**challenge.derived.get("narration_texts", {}), "global": challenge.deduction_text or ""}
                challenge.derived = {
                    **challenge.derived,
                    "narration_status": {side: "ready" if saved.get(side, "").strip() else "retrying" for side in NARRATION_SIDES},
                    "narration_done": True,
                }
                await db.commit()
        await _settle_if_ready(challenge_id, stream, claim)
    except Exception:
        logger.exception("scenario_narration_settlement_failed id=%s", challenge_id)
        await _failed_challenge(challenge_id, "本次推演未能完成，请重新开始挑战。", claim)


async def retry_scenario_narration(challenge_id: UUID, side: str) -> None:
    """独占领取缺失的正文，更新已结算回合，不重复发事件或计数。"""
    if side not in NARRATION_SIDES:
        raise ValueError(f"未知转写视角 {side}")
    async with async_session_factory() as db:
        challenge = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
        if challenge is None or challenge.status not in {"won", "lost"}:
            return
        derived = challenge.derived or {}
        states = derived.get("narration_status", {})
        if states.get(side) != "retrying":
            return
        claimed_at = now().isoformat()
        challenge.derived = {
            **derived,
            "narration_status": {**states, side: "repairing"},
            "narration_claims": {**derived.get("narration_claims", {}), side: claimed_at},
        }
        await db.commit()

    text = ""
    with billing_scope(battle_billing(challenge), challenge.challenger_id) as billing:
        billing.prefix = "repair"
        try:
            text = (await _narrate(challenge, side)).strip()
        except Exception:
            logger.warning("scenario_narration_retry_failed id=%s side=%s", challenge_id, side, exc_info=True)

    async with async_session_factory() as db:
        challenge = await db.get(ScenarioChallengeRun, challenge_id, with_for_update=True)
        if challenge is None or challenge.status not in {"won", "lost"}:
            return
        derived = challenge.derived or {}
        claims = dict(derived.get("narration_claims", {}))
        if claims.get(side) != claimed_at:
            return
        claims.pop(side)
        field = {"global": "omniscient", "challenger": "challenger_text", "guardian": "guardian_text"}[side]
        if text:
            challenge.messages = [
                {**message, field: text} if message.get("role") == "views" else message
                for message in challenge.messages
            ]
            if side == "global":
                challenge.deduction_text = text
        challenge.derived = {
            **derived,
            "narration_status": {**derived["narration_status"], side: "ready" if text else "unavailable"},
            "narration_claims": claims,
        }
        if text:
            stage_settlement(db, billing)
        finish_battle_billing(db, challenge)
        await db.commit()


async def _settle_if_ready(challenge_id: UUID, stream, claim: str) -> None:
    """首轮转写归档后结算一次，并派发缺失正文。"""
    async with async_session_factory() as db:
        level_run = (await db.execute(select(ScenarioChallengeRun.roster_id, ScenarioChallengeRun.challenger_id)
            .join(ScenarioRoster, ScenarioRoster.id == ScenarioChallengeRun.roster_id)
            .where(ScenarioChallengeRun.id == challenge_id, ScenarioRoster.owner_id.is_(None)))).one_or_none()
        if level_run is not None:
            # 与关卡看破解锁一致，先锁关卡进度再锁对局。
            await db.get(ScenarioRosterProgress, tuple(level_run), with_for_update=True)
        challenge = (await db.execute(select(ScenarioChallengeRun).where(ScenarioChallengeRun.id == challenge_id).with_for_update())).scalar_one_or_none()
        if not _owns_scenario_job(challenge, claim):
            return
        derived = challenge.derived or {}
        if not derived.get("narration_done"):
            return
        narration = derived.get("narration_texts") or {}
        challenger_view = str(narration.get("challenger", ""))
        guardian_view = str(narration.get("guardian", ""))
        deduction_data = dict(challenge.deduction_json or {})
        outcome = str(deduction_data.get("outcome", ""))
        if outcome not in {"achieved", "failed"}:
            raise RuntimeError("deduction_json.outcome 非法，拒绝结算")
        achieved = outcome == "achieved"
        deduction = challenge.deduction_text or ""
        turn = {
            "role": "views",
            "challenger_text": challenger_view,
            "guardian_text": guardian_view,
            "omniscient": deduction,
            **public_derived(achieved),
            "created_at": now().isoformat(),
        }
        challenge.messages = [*challenge.messages, turn]
        challenge.won = achieved
        challenge.finished_at = now()
        challenge.derived = {
            key: value
            for key, value in {**derived, "achieved": achieved}.items()
            if key not in {"narration_done", "narration_texts", "reason", "scenario_job"}
        }
        challenge.status = "won" if achieved else "lost"
        if not challenge.is_trial and not challenge.guess_granted:
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id}, with_for_update=True)
            if progress:
                progress.guess_credits += 3
            challenge.guess_granted = True
        if achieved and not challenge.is_trial:
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
            if progress and progress.first_victory_challenges is None:
                progress.first_victory_challenges = progress.attempts
                values = list((await db.execute(select(ScenarioRosterProgress.first_victory_challenges).where(ScenarioRosterProgress.roster_id == challenge.roster_id, ScenarioRosterProgress.first_victory_challenges.is_not(None)))).scalars())
                roster_row = await db.get(ScenarioRoster, challenge.roster_id)
                if roster_row and roster_row.owner_id is not None and values:
                    roster_row.first_victory_avg_challenges = sum(values) / len(values)
                    roster_row.completed_count = len(values)
        roster_abilities = list(challenge.roster_snapshot.get("abilities", []))
        roster_id, challenger_id = challenge.roster_id, challenge.challenger_id
        finish_battle_billing(db, challenge)
        await db.commit()

    # turn 按侧别拆分并施推演门控：挑战者侧只含己方正文；推演全文仅在该观看者已知全部奇术后携带
    async with async_session_factory() as db:
        progress = await db.get(ScenarioRosterProgress, {"roster_id": roster_id, "challenger_id": challenger_id})
        roster_row = await db.get(ScenarioRoster, roster_id)
        owner_view = roster_row is not None and roster_row.owner_id == challenger_id
        if roster_row and roster_row.owner_id is None:
            unlocked = (await db.get(ScenarioChallengeRun, challenge_id)).text_unlocked
        else:
            unlocked = sees_all(progress, roster_abilities, owner_view=owner_view)
    # 挑战者恰是刻印作者（试炼局）：两侧都是己方，side=both 的整份 turn 下发，推演与双方正文一并成卷
    side = "both" if owner_view else "challenger"
    challenger_turn = visible_turn(turn, side=side, unlocked=unlocked)
    await stream.publish({"type": "turn", "side": side, "turn": challenger_turn}, replay=False)
    if side != "both":
        # both 局已含刻印正文，再单发一条会让同一段正文重复成卷
        await stream.publish(
            {"type": "turn", "side": "guardian", "turn": visible_turn(turn, side="guardian", unlocked=False)},
            replay=False,
        )
    await stream.publish({"type": "done", "status": "won" if achieved else "lost"})
    for lane, state in derived.get("narration_status", {}).items():
        if state == "retrying":
            try:
                await dispatch("scenario_narration_retry", challenge_id, lane)
            except Exception:
                logger.exception("scenario_narration_retry_dispatch_failed id=%s side=%s", challenge_id, lane)


async def save_guess_split(challenge_id: UUID, round_id: str, atoms: list[str]) -> None:
    async with async_session_factory() as db:
        # FOR UPDATE 行锁替代旧进程内锁：多实例下由 DB 串行化 JSON 读改写（固定先 challenge 后 progress 防死锁）
        challenge = (await db.execute(select(ScenarioChallengeRun).where(ScenarioChallengeRun.id == challenge_id).with_for_update())).scalar_one_or_none()
        if challenge is None:
            return
        atom_records = [{"index": index, "text": value, "status": "ready"} for index, value in enumerate(atoms, 1)]
        def update(item: dict) -> dict:
            if item.get("id") != round_id:
                return item
            return {**item, "status": "matching", "atoms": atom_records}
        challenge.guesses = [update(item) for item in challenge.guesses]
        progress = (await db.execute(select(ScenarioRosterProgress).where(ScenarioRosterProgress.roster_id == challenge.roster_id, ScenarioRosterProgress.challenger_id == challenge.challenger_id).with_for_update())).scalar_one_or_none()
        if progress:
            progress.guess_rounds = [update(item) for item in progress.guess_rounds]
        await db.commit()


async def save_guess_match(challenge_id: UUID, round_id: str, match: dict) -> None:
    """逐配对落库；旧 comments/feedback/matched 字段同步维护。"""
    async with async_session_factory() as db:
        # FOR UPDATE 行锁替代旧进程内锁（固定先 challenge 后 progress 防死锁）
        challenge = (await db.execute(select(ScenarioChallengeRun).where(ScenarioChallengeRun.id == challenge_id).with_for_update())).scalar_one_or_none()
        if challenge is None:
            return
        progress = (await db.execute(select(ScenarioRosterProgress).where(ScenarioRosterProgress.roster_id == challenge.roster_id, ScenarioRosterProgress.challenger_id == challenge.challenger_id).with_for_update())).scalar_one_or_none()
        cards = guess_cards(progress, challenge.roster_snapshot.get("abilities", []))
        atom_index = int(match.get("atom_index", 0))
        card_index = int(match.get("card_index", 0))
        text = str(match.get("text", match.get("snippet", ""))).strip()
        verdict = public_verdict(match.get("verdict", "不能确定"))
        public_match = {
            "atom_index": atom_index,
            "card_index": card_index,
            "status": match.get("status", "complete"),
            "text": text,
            "verdict": verdict,
        }
        if text and 1 <= card_index <= len(cards):
            card = cards[card_index - 1]
            if verdict in {"是", "部分是"} and text not in card.get("matched", []):
                card["matched"] = [*card.get("matched", []), text]
            if not any(entry.get("text") == text and entry.get("round") == round_id for entry in card.get("feedback", [])):
                card["feedback"] = [*card.get("feedback", []), {"text": text, "verdict": verdict, "round": round_id}]
        def update(item: dict) -> dict:
            if item.get("id") != round_id:
                return item
            comments = list(item.get("comments", []))
            if text and 1 <= card_index:
                group = next((entry for entry in comments if entry.get("index") == card_index), None)
                atom = {"text": text, "verdict": verdict}
                if group is None:
                    comments.append({"index": card_index, "items": [atom]})
                elif not any(existing.get("text") == text and existing.get("verdict") == verdict for existing in group.get("items", [])):
                    group["items"] = [*group.get("items", []), atom]
            return {**item, "status": "matching", "matches": [*item.get("matches", []), public_match], "comments": comments}
        challenge.guesses = [update(item) for item in challenge.guesses]
        if progress:
            progress.cracked_cards = cards
            progress.guess_rounds = [update(item) for item in progress.guess_rounds]
        billing = current_billing.get()
        if billing is not None and match["status"] == "complete":
            stage_settlement(db, billing, step=f'pair:{match["atom_index"]}:{match["card_index"]}')
        await db.commit()


async def run_guess_round(challenge_id: UUID, round_id: str, text: str) -> None:
    billing = None
    try:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is None:
                return
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
            abilities = list(challenge.roster_snapshot.get("abilities", []))
            cards = guess_cards(progress, abilities)
        items = await run_guess_split(text)
        await save_guess_split(challenge_id, round_id, items)
        with billing_scope(f"guess:{challenge_id}:{round_id}", challenge.challenger_id) as billing:
            await run_guess_matching(
                items=items,
                abilities=abilities,
                cards=cards,
                trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
                on_match=lambda match: save_guess_match(challenge_id, round_id, match),
            )
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id}) if challenge else None
            if challenge:
                challenge.guesses = [{**item, "status": "complete"} if item.get("id") == round_id else item for item in challenge.guesses]
            if progress:
                progress.guess_rounds = [{**item, "status": "complete"} if item.get("id") == round_id else item for item in progress.guess_rounds]
                progress.cracked_cards = guess_cards(progress, list(challenge.roster_snapshot.get("abilities", [])))
            if challenge:
                challenge.guess_in_flight = False
            if billing is not None:
                billing.accepted.clear()
                stage_settlement(db, billing, finish=True)
            await db.commit()
    except Exception:  # noqa: BLE001 - 流式节点失败后留下可恢复的挑战状态
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge:
                progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
                challenge.guesses = [{**item, "status": "failed"} if item.get("id") == round_id else item for item in challenge.guesses]
                challenge.guess_in_flight = False
                if progress:
                    progress.guess_credits += 1
                    progress.guess_rounds = [{**item, "status": "failed"} if item.get("id") == round_id else item for item in progress.guess_rounds]
                if billing is not None:
                    billing.accepted.clear()
                    stage_settlement(db, billing, finish=True)
                await db.commit()


async def save_verify_result(challenge_id: UUID, card_index: int, verdict: dict) -> None:
    async with async_session_factory() as db:
        challenge = await db.get(ScenarioChallengeRun, challenge_id)
        if challenge is None:
            return
        progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
        if progress is None:
            return
        cards = guess_cards(progress, challenge.roster_snapshot.get("abilities", []))
        card = cards[card_index]
        card["verifies"] = [*card.get("verifies", []), {"round": len(progress.guess_rounds), "cracked": verdict["cracked"], "missing": verdict["missing"]}]
        if verdict["cracked"]:
            card["cracked"] = True
            card["cracked_round"] = len(progress.guess_rounds)
            card["missing"] = ""
        else:
            card["missing"] = verdict["missing"]
        progress.cracked_cards = cards
        billing = current_billing.get()
        if billing is not None:
            stage_settlement(db, billing, step=f"verify:{card_index}")
        await db.commit()


async def run_guess_verify(challenge_id: UUID, operation_id: str | None = None) -> None:
    billing = None
    try:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is None:
                return
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
            if progress is None:
                return
            abilities = list(challenge.roster_snapshot.get("abilities", []))
            cards = guess_cards(progress, abilities)
            rounds = list(progress.guess_rounds or [])
            history = [item.get("text", "") for item in rounds]
            comments = [item.get("comments", []) for item in rounds]
        with billing_scope(operation_id or action_id("verify", str(challenge_id)), challenge.challenger_id) as billing:
            await run_guess_verification(
                history=history,
                comments=comments,
                abilities=abilities,
                cards=cards,
                round_no=len(rounds),
                trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
                on_result=lambda index, verdict: save_verify_result(challenge_id, index, verdict),
            )
    finally:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge:
                challenge.verify_in_flight = False
                if billing is not None:
                    billing.accepted.clear()
                    stage_settlement(db, billing, finish=True)
                await db.commit()
