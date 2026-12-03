"""小天下集挑战的后台编排：预推演分支裁决、推演骨架、三段隔离转写、猜词配对与主动检定。

由 `app.core.tasks.dispatch`（inline 模式）或 arq worker 经 `tasks_registry` 按名调用；
与 HTTP 壳（api/routes/scenario_domain）只通过 dispatch/注册表衔接，不反向依赖路由层。

新链路：prepare 预演战斗、列分支问题并交 Jev/Liquid 终审，落 `adjudication_json`；
action 后 deduction 产结构化骨架，落 `deduction_json`；narration 三路并发转写
（全局全知 + 双侧隔离），落 `deduction_text` / `narration_texts` 后直接结算。
旧逐对裁定/战场裁定代码保留用于回滚，不在主链路调用。
"""

import asyncio
from collections.abc import Awaitable
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select

from app.core.tasks import dispatch
from app.db.base import async_session_factory
from app.models.scenario_domain import ScenarioChallengeRun, ScenarioRoster, ScenarioRosterProgress
from app.services.ability.adjudication import build_adjudication, render_battle_context
from app.services.ability.battle_ruling import arbitrate_battle
from app.services.ability.pair_comparison import compare_pair
from app.services.guess.pipeline import run_guess_matching, run_guess_split, run_guess_verification
from app.services.llm.reliability import ainvoke_with_reliability, astream_with_reliability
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
    public_verdict,
    sees_all,
    visible_turn,
)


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
    """创建挑战后预演战斗分支并交 Jev/Liquid 终审；期间不占用请求数据库连接。"""
    stream = get_scenario_stream(challenge_id)
    try:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is None or challenge.status != "preparing":
                return
            scenario = dict(challenge.scenario_snapshot)
            roster = dict(challenge.roster_snapshot)
            challenger = dict(challenge.challenger_snapshot)
            messages = list(challenge.messages)
            strategy = str(messages[-1].get("text", "")) if messages else ""
            action = _action_fact(challenger.get("character_name", "挑战者奇人"), strategy)
            context = _battle_context(scenario=scenario, roster=roster, challenger=challenger, action=action)
        adjudication = await build_adjudication(context, challenge_id)
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is None or challenge.status != "preparing":
                return
            challenge.adjudication_json = adjudication
            challenge.status = "active"
            await db.commit()
    except Exception:  # noqa: BLE001 - 后台失败需要向挑战者明确交代
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is not None and challenge.status == "preparing":
                challenge.status = "failed"
                await db.commit()
        await stream.publish(
            {"type": "error", "status": "failed", "message": "预推演分支裁定未能完成，请重新开始挑战。"}
        )


async def _collect_narration(chain, kwargs: dict, *, side: str, challenge_id: UUID) -> str:
    parts: list[str] = []
    async for chunk in astream_with_reliability(
        chain,
        kwargs,
        operation=f"scenario_narration_{side}",
        max_retries=1,
        trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
    ):
        parts.append(str(chunk))
    return "".join(parts).strip()


async def _stream_global_narration(
    *,
    stream,
    chain,
    kwargs: dict,
    challenge_id: UUID,
    god_live: bool,
) -> str:
    """全局转写：全知正文；仅对该局已解锁者实时发 deduction_chunk。"""
    parts: list[str] = []
    async for chunk in astream_with_reliability(
        chain,
        kwargs,
        operation="scenario_narration_global",
        max_retries=1,
        trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
    ):
        text = str(chunk)
        parts.append(text)
        if god_live:
            await stream.publish(
                {"type": "deduction_chunk", "side": "challenger", "text": text}, replay=False
            )
    return "".join(parts).strip()


async def stream_narration(
    *,
    stream,
    side: str,
    chain,
    kwargs: dict,
    challenge_id: UUID,
) -> str:
    """生成叙述并下发；知识边界由侧视角大纲与转写提示词约束，主链路不再接 guard 检测/重写。"""
    text = await _collect_narration(chain, kwargs, side=side, challenge_id=challenge_id)
    if not text:
        text = "我亲历了这场对决，最终结果已经分明。"
    await stream.publish({"type": "narration_chunk", "side": side, "text": text}, replay=False)
    return text


def _failed_challenge(challenge_id: UUID, message: str, *, keep: bool = False) -> Awaitable[None]:
    """后台站失败：置 failed 并广播 SSE error（推演 checkpoint 默认随失败语义保留在库）。"""
    async def _mark() -> None:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is not None and challenge.status == "resolving":
                challenge.status = "failed"
                await db.commit()
        await get_scenario_stream(challenge_id).publish({"type": "error", "status": "failed", "message": message})
    return _mark()


async def run_scenario_deduction(challenge_id: UUID) -> None:
    """推演站：读预推演分支终审，产结构化战斗骨架，落 deduction_json 后扇出转写站。"""
    try:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if (
                challenge is None
                or challenge.status != "resolving"
                or challenge.deduction_json
            ):
                return  # 状态不符或已有骨架（幂等：重派/续跑不重推）
            scenario = dict(challenge.scenario_snapshot)
            roster = dict(challenge.roster_snapshot)
            challenger = dict(challenge.challenger_snapshot)
            messages = list(challenge.messages)
            adjudication = dict(challenge.adjudication_json or {})
            strategy = str(messages[-1].get("text", "")) if messages else ""
            action = _action_fact(challenger.get("character_name", "挑战者奇人"), strategy)
            context = _battle_context(
                scenario=scenario, roster=roster, challenger=challenger, action=action
            )

        kwargs = {
            "battle_context": render_battle_context(context),
            "adjudication": str(adjudication.get("rendered", "")),
        }
        skeleton: BattleSkeleton | None = None
        for _ in range(2):
            try:
                result = await ainvoke_with_reliability(
                    build_scenario_battle_skeleton_llm(),
                    kwargs,
                    operation="scenario_battle_skeleton",
                    max_retries=0,
                    trace_context={"kind": "scenario", "trace_id": str(challenge_id)},
                )
            except Exception:  # noqa: BLE001 - 首次失败重试一次，二次仍失败整场失败
                result = None
            if isinstance(result, BattleSkeleton):
                skeleton = result
                break
        if skeleton is None:
            raise RuntimeError("battle skeleton invalid")

        async with async_session_factory() as db:
            challenge = (
                await db.execute(
                    select(ScenarioChallengeRun)
                    .where(ScenarioChallengeRun.id == challenge_id)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if (
                challenge is None
                or challenge.status != "resolving"
                or challenge.deduction_json
            ):
                return  # 行锁下复核，防并发双推
            challenge.deduction_json = skeleton.model_dump()
            await db.commit()
        await dispatch("scenario_narration", challenge_id)
    except Exception:  # noqa: BLE001 - 推演站失败整场失败（骨架未落）
        await _failed_challenge(challenge_id, "本次推演未能完成，请重新开始挑战。")


async def run_scenario_narration(challenge_id: UUID) -> None:
    """转写站：全局 + 挑战者 + 刻印三路并发；全局可全知，双侧输入严格隔离。"""
    stream = get_scenario_stream(challenge_id)
    try:
        async with async_session_factory() as db:
            challenge = await db.get(ScenarioChallengeRun, challenge_id)
            if challenge is None or challenge.status != "resolving":
                return
            if (challenge.derived or {}).get("narration_done"):
                await _settle_if_ready(challenge_id, stream)  # 恢复路径：正文已齐，直接结算
                return
            deduction_data = dict(challenge.deduction_json or {})
            if not deduction_data:
                return  # 骨架 checkpoint 未就绪（时序异常/误派）
            adjudication = dict(challenge.adjudication_json or {})
            scenario = dict(challenge.scenario_snapshot)
            roster = dict(challenge.roster_snapshot)
            challenger = dict(challenge.challenger_snapshot)
            messages = list(challenge.messages)
            strategy = str(messages[-1].get("text", "")) if messages else ""
            action = _action_fact(challenger.get("character_name", "挑战者奇人"), strategy)
            context = _battle_context(
                scenario=scenario, roster=roster, challenger=challenger, action=action
            )
            progress = await db.get(
                ScenarioRosterProgress,
                {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id},
            )
            roster_row = await db.get(ScenarioRoster, challenge.roster_id)
            owner_view = roster_row is not None and roster_row.owner_id == challenge.challenger_id
            god_live = sees_all(
                progress, list(roster.get("abilities", [])), owner_view=owner_view
            )

        challenger_outline_items = [
            str(item).strip()
            for item in deduction_data.get("challenger_outline", [])
            if str(item).strip()
        ]
        guardian_outline_items = [
            str(item).strip()
            for item in deduction_data.get("guardian_outline", [])
            if str(item).strip()
        ]
        if not challenger_outline_items or not guardian_outline_items:
            raise RuntimeError("deduction 视角大纲为空，拒绝侧转写回退到主大纲")
        challenger_outline = render_outline(challenger_outline_items)
        guardian_outline = render_outline(guardian_outline_items)

        challenger_ability_names = [
            str(item.get("name", "")) for item in challenger.get("abilities", [])
        ]
        guardian_ability_names = [
            str(item.get("name", "")) for item in roster.get("abilities", [])
        ]
        challenger_kwargs = {
            "challenger_name": challenger.get("character_name", "挑战者奇人"),
            "guardian_name": roster.get("character_name", "刻印奇人"),
            "info": narration_info(scenario=scenario, self_side=challenger, opponent_side=roster),
            "outline": redact_ability_names(challenger_outline, guardian_ability_names),
            "repair": "",
        }
        guardian_kwargs = {
            "challenger_name": challenger.get("character_name", "挑战者奇人"),
            "guardian_name": roster.get("character_name", "刻印奇人"),
            "info": narration_info(scenario=scenario, self_side=roster, opponent_side=challenger),
            "outline": redact_ability_names(guardian_outline, challenger_ability_names),
            "repair": "",
        }
        global_kwargs = {
            "battle_context": render_battle_context(context),
            "adjudication": str(adjudication.get("rendered", "")),
            "skeleton": render_skeleton(deduction_data),
        }
        global_view, challenger_view, guardian_view = await asyncio.gather(
            _stream_global_narration(
                stream=stream,
                chain=build_scenario_narration_global_stream_llm(),
                kwargs=global_kwargs,
                challenge_id=challenge_id,
                god_live=god_live,
            ),
            stream_narration(
                stream=stream,
                side="challenger",
                chain=build_scenario_narration_challenger_stream_llm(),
                kwargs=challenger_kwargs,
                challenge_id=challenge_id,
            ),
            stream_narration(
                stream=stream,
                side="guardian",
                chain=build_scenario_narration_guardian_stream_llm(),
                kwargs=guardian_kwargs,
                challenge_id=challenge_id,
            ),
        )
        async with async_session_factory() as db:
            challenge = (
                await db.execute(
                    select(ScenarioChallengeRun)
                    .where(ScenarioChallengeRun.id == challenge_id)
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if challenge is None or challenge.status != "resolving":
                return
            if (challenge.derived or {}).get("narration_done"):
                return  # 已完成（重入）
            challenge.deduction_text = global_view
            challenge.derived = {
                **(challenge.derived or {}),
                "narration_texts": {
                    "challenger": challenger_view,
                    "guardian": guardian_view,
                },
                "narration_done": True,
            }
            await db.commit()
        await _settle_if_ready(challenge_id, stream)
    except Exception:  # noqa: BLE001 - 转写站失败整场失败（骨架 checkpoint 保留审计）
        await _failed_challenge(challenge_id, "本次推演未能完成，请重新开始挑战。")


async def _settle_if_ready(challenge_id: UUID, stream) -> None:
    """结算：行锁下确认转写完成，按 deduction_json.outcome 写 turn、定胜负并广播。"""
    async with async_session_factory() as db:
        challenge = (await db.execute(select(ScenarioChallengeRun).where(ScenarioChallengeRun.id == challenge_id).with_for_update())).scalar_one_or_none()
        if challenge is None or challenge.status != "resolving":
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
        reason = str(deduction_data.get("reason", ""))
        deduction = challenge.deduction_text or ""
        turn = {
            "role": "views",
            "challenger_text": challenger_view,
            "guardian_text": guardian_view,
            "omniscient": deduction,
            "achieved": achieved,
            "reason": reason,
            "created_at": now().isoformat(),
        }
        challenge.messages = [*challenge.messages, turn]
        challenge.won = achieved
        challenge.finished_at = now()
        challenge.derived = {
            key: value
            for key, value in {**derived, "achieved": achieved, "reason": reason}.items()
            if key not in {"narration_done", "narration_texts"}
        }
        challenge.status = "won" if achieved else "lost"
        if not challenge.is_trial and not challenge.guess_granted:
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
            if progress:
                progress.guess_credits += 3
            challenge.guess_granted = True
        if achieved and not challenge.is_trial:
            progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenge.challenger_id})
            if progress and progress.first_victory_challenges is None:
                progress.first_victory_challenges = progress.attempts
                values = list((await db.execute(select(ScenarioRosterProgress.first_victory_challenges).where(ScenarioRosterProgress.roster_id == challenge.roster_id, ScenarioRosterProgress.first_victory_challenges.is_not(None)))).scalars())
                roster_row = await db.get(ScenarioRoster, challenge.roster_id)
                if roster_row and values:
                    roster_row.first_victory_avg_challenges = sum(values) / len(values)
                    roster_row.completed_count = len(values)
        roster_abilities = list(challenge.roster_snapshot.get("abilities", []))
        roster_id, challenger_id = challenge.roster_id, challenge.challenger_id
        await db.commit()

    # turn 按侧别拆分并施推演门控：挑战者侧只含己方正文；推演全文仅在该观看者已知全部奇术后携带
    async with async_session_factory() as db:
        progress = await db.get(ScenarioRosterProgress, {"roster_id": roster_id, "challenger_id": challenger_id})
        roster_row = await db.get(ScenarioRoster, roster_id)
        owner_view = roster_row is not None and roster_row.owner_id == challenger_id
        unlocked = sees_all(progress, roster_abilities, owner_view=owner_view)
    # 挑战者恰是刻印作者（试炼局）：两侧都是己方，side=both 的整份 turn 下发，推演与双方正文一并成卷
    side = "both" if owner_view else "challenger"
    challenger_turn = visible_turn(turn, side=side, unlocked=unlocked)
    await stream.publish({"type": "turn", "side": side, "turn": challenger_turn}, replay=False)
    if side != "both":
        # both 局已含刻印正文，再单发一条会让同一段正文重复成卷
        await stream.publish(
            {"type": "turn", "side": "guardian", "turn": {"role": "guardian", "text": guardian_view, "created_at": turn["created_at"]}},
            replay=False,
        )
    await stream.publish({"type": "done", "status": "won" if achieved else "lost"})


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
        await db.commit()


async def run_guess_round(challenge_id: UUID, round_id: str, text: str) -> None:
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
        await db.commit()


async def run_guess_verify(challenge_id: UUID) -> None:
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
                await db.commit()
