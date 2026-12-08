"""决策模型接入层：OpenRouter Decisions API（Jev 主选 / Liquid 做 A/B）。

与 `client.py` 的 ChatOpenAI 链路不同，Decisions API 不是 OpenAI Chat Completions：
请求是 `state + questions`，响应是带概率的结构化 `answers`，不生成自由文本。
本层只负责协议、超时/重试/并发与追踪；业务节点自行把提示词上下文映射为 `state`，
再把 `choice` / `score` / `noul` 答案转成领域结果。

A/B 用法：
    primary = await decide(state, questions, model="primary")
    challenger = await decide(state, questions, model="challenger")

生产环境请钉版本化模型 ID（如 `typesafe/jev-1.14`），不要用 `~typesafe/jev-latest`；
响应里的 `model` 字段是实际服务版本，追踪时会原样落库。
"""

import asyncio
import json
import time
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import get_settings
from app.core.logger import get_logger
from app.core.metrics import record_llm_call
from app.services.llm.reliability import ChainFailure, llm_semaphore, spawn_trace

logger = get_logger("decisions")

# 单次决策请求的硬上限（秒）：决策模型正常在 1 秒级返回，30 秒已足够覆盖长上下文
DECISION_TIMEOUT_SECONDS = 30
DECISION_MAX_RETRIES = 2
_RETRYABLE_STATUS = frozenset({408, 409, 425, 429, 500, 502, 503, 504})

DecisionRole = Literal["primary", "challenger"]


class DecisionQuestion(BaseModel):
    """单条定型问题；criteria 的形状随 type 变化（choice=映射，score=有序列表）。"""

    type: Literal["noul", "choice", "score", "box"]
    instructions: str
    criteria: dict[str, str] | list[str] | None = None


class DecisionAnswer(BaseModel):
    """单条答案；字段按题型出现，refusal 时只有 type。"""

    model_config = ConfigDict(extra="allow")

    type: str
    noul: float | None = None
    choice: str | None = None
    score: float | None = None
    probabilities: dict[str, float] | None = None
    legend: dict[str, str] | None = None
    box: dict[str, float] | None = None
    confidence: float | None = None


class DecisionUsage(BaseModel):
    model_config = ConfigDict(extra="allow")

    input_tokens: int = 0
    output_tokens: int = 0
    cost: float = 0.0


class DecisionResult(BaseModel):
    """Decisions API 响应；`model` 是实际服务版本，不是请求里的别名。"""

    model_config = ConfigDict(extra="allow")

    id: str | None = None
    model: str
    provider: str | None = None
    answers: dict[str, DecisionAnswer]
    usage: DecisionUsage = Field(default_factory=DecisionUsage)

    @property
    def refused_questions(self) -> list[str]:
        """返回被提供方拒答的问题名；调用方应按业务要求 fail-closed。"""
        return [name for name, answer in self.answers.items() if answer.type == "refusal"]


class DecisionConfigError(RuntimeError):
    """缺少 API key 等配置问题，未发起请求。"""


class DecisionError(ChainFailure):
    """Decisions API 调用失败：重试耗尽或遇到不可重试错误。"""

    def __init__(
        self,
        operation: str,
        attempts: int,
        cause: Exception,
        *,
        status_code: int | None = None,
    ) -> None:
        super().__init__(operation, attempts, cause)
        self.cause = cause
        self.status_code = status_code

    def __str__(self) -> str:
        if self.status_code is not None:
            return f"决策模型调用失败（{self.operation}，HTTP {self.status_code}）：{self.cause}"
        return f"决策模型调用失败（{self.operation}，{self.attempts} 次尝试）：{self.cause}"


def noul(instructions: str, *, criteria: dict[str, str] | None = None) -> DecisionQuestion:
    return DecisionQuestion(type="noul", instructions=instructions, criteria=criteria)


def choice(instructions: str, options: dict[str, str]) -> DecisionQuestion:
    return DecisionQuestion(type="choice", instructions=instructions, criteria=options)


def score(instructions: str, levels: list[str]) -> DecisionQuestion:
    return DecisionQuestion(type="score", instructions=instructions, criteria=levels)


def box(instructions: str) -> DecisionQuestion:
    return DecisionQuestion(type="box", instructions=instructions)


def resolve_model(model: str | DecisionRole | None = None) -> str:
    """把 A/B 角色解析为模型 ID；显式模型 ID 原样返回。"""
    s = get_settings()
    if model is None or model == "primary":
        return s.DECISION_MODEL_PRIMARY
    if model == "challenger":
        return s.DECISION_MODEL_CHALLENGER
    return model


def _error_detail(response: httpx.Response) -> str:
    try:
        data = response.json()
    except Exception:  # noqa: BLE001 - 非 JSON 错误体按纯文本截断
        return response.text[:300]
    if isinstance(data, dict):
        error = data.get("error")
        if isinstance(error, dict):
            code = error.get("code")
            message = error.get("message")
            if code is not None and message:
                return f"{code}: {message}"[:300]
            if message:
                return str(message)[:300]
        return json.dumps(data, ensure_ascii=False)[:300]
    return str(data)[:300]


def _is_retryable(status_code: int, detail: str) -> bool:
    """5xx/限流可重试；提供方明确拒答（refusal/refused）重试也不会变。"""
    if status_code not in _RETRYABLE_STATUS:
        return False
    return "refus" not in detail.lower()


async def decide(
    state: str | dict | list[dict],
    questions: dict[str, DecisionQuestion],
    *,
    model: str | DecisionRole | None = None,
    operation: str = "decision",
    trace_context: dict | None = None,
    session_id: str | None = None,
    provider: dict | None = None,
    max_retries: int = DECISION_MAX_RETRIES,
    base_delay: float = 1.0,
) -> DecisionResult:
    """调用一次 Decisions API；失败按指数退避重试，耗尽抛 DecisionError。

    - `model` 传 `"primary"` / `"challenger"` 使用配置里的 Jev / Liquid，传具体 ID 则原样使用。
    - `trace_context`（含 kind / trace_id）非空时，请求与响应落库 `llm_traces`。
    - 并发与常规 LLM 共用 `llm_semaphore`，避免判定请求绕过全局在途上限。
    """
    if not questions:
        raise ValueError("questions 不能为空")

    s = get_settings()
    api_key = s.DECISION_API_KEY.strip()
    if not api_key:
        raise DecisionConfigError("未配置 DECISION_API_KEY（OpenRouter Decisions API）")

    body: dict = {
        "model": resolve_model(model),
        "state": state,
        "questions": {name: q.model_dump(exclude_none=True) for name, q in questions.items()},
    }
    if session_id:
        body["session_id"] = session_id
    if provider:
        body["provider"] = provider

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "User-Agent": "ynfight/0.2",
        "X-Title": "ynfight",
    }
    kind = (trace_context or {}).get("kind", "background")
    trace_id = (trace_context or {}).get("trace_id")
    last_error: Exception = RuntimeError("unknown")
    last_status: int | None = None

    for attempt in range(max_retries + 1):
        start = time.monotonic()
        retryable = False
        try:
            async with llm_semaphore, httpx.AsyncClient(
                timeout=DECISION_TIMEOUT_SECONDS
            ) as client:
                response = await client.post(s.DECISION_API_URL, headers=headers, json=body)
            if response.status_code >= 400:
                detail = _error_detail(response)
                last_error = RuntimeError(f"HTTP {response.status_code}: {detail}")
                last_status = response.status_code
                retryable = _is_retryable(response.status_code, detail)
            else:
                try:
                    result = DecisionResult.model_validate(response.json())
                except (ValueError, ValidationError) as exc:
                    last_error = exc
                    last_status = response.status_code
                else:
                    latency = int((time.monotonic() - start) * 1000)
                    logger.info(
                        "decision_ok op=%s model=%s attempt=%d dur=%.2fs cost=%.8f tokens=%d/%d",
                        operation,
                        result.model,
                        attempt,
                        latency / 1000,
                        result.usage.cost,
                        result.usage.input_tokens,
                        result.usage.output_tokens,
                    )
                    record_llm_call(operation, "ok")
                    if trace_context and kind != "tutorial":
                        trace_context.update(
                            {
                                "latency_ms": latency,
                                "tokens_input": result.usage.input_tokens,
                                "tokens_output": result.usage.output_tokens,
                            }
                        )
                        spawn_trace(
                            kind=kind,
                            operation=operation,
                            status="ok",
                            trace_id=trace_id,
                            request_json=body,
                            response_json=json.loads(result.model_dump_json()),
                            error=None,
                            latency_ms=latency,
                            tokens_input=result.usage.input_tokens,
                            tokens_output=result.usage.output_tokens,
                        )
                    return result
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            last_error = exc
            last_status = None
            retryable = True
        except Exception as exc:  # noqa: BLE001 - 未知异常不重试，保留原始错误
            last_error = exc
            last_status = None

        latency = int((time.monotonic() - start) * 1000)
        logger.warning(
            "decision_fail op=%s attempt=%d dur=%.2fs status=%s type=%s err=%.200s",
            operation,
            attempt,
            latency / 1000,
            last_status,
            type(last_error).__name__,
            str(last_error) if kind != "tutorial" else "",
        )
        record_llm_call(operation, "fail")
        if trace_context and kind != "tutorial":
            spawn_trace(
                kind=kind,
                operation=operation,
                status="fail",
                trace_id=trace_id,
                request_json=body,
                response_json=None,
                error=str(last_error)[:500],
                latency_ms=latency,
            )
        if retryable and attempt < max_retries:
            delay = base_delay * (2**attempt)
            logger.info("decision_retry op=%s attempt=%d wait=%.1fs", operation, attempt, delay)
            await asyncio.sleep(delay)
            continue
        raise DecisionError(operation, attempt + 1, last_error, status_code=last_status) from last_error

    raise DecisionError(operation, max_retries + 1, last_error)
