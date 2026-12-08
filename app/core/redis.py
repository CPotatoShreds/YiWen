"""Redis 异步客户端（按事件循环缓存；asyncpg/redis 连接均绑定 loop，跨 loop 复用会撞已关闭循环）。

通用缓存的调用方可按需降级。独立教程使用仅内存的专用 Redis，
出错时暂停开启和读取，避免丢失限额约束。
"""

import asyncio

import redis.asyncio as aioredis

from app.core.config import get_settings

_clients: dict[tuple[int, str], tuple[asyncio.AbstractEventLoop, aioredis.Redis]] = {}


def get_redis() -> aioredis.Redis:
    """当前事件循环内缓存的 Redis 客户端；循环关闭后自动换新。"""
    return _client(get_settings().REDIS_URL)


def get_tutorial_redis() -> aioredis.Redis:
    return _client(get_settings().TUTORIAL_REDIS_URL)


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
