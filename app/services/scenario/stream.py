"""小天下集单次挑战的 SSE 发布/订阅通道（跨实例事件总线）。

设计边界（docs/plans/2026-09-13-sse-scope-refactor.md）：SSE 只服务"满足条件的
LLM 节点输出"——推演正文（deduction_chunk，带 side，仅对该局已解锁者下发；未解锁者
推演期一条事件都不收，占位由前端自演）与双侧叙述（narration_chunk，带 side）实时
推送；阶段进度改由前端轮询驱动，stage 事件已退场；回放流随之移除（终态由端点查库
短路），转写快照在 Redis 短暂保留，本地缓冲用于 Redis 故障时降级。
内容断线续传（docs/plans/2026-10-02-sse-view-resume.md）：deduction_chunk 与
narration_chunk 在 _fanout 单入口处各进各桶（本地发布与 relay 转发共用该入口，
任意实例的通道对象都持有完整缓冲），订阅快照先补 deduction_snapshot 再补
narration_snapshot（推演必先于叙述），均为替换语义；终态随通道退场，非持久回放。

拓扑：
- 实时：publish() 先投本地订阅者队列，再向 Redis 全局频道广播信封（origin=实例号）。
  各实例的 relay 协程收到他人实例的事件后转投本地订阅者；自身 origin 跳过，防回环双投。
- 侧别过滤：订阅者登记侧别（challenger/guardian/both），带 side 的事件只投递给同侧
  订阅者（刻印收不到挑战者叙述正文）；登记 both 表示自己打自己的刻印，两侧正文都收。
  无 side 事件如 done/error 全体广播。
- 降级：Redis 不可用时退化为单进程模式（本地投递照旧，跨实例能力暂失），
  仅在状态翻转时打一条 warning 防刷屏。
"""

import asyncio
import json
import uuid
from uuid import UUID

from redis.exceptions import RedisError

from app.core.logger import get_logger
from app.core.metrics import SSE_STREAMS_ACTIVE
from app.core.redis import get_redis

logger = get_logger("scenario_stream")

INSTANCE_ID = uuid.uuid4().hex

_EVENTS_CHANNEL = "scenario:challenge-events"
_SNAPSHOT_TTL = 1800
_SNAPSHOT_APPEND = """
local current = redis.call('HGET', KEYS[1], 'generation')
if ARGV[2] == '0' then
    if current and current >= ARGV[1] then return 0 end
    redis.call('SET', KEYS[2], '', 'EX', ARGV[4])
elseif current ~= ARGV[1] or not redis.call('GET', KEYS[2]) then
    if current and current ~= ARGV[1] then return 0 end
    redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[4])
else
    local seq = tonumber(redis.call('HGET', KEYS[1], 'sequence'))
    if tonumber(ARGV[2]) <= seq then return 0 end
    redis.call('APPEND', KEYS[2], ARGV[3])
end
redis.call('HSET', KEYS[1], 'generation', ARGV[1], 'sequence', ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[4])
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('PUBLISH', ARGV[5], ARGV[6])
return 1
"""

_redis_ok = True


def _note_redis_failure(exc: Exception) -> None:
    global _redis_ok
    if _redis_ok:
        _redis_ok = False
        logger.warning("事件总线 Redis 不可用，退化为单进程模式：%s", exc)


def _note_redis_recovered() -> None:
    global _redis_ok
    if not _redis_ok:
        _redis_ok = True
        logger.warning("事件总线 Redis 已恢复")


def _snapshot_keys(challenge_id: UUID, channel: str, side: str) -> tuple[str, str]:
    key = f"scenario:live:{challenge_id}:{channel}:{side}"
    return key, key + ":text"


async def _read_snapshots(challenge_id: UUID, lanes: list[tuple[str, str]]) -> dict:
    async with get_redis().pipeline() as pipe:
        for channel, side in lanes:
            metadata, text = _snapshot_keys(challenge_id, channel, side)
            pipe.hmget(metadata, "generation", "sequence")
            pipe.get(text)
        states = await pipe.execute()
    return {
        key: (generation, int(sequence), text)
        for key, (generation, sequence), text in zip(lanes, states[::2], states[1::2], strict=True)
        if generation is not None and text is not None
    }


class ScenarioChallengeStream:
    """单条挑战的 SSE 发布/订阅通道（含侧别过滤）。"""

    def __init__(self, challenge_id: UUID) -> None:
        self.challenge_id = challenge_id
        self._subscribers: dict[asyncio.Queue, str | None] = {}  # 队列 → 订阅侧别（None=不过滤）
        self._emitted: list[dict] = []  # 本地快照：仅 done/error 等无侧别终局事件
        self._view_buffers: dict[str, str] = {}  # side → 叙述累计全文（重连补发用，随通道退场）
        self._god_buffers: dict[str, str] = {}  # side → 推演正文累计全文（同上，另立一桶）
        self._generations: dict[tuple[str, str], tuple[str, int]] = {}

    def _fanout(self, event: dict) -> None:
        side = event.get("side")
        kind = event.get("type")
        if side is not None and kind in {"narration_chunk", "deduction_chunk", "narration_reset", "deduction_reset",
                                         "narration_snapshot", "deduction_snapshot"}:
            channel, _, mode = kind.partition("_")
            key = (channel, side)
            buffers = self._god_buffers if channel == "deduction" else self._view_buffers
            generation = event.get("generation")
            sequence = event.get("sequence", -1)
            if mode in {"reset", "snapshot"}:
                if (latest := self._generations.get(key)) and latest >= (generation, sequence):
                    return
                self._generations[key] = (generation, sequence)
                buffers[side] = event.get("text", "")
            else:
                if generation:
                    latest = self._generations.get(key)
                    if latest and (latest[0] != generation or latest[1] >= sequence):
                        return
                    self._generations[key] = (generation, sequence)
                buffers[side] = buffers.get(side, "") + str(event.get("text", ""))
        for queue, subscriber_side in list(self._subscribers.items()):
            if (
                side is not None
                and subscriber_side is not None
                and subscriber_side != "both"  # both = 自己打自己的刻印，两侧正文都要
                and side != subscriber_side
            ):
                continue  # 侧别不符：刻印连接不投挑战者事件（含逐字正文）
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                # A stalled connection resumes from the shared snapshot after reconnecting.
                self._subscribers.pop(queue, None)
                while not queue.empty():
                    queue.get_nowait()
                queue.put_nowait(None)

    async def relay(self, event: dict) -> None:
        kind, generation = event["type"], event.get("generation")
        if generation and kind in {"deduction_chunk", "narration_chunk"}:
            channel, side, sequence = kind.partition("_")[0], event["side"], event["sequence"]
            key = (channel, side)
            latest = self._generations.get(key)
            if latest and latest >= (generation, sequence):
                return
            if latest != (generation, sequence - 1) and (latest is not None or sequence > 1):
                snapshot = (await _read_snapshots(self.challenge_id, [key])).get(key)
                if snapshot and snapshot[:2] >= (generation, sequence):
                    recovered_generation, recovered_sequence, text = snapshot
                    self._fanout({"type": f"{channel}_snapshot", "side": side, "generation": recovered_generation,
                                  "sequence": recovered_sequence, "text": text})
                    return
        self._fanout(event)

    async def subscribe(self, side: str | None = None) -> tuple[asyncio.Queue, list[dict]]:
        """登记本地订阅者（登记侧别用于过滤）并返回 (队列, 本地快照)。

        快照含：该侧已累计的推演正文（deduction_snapshot）与该侧叙述全文
        （narration_snapshot），均为替换语义，供断线重连补发；推演必先于叙述，
        故两份快照也按此序——view_snapshot 恒在最后一块。
        """
        queue: asyncio.Queue = asyncio.Queue(maxsize=128)
        self._subscribers[queue] = side
        SSE_STREAMS_ACTIVE.inc()
        snapshot: list[dict] = []
        # side="both"（自己打自己的刻印）要在一条连接上补两侧快照
        sides = ("challenger", "guardian") if side == "both" else ((side,) if side is not None else ())
        lanes = [(channel, current) for channel in ("deduction", "narration") for current in sides]
        shared = {}
        try:
            if lanes:
                shared = await _read_snapshots(self.challenge_id, lanes)
        except (RedisError, OSError):
            pass
        except BaseException:
            self.unsubscribe(queue)
            raise
        for key in lanes:
            channel, current = key
            buffers = self._god_buffers if channel == "deduction" else self._view_buffers
            local = self._generations.get(key)
            remote = shared.get(key)
            entry = {"type": f"{channel}_snapshot", "side": current}
            if remote and (not local or local <= remote[:2]):
                entry.update(generation=remote[0], sequence=remote[1], text=remote[2])
            elif current in buffers:
                entry["text"] = buffers[current]
                if local:
                    entry.update(generation=local[0], sequence=local[1])
            else:
                continue
            snapshot.append(entry)
        snapshot.extend(self._emitted)
        return queue, snapshot

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self._subscribers.pop(queue, None)
        SSE_STREAMS_ACTIVE.dec()

    async def publish(self, event: dict, *, replay: bool = True) -> None:
        if replay:
            self._emitted.append(event)
        self._fanout(event)
        await _broadcast_remote(self.challenge_id, event)
        if event.get("type") in {"done", "error"}:
            # 终态后端点靠查库短路，本地通道可退场
            _registry.pop(self.challenge_id, None)


async def _broadcast_remote(challenge_id: UUID, event: dict) -> None:
    """向其他实例广播事件；失败静默降级。"""
    try:
        envelope = json.dumps(
            {"origin": INSTANCE_ID, "challenge_id": str(challenge_id), "event": event},
            ensure_ascii=False,
        )
        if event.get("generation") is not None and event.get("sequence") is not None:
            channel = event["type"].partition("_")[0]
            keys = _snapshot_keys(challenge_id, channel, event["side"])
            await get_redis().eval(
                _SNAPSHOT_APPEND, 2, *keys, event["generation"], event["sequence"],
                event.get("text", ""), _SNAPSHOT_TTL, _EVENTS_CHANNEL, envelope,
            )
        else:
            await get_redis().publish(_EVENTS_CHANNEL, envelope)
        _note_redis_recovered()
    except (RedisError, OSError) as exc:
        _note_redis_failure(exc)


_relay_ready: asyncio.Event | None = None  # 当前 relay 完成订阅后置位（测试与巡检用）


async def start_scenario_event_relay() -> None:
    """跨实例事件中转：订阅全局频道，把他人实例的事件投给本地订阅者。

    常驻协程，随 FastAPI lifespan 启停；断线自动重连（5 秒退避）。
    """
    global _relay_ready
    _relay_ready = None  # 只认本轮自己的订阅信号，不继承上一轮/他实例的状态
    while True:
        try:
            pubsub = get_redis().pubsub()
            await pubsub.subscribe(_EVENTS_CHANNEL)
            subscribed = asyncio.Event()
            _relay_ready = subscribed
            subscribed.set()
            _note_redis_recovered()
            try:
                while True:
                    message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                    if not message or message.get("type") != "message":
                        continue
                    try:
                        envelope = json.loads(message["data"])
                        if envelope.get("origin") == INSTANCE_ID:
                            continue
                        stream = _registry.get(UUID(envelope["challenge_id"]))
                        if stream is not None:
                            event = envelope["event"]
                            await stream.relay(event)
                            if event["type"] in {"done", "error"}:
                                _registry.pop(stream.challenge_id, None)
                    except (json.JSONDecodeError, KeyError, ValueError) as exc:
                        logger.warning("忽略无法解析的事件信封：%s", exc)
            except (RedisError, OSError) as exc:
                _note_redis_failure(exc)
            finally:
                try:
                    await pubsub.aclose()
                except (RedisError, OSError):
                    pass
        except asyncio.CancelledError:
            raise
        except (RedisError, OSError) as exc:
            _note_redis_failure(exc)
        await asyncio.sleep(5)


_registry: dict[UUID, ScenarioChallengeStream] = {}


def get_scenario_stream(challenge_id: UUID) -> ScenarioChallengeStream:
    stream = _registry.get(challenge_id)
    if stream is None:
        stream = ScenarioChallengeStream(challenge_id)
        _registry[challenge_id] = stream
    return stream
