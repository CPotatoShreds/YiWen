"""SSE 职责验收：推演正文只对解锁者直播、按侧别投递、新链路（骨架→三路转写→结算）。

不经过 HTTP 缓冲层：直接驱动真实的推演站（`run_scenario_deduction`，链式派发转写站）与
`challenge_stream` 端点生成器（SSE 需要真实流式传输，TestClient 会缓冲整包）。
不调用真实 LLM：桩掉结构化骨架、全局转写与双侧叙述节点（延迟桩保证订阅先建立）。
"""

import asyncio
import json
from contextlib import ExitStack
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest

from app.api.routes import scenario_domain
from app.db.base import Base, async_session_factory, engine
from app.models.scenario_domain import (
    Scenario,
    ScenarioChallengeRun,
    ScenarioRoster,
    ScenarioRosterProgress,
)
from app.models.user import User
from app.services.nodes.scenario.battle_skeleton import BattleSkeleton
from app.services.scenario import flows
from app.services.scenario import stream as stream_module

_GOD_TEXT = "推演真实全文不可出站"
_CHALLENGER_TEXT = "挑战者侧叙述全文"
_GUARDIAN_TEXT = "刻印侧叙述全文"
_SKELETON = BattleSkeleton(
    outcome="achieved",
    reason="挑战者达成目标",
    outline=["挑战者出手", "刻印防御未果", "挑战者达成条件"],
    challenger_outline=["我出手", "对面光幕碎裂", "我仍站立"],
    guardian_outline=["对手出手", "我的水幕碎裂", "对手仍站立"],
)


@pytest.mark.asyncio
async def test_reconnect_on_another_instance_only_replays_current_visible_generation():
    challenge = uuid4()
    publisher = stream_module.ScenarioChallengeStream(challenge)
    for kind, generation, sequence, text in [
        ("deduction_reset", "1000:first", 0, ""),
        ("deduction_chunk", "1000:first", 1, "废弃片段"),
        ("deduction_reset", "1001:fallback", 0, ""),
        ("deduction_chunk", "1001:fallback", 1, "本轮正文"),
        ("deduction_chunk", "1000:first", 2, "迟到的片段"),
    ]:
        await publisher.publish({"type": kind, "generation": generation, "sequence": sequence,
                                 "side": "challenger", "text": text}, replay=False)
    reconnect = stream_module.ScenarioChallengeStream(challenge)
    challenger, snapshots = await reconnect.subscribe(side="challenger")
    guardian, guardian_snapshots = await reconnect.subscribe(side="guardian")
    try:
        assert snapshots == [{"type": "deduction_snapshot", "side": "challenger", "generation": "1001:fallback",
                              "sequence": 1, "text": "本轮正文"}]
        assert not guardian_snapshots
    finally:
        reconnect.unsubscribe(challenger)
        reconnect.unsubscribe(guardian)


@pytest.mark.asyncio
async def test_relay_restores_snapshot_after_missing_fragments():
    challenge = uuid4()
    publisher = stream_module.ScenarioChallengeStream(challenge)
    replica = stream_module.ScenarioChallengeStream(challenge)
    challenger, _ = await replica.subscribe(side="challenger")
    guardian, _ = await replica.subscribe(side="guardian")
    try:
        reset = {"type": "deduction_reset", "generation": "2:latest", "sequence": 0, "side": "challenger"}
        first = {**reset, "type": "deduction_chunk", "sequence": 1, "text": "前半"}
        second = {**first, "sequence": 2, "text": "后半"}
        for event in (reset, first, second):
            await publisher.publish(event, replay=False)
        await replica.relay(second)
        await replica.relay(first)
        assert challenger.get_nowait() == {**second, "type": "deduction_snapshot", "text": "前半后半"}
        assert challenger.empty() and guardian.empty()
    finally:
        replica.unsubscribe(challenger)
        replica.unsubscribe(guardian)


@pytest.mark.asyncio
async def test_stalled_sse_subscriber_is_disconnected_with_a_bounded_queue():
    stream = stream_module.ScenarioChallengeStream(uuid4())
    queue, _ = await stream.subscribe(side="challenger")
    try:
        for index in range(queue.maxsize + 1):
            stream._fanout({"type": "deduction_chunk", "side": "challenger", "text": str(index)})
        assert queue.get_nowait() is None and queue.empty()
    finally:
        stream.unsubscribe(queue)


@pytest.fixture(autouse=True)
async def _schema():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield


class _FakeChain:
    """非 Runnable 桩：astream_with_reliability 回退单块产出，ainvoke 直接返回。"""

    def __init__(self, value, delay: float = 0.05):
        self._value, self._delay = value, delay

    async def ainvoke(self, kwargs):
        await asyncio.sleep(self._delay)
        if isinstance(self._value, Exception):
            raise self._value
        return self._value


def _llm_patches(skeleton: BattleSkeleton = _SKELETON) -> list:
    return [
        patch.object(flows, "build_adjudication", AsyncMock(return_value={"rendered": "分支终审"})),
        patch("app.services.scenario.flows.build_scenario_battle_skeleton_llm", lambda *a, **k: _FakeChain(skeleton)),
        patch("app.services.scenario.flows.build_scenario_narration_global_stream_llm", lambda *a, **k: _FakeChain(_GOD_TEXT)),
        patch("app.services.scenario.flows.build_scenario_narration_challenger_stream_llm", lambda *a, **k: _FakeChain(_CHALLENGER_TEXT)),
        patch("app.services.scenario.flows.build_scenario_narration_guardian_stream_llm", lambda *a, **k: _FakeChain(_GUARDIAN_TEXT)),
    ]


async def _seed_resolving_challenge(*, roster_abilities: list[dict] | None = None, cracked: list[dict] | None = None,
                                    status: str = "resolving", messages: list[dict] | None = None,
                                    trial: bool = False) -> tuple[ScenarioChallengeRun, User, User]:
    """落库最小闭环数据：挑战者/刻印/卷/刻印/挑战，返回 (挑战, 挑战者, 刻印)。

    ``trial``（试炼局）时挑战者与刻印作者是**同一个人**——可见性按关系推导，
    种数据必须与实际关系一致，否则测的是不可能出现的状态。
    """
    async with async_session_factory() as db:
        tag = uuid4().hex[:8]
        owner = User(username=f"sct_o_{tag}", password_hash="x")
        challenger = owner if trial else User(username=f"sct_c_{tag}", password_hash="x")
        db.add(owner)
        if challenger is not owner:
            db.add(challenger)
        await db.flush()
        scenario = Scenario(
            created_by=owner.id, name=f"职责卷{tag}", slug=f"scope-{tag}", normalized_name=f"职责卷{tag}",
            subtitle="遮挡", introduction="验收", background="结界对决", rules=["不得离开结界"],
            victory_condition="让对方失去战斗能力", judgement_rules=["同时失去能力判负"],
        )
        db.add(scenario)
        await db.flush()
        roster = ScenarioRoster(
            scenario_id=scenario.id, owner_id=owner.id, name=f"刻印{tag}", character_name="守风",
        )
        db.add(roster)
        await db.flush()
        challenge = ScenarioChallengeRun(
            roster_id=roster.id, challenger_id=challenger.id, status=status, is_trial=trial,
            scenario_snapshot={"name": "职责卷", "rules": [], "judgement_rules": [], "victory_condition": "胜", "background": "开场"},
            roster_snapshot={"character_name": "守风", "guidance": "守住结界", "abilities": roster_abilities or []},
            challenger_snapshot={"character_name": "逐影", "abilities": []},
            messages=messages or [{"role": "challenger", "text": "正面突进"}],
        )
        db.add(challenge)
        if cracked is not None:
            db.add(ScenarioRosterProgress(roster_id=roster.id, challenger_id=challenger.id, cracked_cards=cracked))
        await db.commit()
        await db.refresh(challenge)
        return challenge, challenger, owner


async def _drain(queue: asyncio.Queue, timeout: float = 10.0) -> list[dict]:
    events: list[dict] = []
    while True:
        try:
            event = await asyncio.wait_for(queue.get(), timeout)
        except TimeoutError:
            break
        events.append(event)
        if event.get("type") in ("done", "error"):
            break
    return events


async def test_resolve_publishes_shielded_god_and_side_scoped_events():
    """未解锁局：推演期一条推演事件都不发、narration_chunk 带侧、turn 按侧拆分、结算随双齐。"""
    challenge, _, _ = await _seed_resolving_challenge()
    stream = stream_module.get_scenario_stream(challenge.id)
    challenger_queue, _ = await stream.subscribe(side="challenger")
    guardian_queue, _ = await stream.subscribe(side="guardian")

    with ExitStack() as stack:
        for p in _llm_patches():
            stack.enter_context(p)
        await asyncio.wait_for(flows.run_scenario_deduction(challenge.id), timeout=15)
        # 三站链式派发：deduction await 返回时叙述/检定仍在飞，必须在 patch 作用域内等终局
        challenger_events = await _drain(challenger_queue)
        guardian_events = await _drain(guardian_queue)

    # 挑战者侧：字体契约
    c_types = [e["type"] for e in challenger_events]
    assert "stage" not in c_types and "god" not in c_types
    assert "deduction_chunk" not in c_types and "deduction_progress" not in c_types
    assert "turn" in c_types and "done" in c_types
    c_blob = json.dumps(challenger_events, ensure_ascii=False)
    assert _GOD_TEXT not in c_blob  # 核心：未看破全部，推演明文一字不出站（占位由前端自演）
    c_chunks = [e for e in challenger_events if e["type"] == "narration_chunk"]
    assert c_chunks and all(e["side"] == "challenger" for e in c_chunks)
    c_turn = next(e["turn"] for e in challenger_events if e["type"] == "turn")
    # 门控（未看破全部）：挑战者 turn 只含己方正文，无刻印正文、无上帝全文
    assert c_turn["challenger_text"] == _CHALLENGER_TEXT
    assert "guardian_text" not in c_turn and "omniscient" not in c_turn
    assert c_turn["achieved"] is True and c_turn["reason"]

    # 刻印侧：无挑战者叙述正文、无推演文本，turn 为刻印形状
    g_blob = json.dumps(guardian_events, ensure_ascii=False)
    assert _GOD_TEXT not in g_blob and _CHALLENGER_TEXT not in g_blob
    g_chunks = [e for e in guardian_events if e["type"] == "narration_chunk"]
    assert g_chunks and all(e["side"] == "guardian" for e in g_chunks)
    g_turn = next(e["turn"] for e in guardian_events if e["type"] == "turn")
    assert g_turn == {"role": "guardian", "text": _GUARDIAN_TEXT, "created_at": g_turn["created_at"]}
    assert "done" in [e["type"] for e in guardian_events]

    # 落库的回合仍含两侧叙述与推演全文（归档授权逻辑不变）；站间 checkpoint 已落
    async with async_session_factory() as db:
        stored = await db.get(ScenarioChallengeRun, challenge.id)
        assert stored.status == "won"
        assert stored.adjudication_json["strategy"] == "正面突进"
        assert stored.messages[-1]["omniscient"] == _GOD_TEXT
        assert stored.deduction_text == _GOD_TEXT


async def test_settlement_uses_deduction_outcome():
    """结算以推演骨架 outcome 为准：outcome=guardian 时即使全局正文写达成也判未达成。"""
    challenge, _, _ = await _seed_resolving_challenge()
    skeleton = BattleSkeleton(
        outcome="failed",
        reason="双方均无有效手段",
        outline=["双方对峙", "无人倒下", "挑战者未达成条件"],
        challenger_outline=["我上前", "对面仍在", "我未达成目标"],
        guardian_outline=["对手上前", "我仍在", "对手未达成目标"],
    )

    stream = stream_module.get_scenario_stream(challenge.id)
    challenger_queue, _ = await stream.subscribe(side="challenger")
    with ExitStack() as stack:
        for p in _llm_patches(skeleton):
            stack.enter_context(p)
        await asyncio.wait_for(flows.run_scenario_deduction(challenge.id), timeout=15)
        events = await _drain(challenger_queue)

    turn = next(e["turn"] for e in events if e["type"] == "turn")
    assert turn["achieved"] is False
    assert turn["reason"] == "挑战者未达成卷面胜利条件。"
    async with async_session_factory() as db:
        stored = await db.get(ScenarioChallengeRun, challenge.id)
        assert stored.status == "lost"
        assert stored.deduction_json["reason"] == "双方均无有效手段"


async def test_god_gate_detail_locked_then_unlocked():
    """看破门控（详情接口）：未全破无推演/刻印正文；全破后附推演全文；刻印始终只见自己。"""
    abilities = [{"name": "术一", "effect": "e1"}, {"name": "术二", "effect": "e2"}]
    turn = {"role": "views", "challenger_text": _CHALLENGER_TEXT, "guardian_text": _GUARDIAN_TEXT,
            "omniscient": _GOD_TEXT, "achieved": True, "reason": "内部理由", "created_at": "seed"}
    challenge, challenger, owner = await _seed_resolving_challenge(
        roster_abilities=abilities, status="won",
        messages=[{"role": "challenger", "text": "突进"}, turn],
        cracked=[{"index": 1, "cracked": True}, {"index": 2, "cracked": False}],
    )

    async with async_session_factory() as db:
        stored = await db.get(ScenarioChallengeRun, challenge.id)
        stored.won = True
        stored.derived = {"reason": "内部理由", "narration_texts": {"guardian": _GUARDIAN_TEXT},
                          "narration_status": {"global": "retrying", "guardian": "repairing"}}
        await db.commit()
        detail = await scenario_domain.challenge_detail(challenge.id, current=challenger, db=db)
    assert detail["god_unlocked"] is False
    view = detail["messages"][-1]
    assert view["challenger_text"] == _CHALLENGER_TEXT
    assert "omniscient" not in view and "guardian_text" not in view
    assert view["reason"] == "挑战者达成卷面胜利条件。"
    assert detail["roster"] == {"character_name": "守风"}
    assert detail["derived"] == {"achieved": True, "reason": view["reason"]}
    assert detail["narration_status"] == {}
    assert "name" not in detail["guess_cards"][1]

    # 全破 → 永久解锁（附推演全文；刻印正文仍不给）
    async with async_session_factory() as db:
        progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenger.id})
        progress.cracked_cards = [{"index": 1, "cracked": True}, {"index": 2, "cracked": True}]
        await db.commit()
    async with async_session_factory() as db:
        detail = await scenario_domain.challenge_detail(challenge.id, current=challenger, db=db)
    assert detail["god_unlocked"] is True
    assert detail["narration_status"] == {"global": "retrying"}
    view = detail["messages"][-1]
    assert view["omniscient"] == _GOD_TEXT and "guardian_text" not in view

    # 刻印：只见自己正文、无推演全文
    async with async_session_factory() as db:
        owner_detail = await scenario_domain.challenge_detail(challenge.id, current=owner, db=db)
    assert owner_detail["viewer_role"] == "owner"
    assert owner_detail["narration_status"] == {"guardian": "retrying"}
    assert owner_detail["messages"] == [{"role": "guardian", "text": _GUARDIAN_TEXT, "created_at": "seed"}]
    assert _GOD_TEXT not in json.dumps(owner_detail, ensure_ascii=False, default=str)
    async with async_session_factory() as db:
        stored = await db.get(ScenarioChallengeRun, challenge.id)
        stored.derived = None
        await db.commit()


@pytest.mark.parametrize(("first_result", "repair_text"), [
    (" \n", "补全的推演正文"), (RuntimeError("模拟上游异常"), " "),
])
async def test_missing_global_still_settles_and_only_missing_lane_is_retried(first_result, repair_text):
    challenge, challenger, _ = await _seed_resolving_challenge(cracked=[])
    async with async_session_factory() as db:
        stored = await db.get(ScenarioChallengeRun, challenge.id)
        stored.deduction_json = _SKELETON.model_dump()
        await db.commit()

    dispatched = AsyncMock()
    stream = stream_module.get_scenario_stream(challenge.id)
    queue, _ = await stream.subscribe(side="challenger")
    with ExitStack() as stack:
        for item in _llm_patches():
            stack.enter_context(item)
        stack.enter_context(patch.object(flows, "build_scenario_narration_global_stream_llm", return_value=_FakeChain(first_result)))
        stack.enter_context(patch.object(flows, "dispatch", dispatched))
        await flows.run_scenario_narration(challenge.id)
        events = await _drain(queue)
    assert events[-1]["type"] == "done"
    assert "error" not in {event["type"] for event in events}
    dispatched.assert_awaited_once_with("scenario_narration_retry", challenge.id, "global")

    with patch.object(flows, "build_scenario_narration_global_stream_llm", return_value=_FakeChain(repair_text)) as builder:
        await asyncio.gather(*(flows.retry_scenario_narration(challenge.id, "global") for _ in range(2)))
        builder.assert_called_once_with()
    async with async_session_factory() as db:
        stored = await db.get(ScenarioChallengeRun, challenge.id)
        progress = await db.get(ScenarioRosterProgress, {"roster_id": challenge.roster_id, "challenger_id": challenger.id})
        assert stored.status == "won" and stored.won
        assert progress.guess_credits == 3
        assert len(stored.messages) == 2
        assert stored.messages[-1]["challenger_text"] == _CHALLENGER_TEXT
        assert stored.messages[-1]["guardian_text"] == _GUARDIAN_TEXT
        assert stored.messages[-1]["omniscient"] == (stored.deduction_text or "") == repair_text.strip()
        assert stored.derived["narration_status"]["global"] == ("ready" if repair_text.strip() else "unavailable")


async def test_resolve_turn_carries_god_only_when_unlocked():
    """SSE turn 门控：全破的挑战者回合携带推演全文（仍无刻印正文）。"""
    challenge, _, _ = await _seed_resolving_challenge(
        roster_abilities=[{"name": "术一", "effect": "e1"}], cracked=[{"index": 1, "cracked": True}],
    )
    stream = stream_module.get_scenario_stream(challenge.id)
    challenger_queue, _ = await stream.subscribe(side="challenger")
    guardian_queue, _ = await stream.subscribe(side="guardian")

    with ExitStack() as stack:
        for p in _llm_patches():
            stack.enter_context(p)
        await asyncio.wait_for(flows.run_scenario_deduction(challenge.id), timeout=15)
        events = await _drain(challenger_queue)  # patch 作用域内等终局（同上）

    turn = next(e["turn"] for e in events if e["type"] == "turn")
    assert turn["omniscient"] == _GOD_TEXT
    assert "guardian_text" not in turn

    # 解锁者推演期即时读到正文：拼起来与落库全文一致，且全程带侧
    chunks = [e for e in events if e["type"] == "deduction_chunk"]
    assert chunks and all(e["side"] == "challenger" for e in chunks)
    assert "".join(e["text"] for e in chunks) == _GOD_TEXT

    # 同一场的刻印订阅者：推演正文一字都收不到
    guardian_events = await _drain(guardian_queue, timeout=1.0)
    assert _GOD_TEXT not in json.dumps(guardian_events, ensure_ascii=False)
    assert not [e for e in guardian_events if e["type"].startswith("deduction_")]


async def test_self_challenge_streams_god_like_unlocked():
    """挑战者就是刻印作者：无需任何看破进度也直播推演正文（判据是关系，不是试炼标记）。"""
    challenge, _, _ = await _seed_resolving_challenge(
        roster_abilities=[{"name": "术一", "effect": "e1"}, {"name": "术二", "effect": "e2"}],
        trial=True,
    )
    stream = stream_module.get_scenario_stream(challenge.id)
    challenger_queue, _ = await stream.subscribe(side="both")

    with ExitStack() as stack:
        for p in _llm_patches():
            stack.enter_context(p)
        await asyncio.wait_for(flows.run_scenario_deduction(challenge.id), timeout=15)
        events = await _drain(challenger_queue)

    chunks = [e for e in events if e["type"] == "deduction_chunk"]
    assert "".join(e["text"] for e in chunks) == _GOD_TEXT
    turn = next(e["turn"] for e in events if e["type"] == "turn")
    assert turn["omniscient"] == _GOD_TEXT


async def test_stream_endpoint_passes_subscriber_side():
    """端点按订阅者角色传侧别：挑战者→challenger，刻印→guardian。"""
    challenge, challenger, owner = await _seed_resolving_challenge()

    recorded: list[str | None] = []
    probe_queue: asyncio.Queue = asyncio.Queue()
    await probe_queue.put({"type": "done", "status": "won"})

    class _SpyStream:
        async def subscribe(self, side=None):
            recorded.append(side)
            return probe_queue, []

        def unsubscribe(self, queue):
            pass

    with patch.object(scenario_domain, "get_scenario_stream", lambda _: _SpyStream()):
        async with async_session_factory() as db:
            challenger_row = await db.get(User, challenger.id)
            owner_row = await db.get(User, owner.id)
        response = await scenario_domain.challenge_stream(challenge.id, current=challenger_row)
        generator = response.body_iterator
        assert (await generator.__anext__())  # 推进到首个事件，触发订阅
        await generator.aclose()
        response = await scenario_domain.challenge_stream(challenge.id, current=owner_row)
        generator = response.body_iterator
        assert (await generator.__anext__())
        await generator.aclose()
        # 无关用户 → 404
        async with async_session_factory() as db:
            stranger = User(username=f"sct_s_{uuid4().hex[:8]}", password_hash="x")
            db.add(stranger)
            await db.commit()
            await db.refresh(stranger)
        from fastapi import HTTPException

        with pytest.raises(HTTPException) as excinfo:
            await scenario_domain.challenge_stream(challenge.id, current=stranger)
        assert excinfo.value.status_code == 404

    assert recorded == ["challenger", "guardian"]


async def test_stream_endpoint_uses_both_side_for_self_challenge():
    """自己打自己的刻印：一条连接同时收两侧正文（side="both"）。"""
    challenge, challenger, _ = await _seed_resolving_challenge(trial=True)

    recorded: list[str | None] = []
    probe_queue: asyncio.Queue = asyncio.Queue()
    await probe_queue.put({"type": "done", "status": "won"})

    class _SpyStream:
        async def subscribe(self, side=None):
            recorded.append(side)
            return probe_queue, []

        def unsubscribe(self, queue):
            pass

    with patch.object(scenario_domain, "get_scenario_stream", lambda _: _SpyStream()):
        async with async_session_factory() as db:
            challenger_row = await db.get(User, challenger.id)
        response = await scenario_domain.challenge_stream(challenge.id, current=challenger_row)
        generator = response.body_iterator
        assert await generator.__anext__()
        await generator.aclose()

    assert recorded == ["both"]
