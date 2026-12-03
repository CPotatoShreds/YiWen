"""Decisions API 模型层：请求形状、A/B 角色、重试与拒答语义。"""

import json
from types import SimpleNamespace
from typing import ClassVar
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.services.llm import decisions
from app.services.llm.decisions import DecisionConfigError, DecisionError


class FakeResponse:
    def __init__(self, status_code: int, payload=None, text: str | None = None) -> None:
        self.status_code = status_code
        self._payload = payload
        self.text = text if text is not None else json.dumps(payload or {}, ensure_ascii=False)

    def json(self):
        if self._payload is None:
            raise ValueError("no json")
        return self._payload


class FakeAsyncClient:
    responses: ClassVar[list] = []
    calls: ClassVar[list] = []

    def __init__(self, **kwargs) -> None:
        self.kwargs = kwargs

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def post(self, url, **kwargs):
        FakeAsyncClient.calls.append((url, kwargs.get("headers"), kwargs.get("json")))
        item = FakeAsyncClient.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def _payload(model: str = "typesafe/jev-1.14-20261014", answers=None) -> dict:
    return {
        "id": "gen-dec-1",
        "model": model,
        "provider": "TypeSafe",
        "answers": answers or {"is_risk": {"type": "noul", "noul": 0.97}},
        "usage": {"input_tokens": 297, "output_tokens": 24, "cost": 0.000012474},
    }


@pytest.fixture(autouse=True)
def fake_env(monkeypatch):
    FakeAsyncClient.responses = []
    FakeAsyncClient.calls = []
    settings = SimpleNamespace(
        DECISION_API_KEY="test-key",
        DECISION_API_URL="https://example.test/decisions",
        DECISION_MODEL_PRIMARY="typesafe/jev-1.14",
        DECISION_MODEL_CHALLENGER="liquid/d1.2-ultra",
    )
    monkeypatch.setattr(decisions, "get_settings", lambda: settings)
    monkeypatch.setattr(
        decisions,
        "httpx",
        SimpleNamespace(
            AsyncClient=FakeAsyncClient,
            TimeoutException=httpx.TimeoutException,
            TransportError=httpx.TransportError,
        ),
    )
    sleep = AsyncMock()
    monkeypatch.setattr(decisions, "asyncio", SimpleNamespace(sleep=sleep))
    trace = MagicMock()
    monkeypatch.setattr(decisions, "spawn_trace", trace)
    return SimpleNamespace(sleep=sleep, trace=trace, settings=settings)


async def test_decide_uses_primary_and_parses(fake_env):
    FakeAsyncClient.responses = [FakeResponse(200, _payload())]

    result = await decisions.decide(
        "对局摘要", {"is_risk": decisions.noul("是否有取消意图？")}, operation="test_decision"
    )

    assert result.model == "typesafe/jev-1.14-20261014"
    assert result.answers["is_risk"].noul == 0.97
    assert result.usage.cost == pytest.approx(0.000012474)
    url, headers, body = FakeAsyncClient.calls[0]
    assert url == "https://example.test/decisions"
    assert headers["Authorization"] == "Bearer test-key"
    assert body["model"] == "typesafe/jev-1.14"
    assert body["questions"]["is_risk"] == {"type": "noul", "instructions": "是否有取消意图？"}


def test_resolve_model_roles(fake_env):
    assert decisions.resolve_model() == "typesafe/jev-1.14"
    assert decisions.resolve_model("primary") == "typesafe/jev-1.14"
    assert decisions.resolve_model("challenger") == "liquid/d1.2-ultra"
    assert decisions.resolve_model("google/gemini-decision-1") == "google/gemini-decision-1"


async def test_challenger_role_changes_request_model(fake_env):
    FakeAsyncClient.responses = [FakeResponse(200, _payload("liquid/d1.2-ultra-20261116"))]

    result = await decisions.decide(
        "state", {"q": decisions.choice("谁赢？", {"a": "甲", "b": "乙"})}, model="challenger"
    )

    assert result.model == "liquid/d1.2-ultra-20261116"
    assert FakeAsyncClient.calls[0][2]["model"] == "liquid/d1.2-ultra"


async def test_http_400_is_not_retried(fake_env):
    FakeAsyncClient.responses = [FakeResponse(400, {"error": {"message": "bad request"}})]

    with pytest.raises(DecisionError) as exc:
        await decisions.decide("state", {"q": decisions.noul("?")}, operation="op")

    assert exc.value.status_code == 400
    assert exc.value.attempts == 1
    assert len(FakeAsyncClient.calls) == 1


async def test_http_500_is_retried_then_succeeds(fake_env):
    FakeAsyncClient.responses = [
        FakeResponse(500, {"error": {"message": "upstream"}}),
        FakeResponse(200, _payload(answers={"q": {"type": "noul", "noul": 0.97}})),
    ]

    result = await decisions.decide("state", {"q": decisions.noul("?")})

    assert result.answers["q"].noul == 0.97
    assert len(FakeAsyncClient.calls) == 2
    fake_env.sleep.assert_awaited_once()


async def test_provider_refusal_502_is_not_retried(fake_env):
    payload = {"error": {"code": 502, "message": 'OpenAI refused to answer question "q"'}}
    FakeAsyncClient.responses = [FakeResponse(502, payload)]

    with pytest.raises(DecisionError) as exc:
        await decisions.decide("state", {"q": decisions.noul("?")})

    assert exc.value.status_code == 502
    assert len(FakeAsyncClient.calls) == 1


async def test_refusal_answer_is_exposed(fake_env):
    FakeAsyncClient.responses = [
        FakeResponse(
            200,
            {
                "model": "typesafe/jev-1.14-20261014",
                "answers": {"rule_break": {"type": "refusal"}},
                "usage": {},
            },
        )
    ]

    result = await decisions.decide("state", {"rule_break": decisions.noul("?")})

    assert result.refused_questions == ["rule_break"]


async def test_missing_key_raises_before_request(fake_env):
    fake_env.settings.DECISION_API_KEY = ""

    with pytest.raises(DecisionConfigError):
        await decisions.decide("state", {"q": decisions.noul("?")})

    assert FakeAsyncClient.calls == []


async def test_timeout_is_retried_then_fails(fake_env):
    FakeAsyncClient.responses = [
        httpx.TimeoutException("timeout"),
        httpx.TimeoutException("timeout"),
        httpx.TimeoutException("timeout"),
    ]

    with pytest.raises(DecisionError) as exc:
        await decisions.decide("state", {"q": decisions.noul("?")})

    assert exc.value.attempts == 3
    assert exc.value.status_code is None
    assert len(FakeAsyncClient.calls) == 3


async def test_trace_receives_tokens_and_operation(fake_env):
    FakeAsyncClient.responses = [FakeResponse(200, _payload())]
    trace_context = {"kind": "scenario", "trace_id": "trace-1"}

    await decisions.decide(
        "state",
        {"q": decisions.noul("?")},
        operation="battle_ruling",
        trace_context=trace_context,
    )

    kwargs = fake_env.trace.call_args.kwargs
    assert kwargs["kind"] == "scenario"
    assert kwargs["operation"] == "battle_ruling"
    assert kwargs["tokens_input"] == 297
    assert kwargs["tokens_output"] == 24
    assert kwargs["response_json"]["usage"]["cost"] == pytest.approx(0.000012474)
    assert trace_context["latency_ms"] >= 0


async def test_empty_questions_rejected(fake_env):
    with pytest.raises(ValueError):
        await decisions.decide("state", {})

    assert FakeAsyncClient.calls == []
