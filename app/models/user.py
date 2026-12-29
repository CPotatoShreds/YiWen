"""异闻师账号与角色。"""

from datetime import datetime

from sqlalchemy import DateTime, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

ROLE_USER = "user"
ROLE_ADMIN = "admin"


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    guide: Mapped[dict] = mapped_column(JSONB, server_default="{}")
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True)
    password_hash: Mapped[str] = mapped_column(String(128))
    role: Mapped[str] = mapped_column(String(16), default=ROLE_USER, server_default=ROLE_USER)  # user / admin
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)  # 注销：软删 + 匿名化
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())

    @property
    def is_admin(self) -> bool:
        """判断管理员权限。"""
        return self.role == ROLE_ADMIN
