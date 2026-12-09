"""「山道遇匪」临时练习。Redis 中只有短时例程与额度，正式表不参与。"""

import asyncio
import hashlib
import json
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta, timezone
from uuid import UUID

from redis.exceptions import WatchError

from app.core.config import settings
from app.core.errors import AppError
from app.core.logger import get_logger
from app.core.redis import get_tutorial_redis
from app.db.base import async_session_factory
from app.services.llm.gateway import billing_scope, stage_settlement
from app.services.ability.adjudication import build_adjudication
from app.services.scenario.flows import _action_fact, _battle_context, generate_battle_skeleton, narrate_battle
from app.services.scenario.views import visible_turn

logger = get_logger("tutorial")
TTL_SECONDS = 7200
JOB_SECONDS = 480
SHANGHAI = timezone(timedelta(hours=8))

SCENE = {
    "name": "山道遇匪",
    "background": "山道上，一名悍匪拦住了你的去路，双方已经注意到彼此。",
    "rules": ["此次对决只有双方参与，无旁人介入。"],
    "victory_condition": "击败悍匪。",
    "judgement_rules": ["悍匪认输或失去继续对抗的能力视为达成。", "仅绕行离开、僵持或双方同时失败均不算达成。"],
}
OPPONENT = {
    "character_name": "悍匪", "character_bio": "一名拦路的普通悍匪。", "guidance": "",
    "abilities": [{"name": "悍匪刀法", "effect": "一门普通本领，无超常效果。", "detail": ""}],
}
GUIDED_GUESS = "悍匪刀法是一门普通本领，没有超常效果。"


def run_key(run_id: str | UUID) -> str:
    return f"tutorial:run:{run_id}"


def quota_day() -> tuple[str, int]:
    current = datetime.now(UTC).astimezone(SHANGHAI)
    midnight = (current + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return current.date().isoformat(), int(midnight.timestamp())


def not_found() -> AppError:
    return AppError("TUTORIAL_NOT_FOUND", "这份练习已结束或失效，请重新开启。", 404)


def conflict(detail: str) -> AppError:
    return AppError("TUTORIAL_STEP_CONFLICT", detail, 409)


def owned(raw: str | None, owner: str) -> dict:
    state = json.loads(raw) if raw else None
    if state is None or state["owner"] != owner:
        raise not_found()
    return state


async def open_run(run_id: UUID, owner: str, address: str, guest: str | None) -> dict:
    key = run_key(run_id)
    client = get_tutorial_redis()
    day, expires = quota_day()
    source = hashlib.sha256(address.encode()).hexdigest()
    limits = {
        f"tutorial:quota:{day}:source:{source}": settings.TUTORIAL_SOURCE_DAILY_LIMIT,
        f"tutorial:quota:{day}:global": settings.TUTORIAL_GLOBAL_DAILY_LIMIT,
    }
    browser_key = f"tutorial:quota:{day}:{guest}"
    if guest:
        limits[browser_key] = 3
    for _ in range(8):
        async with client.pipeline(transaction=True) as pipe:
            try:
                await pipe.watch(key, *limits)
                existing = await pipe.get(key)
                if existing:
                    return owned(existing, owner)
                counts = await pipe.mget(list(limits))
                for (counter, maximum), count in zip(limits.items(), counts, strict=True):
                    if int(count or 0) >= maximum:
                        detail = "今天的三次访客练习已用完，明天可再来。" if counter == browser_key else "今日练习名额已用完，请明天再来。"
                        raise AppError("TUTORIAL_DAILY_LIMIT", detail, 429)
                state = {"id": str(run_id), "owner": owner, "status": "draft", "attempt": 0}
                pipe.multi()
                for counter in limits:
                    pipe.incr(counter)
                    pipe.expireat(counter, expires)
                pipe.set(key, json.dumps(state, ensure_ascii=False), ex=TTL_SECONDS)
                await pipe.execute()
                return state
            except WatchError:
                continue
    raise conflict("正在开启练习，请重试。")


async def update(run_id: UUID | str, mutate: Callable[[dict], bool], *, owner: str | None = None) -> tuple[dict, bool]:
    key = run_key(run_id)
    for _ in range(8):
        async with get_tutorial_redis().pipeline(transaction=True) as pipe:
            try:
                await pipe.watch(key)
                raw = await pipe.get(key)
                if not raw:
                    raise not_found()
                state = owned(raw, owner) if owner is not None else json.loads(raw)
                if not mutate(state):
                    return state, False
                pipe.multi()
                pipe.set(key, json.dumps(state, ensure_ascii=False), keepttl=True, xx=True)
                if not (await pipe.execute())[0]:
                    raise not_found()
                return state, True
            except WatchError:
                continue
    raise conflict("练习正在更新，请重试。")


def expired(state: dict) -> bool:
    return state["status"] == "running" and time.time() >= state["deadline"]


def fail(state: dict) -> bool:
    state["status"] = "failed"
    return True


async def read_run(run_id: UUID, owner: str) -> dict:
    state = owned(await get_tutorial_redis().get(run_key(run_id)), owner)
    if expired(state):
        state, _ = await update(run_id, lambda row: expired(row) and fail(row), owner=owner)
    return state


def public_run(state: dict) -> dict:
    result = {key: state[key] for key in ("id", "status", "attempt", "practice", "won") if key in state}
    if state["status"] in {"inquiry", "complete"}:
        turn = visible_turn(state["turn"], side="challenger", unlocked=state["status"] == "complete")
        result.update(message=turn, guided_guess=GUIDED_GUESS)
    return result


async def run_battle(run_id: str, attempt_id: str) -> None:
    def owns(state: dict) -> bool:
        return state["status"] == "running" and state.get("attempt_id") == attempt_id

    def claim(state: dict) -> bool:
        if not owns(state) or expired(state) or state.get("claimed"):
            return False
        state["claimed"] = True
        return True

    try:
        state, claimed = await update(run_id, claim)
    except AppError as error:
        if error.status == 404:
            return
        raise
    if not claimed:
        return
    practice = state["practice"]
    challenger = {
        "character_name": practice["character_name"], "character_bio": practice["character_bio"],
        "abilities": [practice["ability"]],
    }
    strategy = practice["strategy"]
    context = _battle_context(scenario=SCENE, roster=OPPONENT, challenger=challenger,
                              action=_action_fact(challenger["character_name"], strategy))
    try:
        with billing_scope(f"tutorial:{run_id}:{attempt_id}", None, tutorial=True) as billing:
            async with asyncio.timeout(max(0, state["deadline"] - time.time())):
                adjudication = await build_adjudication(context, None)
                skeleton = await generate_battle_skeleton(context, adjudication, None)
                kwargs = dict(scenario=SCENE, roster=OPPONENT, challenger=challenger, deduction=skeleton.model_dump(),
                              adjudication=adjudication, strategy=strategy, challenge_id=None)
                async with asyncio.TaskGroup() as group:
                    chapter = group.create_task(narrate_battle(side="challenger", **kwargs))
                    full = group.create_task(narrate_battle(side="global", **kwargs))
        won = skeleton.outcome == "achieved"

        def settle(row: dict) -> bool:
            if not owns(row):
                return False
            row.update(status="inquiry", won=won, turn={
                "role": "views", "challenger_text": chapter.result(), "omniscient": full.result(), "achieved": won,
            })
            return True

        await update(run_id, settle)
    except Exception as error:
        logger.warning("tutorial_battle_failed type=%s", type(error).__name__)
        try:
            await update(run_id, lambda row: owns(row) and fail(row))
        except AppError as failure:
            if failure.status != 404:
                raise
    finally:
        billing.accepted.clear()
        async with async_session_factory() as db:
            stage_settlement(db, billing, finish=True)
            await db.commit()
