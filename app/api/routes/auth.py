"""正式账号认证、会话及个人数据。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status
from fastapi.responses import JSONResponse
from redis.exceptions import RedisError
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.errors import AppError
from app.core.ratelimit import limiter
from app.core.redis import get_limiter_redis
from app.core.security import get_current_user, hash_password, verify_password
from app.db.base import get_db
from app.models.ability import Ability
from app.models.character import Character, CharacterAbility
from app.models.refresh_token import RefreshToken
from app.models.scenario_domain import ScenarioChallengeRun, ScenarioRosterProgress
from app.models.user import User
from app.schemas.user import (
    ChangePasswordRequest,
    DeleteAccountRequest,
    OnboardingUpdate,
    RefreshRequest,
    Token,
    UserLogin,
    UserOut,
    UserRegister,
)
from app.services import accounts
from app.services.scenario.views import challenger_visibility, public_guess_rounds, visible_turn

router = APIRouter(prefix="/auth", tags=["auth"])
DB = Annotated[AsyncSession, Depends(get_db)]
Member = Annotated[User, Depends(get_current_user)]
_LOGIN_FAIL_LIMIT = 5
_LOGIN_LOCK_SECONDS = 900
_WELCOME_POINTS = 100


def session_expired() -> AppError:
    return AppError("AUTH_SESSION_EXPIRED", "登录状态已过期，请重新登录", 401)


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
@limiter.limit(settings.RATELIMIT_REGISTER)
async def register(request: Request, response: Response, body: UserRegister, db: DB) -> User:
    user = User(username=body.username, password_hash=await hash_password(body.password), onboarding_status="pending")
    db.add(user)
    try:
        await db.flush()
        await db.execute(text("INSERT INTO llm_gateway.wallets (user_id, points) VALUES (:id, :points)"),
                         {"id": user.id, "points": _WELCOME_POINTS})
        pair = accounts.issue_session(db, user.id)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise AppError("AUTH_USERNAME_TAKEN", "用户名已被占用")
    await db.refresh(user)
    accounts.set_cookies(response, pair)
    response.headers["Cache-Control"] = "no-store"
    return user


@router.post("/login", response_model=Token)
@limiter.limit(settings.RATELIMIT_LOGIN)
async def login(request: Request, body: UserLogin, response: Response, db: DB) -> Token:
    key = f"login:fail:{body.username}"
    cache = get_limiter_redis()
    if int(await cache.get(key) or 0) >= _LOGIN_FAIL_LIMIT:
        raise AppError("AUTH_LOCKED", "失败次数过多，请稍后再试", 429)
    user = await db.scalar(select(User).where(User.username == body.username).with_for_update())
    if user is None or user.deleted_at is not None or not await verify_password(body.password, user.password_hash):
        await cache.eval(
            "local n = redis.call('INCR', KEYS[1]); if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
            1, key, _LOGIN_LOCK_SECONDS,
        )
        raise AppError("AUTH_INVALID_CREDENTIALS", "用户名或密码错误", 401)
    pair = accounts.issue_session(db, user.id)
    await db.commit()
    try:
        await cache.delete(key)
    except (RedisError, OSError, TimeoutError):
        pass
    accounts.set_cookies(response, pair)
    response.headers["Cache-Control"] = "no-store"
    return pair


@router.post("/refresh", response_model=Token)
async def refresh(request: Request, response: Response, db: DB, body: RefreshRequest | None = None) -> Token:
    token = body.refresh_token if body else request.cookies.get(settings.AUTH_REFRESH_COOKIE_NAME)
    user, row = await accounts.load_refresh(db, token)
    if user is None or user.deleted_at is not None or row is None or row.expires_at <= accounts.now():
        raise session_expired()
    if row.revoked_at is not None:
        # 两个浏览器标签页恰好同时发送上一枚 Cookie 时，前端等待获胜请求写回 Cookie。
        if body is None and (accounts.now() - row.revoked_at).total_seconds() < 5:
            successor = await db.scalar(select(RefreshToken.id).where(
                RefreshToken.session_id == row.session_id, RefreshToken.revoked_at.is_(None),
                RefreshToken.expires_at > accounts.now(),
            ))
            if successor is not None:
                raise AppError("AUTH_REFRESH_IN_PROGRESS", "正在恢复登录状态，请重试", 409)
        await accounts.revoke_sessions(db, user.id)
        await db.commit()
        raise session_expired()
    row.revoked_at = accounts.now()
    pair = accounts.issue_session(db, user.id, row.session_id)
    await db.commit()
    accounts.set_cookies(response, pair)
    response.headers["Cache-Control"] = "no-store"
    return pair


@router.post("/logout", status_code=204)
async def logout(request: Request, response: Response, db: DB, body: RefreshRequest | None = None) -> None:
    token = body.refresh_token if body else request.cookies.get(settings.AUTH_REFRESH_COOKIE_NAME)
    user, row = await accounts.load_refresh(db, token)
    if user is not None and row is not None:
        await accounts.revoke_sessions(db, user.id, row.session_id)
        await db.commit()
    accounts.set_cookies(response)


@router.get("/me", response_model=UserOut)
async def me(current: Member, response: Response) -> User:
    response.headers["Cache-Control"] = "no-store"
    return current


@router.post("/me/onboarding", response_model=UserOut)
async def update_onboarding(body: OnboardingUpdate, current: Member, response: Response, db: DB) -> User:
    change = update(User).where(User.id == current.id, User.deleted_at.is_(None))
    if body.action == "start":
        change = change.where(User.onboarding_status == "pending").values(onboarding_status="started")
    else:
        change = change.values(onboarding_status="done")
    await db.execute(change)
    await db.refresh(current)
    await db.commit()
    response.headers["Cache-Control"] = "no-store"
    return current


@router.get("/me/export")
async def export_me(
    current: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> JSONResponse:
    """个人数据导出（P3）：可携带数据以 JSON 附件形式下载。"""
    abilities = (await db.scalars(select(Ability).where(Ability.owner_id == current.id).order_by(Ability.created_at))).all()
    characters = (await db.scalars(select(Character).where(Character.owner_id == current.id).order_by(Character.created_at))).all()
    char_links = (await db.scalars(select(CharacterAbility).where(CharacterAbility.character_id.in_([c.id for c in characters] or [None])))).all()
    challenges = (await db.scalars(select(ScenarioChallengeRun).where(ScenarioChallengeRun.challenger_id == current.id).order_by(ScenarioChallengeRun.created_at))).all()
    progresses = (await db.scalars(select(ScenarioRosterProgress).where(ScenarioRosterProgress.challenger_id == current.id))).all()

    def _iso(value):
        return value.isoformat() if value is not None else None

    challenge_views = []
    for challenge in challenges:
        side, unlocked = await challenger_visibility(db, challenge)
        challenge_views.append((challenge, [
            visible for turn in challenge.messages or [] if (visible := visible_turn(turn, side=side, unlocked=unlocked))
        ]))
    payload = {
        "exported_at": accounts.now().isoformat(),
        "profile": {"id": current.id, "username": current.username, "role": current.role, "created_at": _iso(current.created_at)},
        "abilities": [{"id": str(a.id), "name": a.name, "effect": a.effect, "detail": a.detail,
                       "understanding": a.understanding, "created_at": _iso(a.created_at)} for a in abilities],
        "characters": [{"id": str(c.id), "name": c.name, "bio": c.bio,
                        "ability_ids": [str(link.ability_id) for link in char_links if link.character_id == c.id],
                        "created_at": _iso(c.created_at)} for c in characters],
        "challenges": [{"id": str(ch.id), "roster_id": str(ch.roster_id), "status": ch.status,
                        "is_trial": ch.is_trial,
                        "won": ch.won, "created_at": _iso(ch.created_at),
                        "messages": messages, "guesses": public_guess_rounds(ch.guesses)} for ch, messages in challenge_views],
        "roster_progress": [{"roster_id": str(p.roster_id), "attempts": p.attempts,
                             "guess_credits": p.guess_credits, "guess_history": p.guess_history} for p in progresses],
    }
    return JSONResponse(
        content=payload,
        headers={"Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="ynfight_export.json"'},
    )


@router.put("/me/password", status_code=204)
async def change_password(body: ChangePasswordRequest, current: Member, response: Response, db: DB) -> None:
    user = await accounts.lock_user(db, current.id)
    if user is None or user.deleted_at is not None or not await verify_password(body.password, user.password_hash):
        raise AppError("AUTH_INVALID_CREDENTIALS", "原密码错误", 403)
    user.password_hash = await hash_password(body.new_password)
    await accounts.revoke_sessions(db, user.id)
    await db.commit()
    accounts.set_cookies(response)


@router.delete("/me", status_code=204)
async def delete_me(body: DeleteAccountRequest, current: Member, response: Response, db: DB) -> None:
    user = await accounts.lock_user(db, current.id)
    if user is None or user.deleted_at is not None or not await verify_password(body.password, user.password_hash):
        raise AppError("AUTH_INVALID_CREDENTIALS", "密码错误，账号未注销", 403)
    await accounts.anonymize(db, user)
    await db.commit()
    accounts.set_cookies(response)
