"""健康检查接口：进程存活 + DB/Redis 分项探活（负载均衡与巡检用）。"""
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy import text

from app.core.config import settings
from app.core.redis import get_redis
from app.db.base import async_session_factory

router = APIRouter()


@router.get("/health")
async def health_check() -> JSONResponse:
    return await _check_health(require_decisions=False)


@router.get("/ready")
async def readiness_check() -> JSONResponse:
    return await _check_health(require_decisions=True)


async def _check_health(*, require_decisions: bool) -> JSONResponse:
    db_ok = True
    try:
        async with async_session_factory() as db:
            await db.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 - 探活失败即不可用
        db_ok = False
    redis_ok = True
    try:
        await get_redis().ping()
    except (RedisError, OSError, TimeoutError):
        redis_ok = False
    decision_configured = bool(settings.DECISION_API_KEY.strip()) if require_decisions else True
    ready = db_ok and decision_configured
    payload = {
        "status": "ok" if ready else "degraded",
        "db": "ok" if db_ok else "fail",
        "redis": "ok" if redis_ok else "fail",
    }
    if require_decisions:
        payload["decisions"] = "configured" if decision_configured else "missing_config"
    # DB 不可达即实例不可用（503 供负载均衡摘除）；Redis 可降级，不影响健康判定
    return JSONResponse(status_code=200 if ready else 503, content=payload)
