"""数据库引擎与会话管理（SQLAlchemy 2.0 + async）。"""
import logging
from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import NullPool

from app.core.config import settings

# asyncpg 连接绑定到创建它的事件循环。pytest 在独立的 TestClient 事件循环之间禁用连接池。
if settings.DB_POOL_ENABLED:
    _engine_kwargs: dict = {
        "pool_size": settings.DB_POOL_SIZE,
        "max_overflow": settings.DB_MAX_OVERFLOW,
        "pool_pre_ping": True,
    }
else:
    _engine_kwargs = {"poolclass": NullPool}

engine = create_async_engine(settings.DATABASE_URL, echo=False, **_engine_kwargs)
async_session_factory = async_sessionmaker(engine, expire_on_commit=False)

logger = logging.getLogger(__name__)


class Base(DeclarativeBase):
    """所有 ORM 模型的基类。"""


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI 依赖：为每个请求提供一个数据库会话。

    连接被服务端终止（PG 空闲终止/重启）后，会话关闭时的 rollback 会对死连接抛 InterfaceError；
    asyncpg 的 _rollback_and_discard 已把该连接丢弃（池下次检出 pool_pre_ping 自检重连）。
    这里吞掉清理错误，不让它反噬已完成请求（请求本身已成功或已抛自己的异常）。
    """
    session = async_session_factory()
    try:
        yield session
    finally:
        try:
            await session.close()
        except Exception:  # noqa: BLE001 - 死连接清理失败：仅记录并丢弃，不反噬请求
            logger.debug("db session close failed; dead connection discarded")
