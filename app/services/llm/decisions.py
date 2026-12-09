"""OpenRouter Decisions 请求与响应的业务数据结构。"""

import time
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.core.config import get_settings
from app.core.metrics import record_llm_call
from app.services.llm.gateway import Attempt, accept, apply_call_headers, attempt_step, current_attempt, gateway_url
from app.services.llm.reliability import ChainFailure, spawn_trace

DECISION_TIMEOUT_SECONDS = 40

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


async def decide(
    state: str | dict | list[dict],
    questions: dict[str, DecisionQuestion],
    *,
    model: str | DecisionRole | None = None,
    operation: str = "decision",
    trace_context: dict | None = None,
    session_id: str | None = None,
    provider: dict | None = None,
) -> DecisionResult:
    if not questions:
        raise ValueError("questions 不能为空")
    role = "challenger" if model == "challenger" or model == resolve_model("challenger") else "primary"
    if model not in (None, "primary", "challenger", resolve_model(role)):
        raise DecisionConfigError("模型超出平台决策配置")
    body = {"state": state, "questions": {name: q.model_dump(exclude_none=True) for name, q in questions.items()}}
    if session_id:
        body["session_id"] = session_id
    if provider:
        body["provider"] = provider
    attempt = Attempt(operation, attempt_step(operation), 0)
    marker = current_attempt.set(attempt)
    start = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=DECISION_TIMEOUT_SECONDS, trust_env=False) as client:
            request = client.build_request("POST", gateway_url("/v1/decisions"), json=body,
                                           headers={"X-Decision-Role": role})
            apply_call_headers(request)
            response = await client.send(request)
        response.raise_for_status()
        result = DecisionResult.model_validate(response.json())
    except (httpx.HTTPError, ValidationError, ValueError) as exc:
        record_llm_call(operation, "fail")
        status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
        raise DecisionError(operation, 1, exc, status_code=status) from exc
    finally:
        current_attempt.reset(marker)

    accept(attempt)
    latency = int((time.monotonic() - start) * 1000)
    record_llm_call(operation, "ok")
    if trace_context and trace_context.get("kind") != "tutorial":
        tokens = {"tokens_input": result.usage.input_tokens, "tokens_output": result.usage.output_tokens}
        trace_context.update(latency_ms=latency, **tokens)
        spawn_trace(
            kind=trace_context.get("kind", "background"), operation=operation, status="ok",
            trace_id=trace_context.get("trace_id"), request_json=body, response_json=result.model_dump(mode="json"),
            error=None, latency_ms=latency, **tokens,
        )
    return result
