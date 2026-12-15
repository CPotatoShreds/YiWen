"""登录与注册使用共享限流计数，存储异常由平台返回 503。"""

from slowapi import Limiter
from slowapi.util import get_remote_address

from app.core.config import settings

limiter = Limiter(
    key_func=get_remote_address,
    storage_uri=settings.LLM_LIMIT_REDIS_URL,
    storage_options={"socket_connect_timeout": 1, "socket_timeout": 1},
)
