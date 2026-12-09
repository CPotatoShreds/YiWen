"""正式账号会话与注销。调用方持有账号行锁并提交事务。"""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from fastapi import Response
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import create_access_token, hash_password
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.schemas.user import Token
from app.services.llm.gateway import stage_account_removal

REFRESH_COOKIE_PATH = "/api/auth"


def now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def issue_session(db: AsyncSession, user_id: int, session_id: UUID | None = None) -> Token:
    session_id = session_id or uuid4()
    token = secrets.token_urlsafe(48)
    db.add(RefreshToken(
        user_id=user_id, session_id=session_id, token_hash=hash_token(token),
        expires_at=now() + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
    ))
    return Token(access_token=create_access_token(user_id, session_id), refresh_token=token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def lock_user(db: AsyncSession, user_id: int) -> User | None:
    return await db.get(User, user_id, with_for_update=True, populate_existing=True)


async def load_refresh(db: AsyncSession, token: str | None) -> tuple[User | None, RefreshToken | None]:
    if not token:
        return None, None
    row = await db.scalar(select(RefreshToken).where(RefreshToken.token_hash == hash_token(token)))
    if row is None or row.session_id is None:
        return None, None
    user = await lock_user(db, row.user_id)
    if user is None:
        return None, None
    await db.refresh(row)
    return user, row


async def revoke_sessions(db: AsyncSession, user_id: int, session_id: UUID | None = None) -> None:
    statement = update(RefreshToken).where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
    if session_id is not None:
        statement = statement.where(RefreshToken.session_id == session_id)
    await db.execute(statement.values(revoked_at=now()))


async def anonymize(db: AsyncSession, user: User) -> None:
    user.username = f"已注销_{user.id}_{secrets.token_hex(8)}"
    user.email = None
    user.password_hash = await hash_password(secrets.token_urlsafe(32))
    user.active_profile_id = None
    user.deleted_at = now()
    stage_account_removal(db, user.id)
    await revoke_sessions(db, user.id)


def set_cookies(response: Response, pair: Token | None = None) -> None:
    common = dict(httponly=True, secure=settings.auth_cookie_secure, samesite="lax")
    if pair is None:
        response.delete_cookie(settings.AUTH_COOKIE_NAME, **common)
        response.delete_cookie(settings.AUTH_REFRESH_COOKIE_NAME, path=REFRESH_COOKIE_PATH, **common)
        return
    response.set_cookie(settings.AUTH_COOKIE_NAME, pair.access_token,
                        max_age=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60, **common)
    response.set_cookie(settings.AUTH_REFRESH_COOKIE_NAME, pair.refresh_token or "",
                        max_age=settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400, path=REFRESH_COOKIE_PATH, **common)
