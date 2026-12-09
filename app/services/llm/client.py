"""LangChain 仅负责按现有 schema 解析内部模型网关的响应。"""

import asyncio

import httpx
from langchain_openai import ChatOpenAI

from app.core.config import get_settings
from app.services.llm.gateway import gateway_url, on_chat_request

_clients: dict[asyncio.AbstractEventLoop, httpx.AsyncClient] = {}


def chat_http_client() -> httpx.AsyncClient:
    loop = asyncio.get_running_loop()
    if loop not in _clients:
        _clients[loop] = httpx.AsyncClient(
            trust_env=False,
            limits=httpx.Limits(max_connections=256, max_keepalive_connections=64),
            event_hooks={"request": [on_chat_request]},
        )
    return _clients[loop]


async def close_chat_http_client() -> None:
    client = _clients.pop(asyncio.get_running_loop(), None)
    if client is not None:
        await client.aclose()


def build_chat_model(
    max_tokens: int | None = None,
    temperature: float | None = None,
) -> ChatOpenAI:
    return ChatOpenAI(
        api_key=get_settings().LLM_GATEWAY_TOKEN or "gateway-only",
        base_url=gateway_url("/v1"),
        model=get_settings().LLM_MODEL,
        http_async_client=chat_http_client(),
        max_retries=0,
        timeout=135,
        max_tokens=max_tokens,
        temperature=temperature,
        stream_usage=True,
        use_responses_api=False,
        http_socket_options=(),
    )
