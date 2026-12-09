"""Decisions 使用内部网关并保留 Jev/Liquid 业务契约。"""
import json

import httpx
import pytest

from app.services.llm import decisions
from app.services.llm.gateway import billing_scope


def install_transport(monkeypatch, status=200):
    original = httpx.AsyncClient
    seen = []

    def respond(request):
        seen.append(request)
        return httpx.Response(status, json={
            "id": "decision", "model": "locked-decision",
            "answers": {"q": {"type": "noul", "noul": 0.9}, "refused": {"type": "refusal"}},
            "usage": {"input_tokens": 12, "output_tokens": 4},
        })

    monkeypatch.setattr(decisions.httpx, "AsyncClient",
                        lambda **kwargs: original(transport=httpx.MockTransport(respond), **kwargs))
    return seen


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["primary", "challenger"])
async def test_decisions_routes_through_gateway_and_keeps_typed_answers(monkeypatch, role):
    seen = install_transport(monkeypatch)
    records = []
    monkeypatch.setattr(decisions, "spawn_trace", lambda **kwargs: records.append(kwargs))
    trace = {"kind": "scenario", "trace_id": "battle-id"}
    with billing_scope("battle:test", 42) as billing:
        result = await decisions.decide("上下文", {"q": decisions.noul("是否成立？")}, model=role,
                                        operation="scenario_decision_test", trace_context=trace)
    request, = seen
    assert request.url.path == "/v1/decisions"
    assert request.headers["X-Decision-Role"] == role
    assert request.headers["X-LLM-User"] == "42"
    assert request.headers["X-LLM-Action"] == "battle:test"
    assert "model" not in json.loads(request.content)
    assert result.answers["q"].noul == 0.9
    assert result.refused_questions == ["refused"]
    assert trace["tokens_input"] == 12 and records[0]["tokens_output"] == 4
    assert billing.accepted[0]["node"] == "scenario_decision_test"


@pytest.mark.asyncio
async def test_decision_upstream_error_does_not_retry_same_source(monkeypatch):
    seen = install_transport(monkeypatch, status=502)
    with billing_scope("battle:test", 42) as billing:
        with pytest.raises(decisions.DecisionError) as ex:
            await decisions.decide("上下文", {"q": decisions.noul("是否成立？")})
    assert ex.value.status_code == 502
    assert len(seen) == 1
    assert not billing.accepted


@pytest.mark.asyncio
async def test_empty_questions_rejected():
    with pytest.raises(ValueError):
        await decisions.decide("上下文", {})
