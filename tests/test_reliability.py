import asyncio
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.services.llm.gateway import apply_call_headers, billing_scope
from app.services.llm.reliability import ChainFailure, ainvoke_with_reliability


def test_retry_uses_second_gateway_route_and_only_accepts_its_result():
    attempts = []
    chain = MagicMock()

    async def model(_input):
        request = httpx.Request("POST", "http://gateway/v1/chat/completions")
        apply_call_headers(request)
        number = int(request.headers["X-LLM-Attempt"])
        attempts.append(number)
        if number == 0:
            raise TimeoutError("stalled")
        return "ok"

    chain.ainvoke = AsyncMock(side_effect=model)
    with billing_scope("ability:test", 123) as billing:
        assert asyncio.run(ainvoke_with_reliability(chain, {"k": 1}, operation="understanding")) == "ok"
    assert attempts == [0, 1]
    assert billing.accepted == [{"node": "understanding", "step": "understanding", "number": 1}]


def test_platform_only_node_tries_only_once():
    chain = MagicMock()
    chain.ainvoke = AsyncMock(side_effect=TimeoutError("stalled"))
    with pytest.raises(ChainFailure) as exc:
        asyncio.run(ainvoke_with_reliability(chain, {"k": 1}, operation="scenario"))
    assert exc.value.operation == "scenario"
    assert exc.value.attempts == 1
