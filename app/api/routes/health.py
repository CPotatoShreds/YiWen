"""健康检查接口：进程存活 + DB/Redis 分项探活（负载均衡与巡检用）。"""
import asyncio
from collections.abc import Callable

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import text

from app.core.config import settings
from app.core.redis import get_limiter_redis, get_redis
from app.db.base import async_session_factory

router = APIRouter()


@router.get("/health")
async def health_check() -> JSONResponse:
    return await _check_health()


@router.get("/ready")
async def readiness_check(request: Request) -> JSONResponse:
    return await _check_health(request.state.ai_probe)


async def _redis_available(get_client: Callable[[], Redis]) -> bool:
    try:
        return bool(await get_client().ping())
    except (RedisError, OSError, TimeoutError):
        return False


async def _check_health(probe: httpx.AsyncClient | None = None) -> JSONResponse:
    db_ok = True
    try:
        async with async_session_factory() as db:
            await db.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 - 探活失败即不可用
        db_ok = False
    stream_ok, limiter_ok = await asyncio.gather(
        _redis_available(get_redis), _redis_available(get_limiter_redis),
    )
    gateway = {}
    if probe is not None:
        try:
            response = await probe.get(f"{settings.LLM_GATEWAY_URL.rstrip('/')}/health")
            response.raise_for_status()
            data = response.json()
            if isinstance(data, dict):
                gateway = data
        except (httpx.HTTPError, ValueError):
            pass
    healthy = db_ok and stream_ok and limiter_ok and (probe is None or bool(gateway.get("ok")))
    payload = {
        "status": "ok" if healthy else "degraded",
        "db": "ok" if db_ok else "fail",
        "redis": "ok" if stream_ok else "fail",
        "stream_redis": "ok" if stream_ok else "fail",
        "limiter_redis": "ok" if limiter_ok else "fail",
    }
    if probe is not None:
        payload["llm_gateway"] = "ok" if gateway.get("ok") else "unavailable"
        payload["platform"] = "available" if gateway.get("platform") else "unavailable"
        payload["decisions"] = "configured" if gateway.get("decisions_configured", gateway.get("decisions")) else "missing_config"
        payload["platform_configured"] = bool(gateway.get("platform_configured", gateway.get("platform")))
    # DB 不可达即实例不可用（503 供负载均衡摘除）；Redis 可降级，不影响健康判定
    return JSONResponse(status_code=200 if db_ok else 503, content=payload)
