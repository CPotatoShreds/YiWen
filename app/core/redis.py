"""Redis 异步客户端（按事件循环缓存；asyncpg/redis 连接均绑定 loop，跨 loop 复用会撞已关闭循环）。

事件 Redis 与限流 Redis 使用独立实例，连接池按地址区分。
"""

import asyncio

import redis.asyncio as aioredis

from app.core.config import get_settings

_clients: dict[tuple[int, str], tuple[asyncio.AbstractEventLoop, aioredis.Redis]] = {}


def get_redis() -> aioredis.Redis:
    """当前事件循环内缓存的 Redis 客户端；循环关闭后自动换新。"""
    return _client(get_settings().REDIS_URL)


def get_limiter_redis() -> aioredis.Redis:
    return _client(get_settings().LLM_LIMIT_REDIS_URL)


def _client(url: str) -> aioredis.Redis:
    loop = asyncio.get_running_loop()
    cache_key = (id(loop), url)
    cached = _clients.get(cache_key)
    if cached is not None and cached[0] is loop and not loop.is_closed():
        return cached[1]
    # 清掉已关闭循环的孤儿连接，防连接池堆积
    for key, (owner, _) in list(_clients.items()):
        if owner.is_closed():
            _clients.pop(key, None)
    client = aioredis.from_url(
        url,
        decode_responses=True,
        socket_connect_timeout=1,
        socket_timeout=1,
    )
    _clients[cache_key] = (loop, client)
    return client
