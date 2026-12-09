"""模型调用的业务校验与追踪。网关负责上游并发及硬超时。"""

import asyncio
import time
from collections.abc import AsyncIterator
from contextlib import aclosing

from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.runnables import Runnable
from pydantic import BaseModel

from app.core.logger import get_logger
from app.core.metrics import record_llm_call
from app.services.llm.gateway import Attempt, accept, attempt_step, current_attempt

logger = get_logger("reliability")

LLM_TIMEOUT_SECONDS = 135

# 追踪落库后台任务集合：防 GC 回收未完成的任务
_trace_tasks: set[asyncio.Task] = set()


def _safe_serialize(value) -> object:
    """把任意模型输出/输入序列化为可 JSON 化的对象。

    - pydantic BaseModel（结构化输出）→ model_dump()
    - 含 content/role 的消息对象 → 提取字段转 dict
    - dict / list / str → 原样
    - 其余 → repr 兜底（避免 JSON 落库抛异常）
    """
    if isinstance(value, BaseModel):
        return value.model_dump()
    if isinstance(value, dict):
        return {k: _safe_serialize(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_safe_serialize(v) for v in value]
    if isinstance(value, tuple):
        return [_safe_serialize(v) for v in value]
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    # langchain 消息对象（BaseMessage）：取可读字段
    content = getattr(value, "content", None)
    if content is not None:
        return _safe_serialize(content)
    try:
        return repr(value)
    except Exception:  # noqa: BLE001 - repr 兜底本身不应失败
        return "<unserializable>"


async def _write_trace(
    *,
    kind: str,
    operation: str,
    status: str,
    trace_id: str | None,
    request_json: object | None,
    response_json: object | None,
    error: str | None,
    latency_ms: int,
    tokens_input: int = 0,
    tokens_output: int = 0,
) -> None:
    """异步落库一条 LLM 追踪记录；失败静默（追踪不影响主流程）。"""
    try:
        from app.db.base import async_session_factory
        from app.models.llm_trace import LlmTrace

        async with async_session_factory() as db:
            db.add(
                LlmTrace(
                    kind=kind,
                    operation=operation,
                    status=status,
                    trace_id=trace_id,
                    request_json=request_json,
                    response_json=response_json,
                    error=error,
                    latency_ms=latency_ms,
                    tokens_input=tokens_input,
                    tokens_output=tokens_output,
                )
            )
            await db.commit()
    except Exception:  # noqa: BLE001 - 追踪失败静默，不阻塞 LLM 主流程
        logger.warning("llm_trace_write_failed op=%s status=%s", operation, status)


def _spawn_trace(**kwargs) -> None:
    """fire-and-forget 落库：独立会话 + 后台任务，跟踪集合防 GC。"""
    task = asyncio.create_task(_write_trace(**kwargs))
    _trace_tasks.add(task)
    task.add_done_callback(_trace_tasks.discard)


def spawn_trace(**kwargs) -> None:
    """公开的追踪落库入口：同包内其他 LLM 调用层复用 fire-and-forget 语义。"""
    _spawn_trace(**kwargs)


class ChainFailure(RuntimeError):
    """LLM 调用重试耗尽后抛出：携带操作名与尝试次数，供上层决定降级/中断。"""

    def __init__(self, operation: str, attempts: int, cause: Exception) -> None:
        self.operation = operation
        self.attempts = attempts
        super().__init__(f"LLM 调用失败（{operation}，{attempts} 次尝试均失败）")


class _UsageCaptureCallback(BaseCallbackHandler):
    """捕获单次 LLM 调用的 token 用量。

    挂在 `config={"callbacks": [...]}` 上，`on_llm_end` 同步执行：只读 usage、不 I/O、
    不抛异常（异常吞掉保持 0）。结果存进捕获器自身，由调用方在落库时读取。
    """

    def __init__(self) -> None:
        self.tokens_input: int = 0
        self.tokens_output: int = 0
        self.finish_reason: str | None = None

    def on_llm_end(self, response, **kwargs) -> None:
        try:
            token_usage = (getattr(response, "llm_output", None) or {}).get("token_usage") or {}
            generation = next((item for batch in getattr(response, "generations", []) for item in batch), None)
            message = getattr(generation, "message", None)
            metadata = getattr(message, "response_metadata", None) or {}
            info = getattr(generation, "generation_info", None) or {}
            self.finish_reason = info.get("finish_reason") or metadata.get("finish_reason")
            usage = getattr(message, "usage_metadata", None) or {}
            self.tokens_input = int(token_usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
            self.tokens_output = int(token_usage.get("completion_tokens") or usage.get("output_tokens") or 0)
        except Exception:  # noqa: BLE001 - 用量捕获失败保持 0，绝不外抛
            self.tokens_input = 0
            self.tokens_output = 0


def _record(operation, trace, request, value, error, start, capture) -> None:
    status = "fail" if error else "ok"
    latency = int((time.monotonic() - start) * 1000)
    logger.info("llm_%s op=%s dur=%.2fs", status, operation, latency / 1000)
    record_llm_call(operation, status)
    if trace is None or trace.get("kind") == "tutorial":
        return
    tokens = {"tokens_input": capture.tokens_input, "tokens_output": capture.tokens_output}
    if error is None:
        trace.update(latency_ms=latency, **tokens)
    _spawn_trace(
        kind=trace.get("kind", "background"), trace_id=trace.get("trace_id"), operation=operation,
        status=status, request_json=_safe_serialize(request), response_json=_safe_serialize(value),
        error=type(error).__name__ if error else None, latency_ms=latency, **tokens,
    )


async def ainvoke_with_reliability(
    chain, kwargs, *, operation: str, trace_context: dict | None = None,
    step: str | None = None,
) -> object:
    """只有具备两种凭证来源的节点才请求第二条路线。"""
    attempts = 2 if operation == "understanding" else 1
    for number in range(attempts):
        capture = _UsageCaptureCallback()
        attempt = Attempt(operation, attempt_step(operation, step), number)
        marker = current_attempt.set(attempt)
        start = time.monotonic()
        try:
            async with asyncio.timeout(LLM_TIMEOUT_SECONDS):
                if isinstance(chain, Runnable):
                    result = await chain.ainvoke(kwargs, config={"callbacks": [capture]})
                else:
                    result = await chain.ainvoke(kwargs)
            if result is None:
                raise ValueError("模型未返回有效结构化结果")
            accept(attempt)
            _record(operation, trace_context, kwargs, result, None, start, capture)
            return result
        except Exception as exc:
            _record(operation, trace_context, kwargs, None, exc, start, capture)
            if number + 1 == attempts:
                raise ChainFailure(operation, number + 1, exc) from exc
        finally:
            current_attempt.reset(marker)
    raise AssertionError("at least one attempt is required")


async def astream_with_reliability(
    chain, kwargs, *, operation: str, trace_context: dict | None = None,
    require_text: bool = False, step: str | None = None, number: int = 0,
) -> AsyncIterator[object]:
    """一次流式尝试。各视角的替换和重播由对局任务负责。"""
    capture = _UsageCaptureCallback()
    attempt = Attempt(operation, attempt_step(operation, step), number)
    marker = current_attempt.set(attempt)
    start = time.monotonic()
    collected: list[object] = []
    try:
        async with asyncio.timeout(LLM_TIMEOUT_SECONDS):
            if isinstance(chain, Runnable):
                async with aclosing(chain.astream(kwargs, config={"callbacks": [capture]})) as frames:
                    async for chunk in frames:
                        if chunk is not None:
                            collected.append(chunk)
                            yield chunk
            else:
                result = await chain.ainvoke(kwargs)
                collected.append(result)
                yield result
        if require_text and not any(isinstance(part, str) and part.strip() for part in collected):
            raise ValueError("转写正文为空")
        accept(attempt)
        value = "".join(collected) if all(isinstance(c, str) for c in collected) else collected
        _record(operation, trace_context, kwargs, value, None, start, capture)
    except Exception as exc:
        _record(operation, trace_context, kwargs, None, exc, start, capture)
        raise ChainFailure(operation, number + 1, exc) from exc
    finally:
        current_attempt.reset(marker)
