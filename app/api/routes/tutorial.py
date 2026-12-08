"""独立教程的浏览器入口和临时练习 API。"""

import secrets
import time
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request, Response
from itsdangerous import BadSignature, URLSafeSerializer
from pydantic import BaseModel, ConfigDict, Field
from redis.exceptions import RedisError

from app.core.config import settings
from app.core.errors import AppError
from app.core.security import get_optional_user
from app.core.tasks import dispatch
from app.models.user import User
from app.schemas.creator import AbilityCreate
from app.services.scenario import tutorial

COOKIE = "ynfight_tutorial"
COOKIE_PATH = "/api/tutorial"
signer = URLSafeSerializer(settings.SECRET_KEY, salt="ynfight-tutorial-browser")
router = APIRouter(prefix="/tutorial", tags=["tutorial"])
Member = Annotated[User | None, Depends(get_optional_user)]


class OpenPractice(BaseModel):
    request_id: UUID


class Practice(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    ability: AbilityCreate
    character_name: str = Field(min_length=1, max_length=30)
    character_bio: str = Field(default="", max_length=500)
    equipped: bool
    strategy: str = Field(default="", max_length=1000)


class Submit(BaseModel):
    request_id: UUID


class Inquiry(BaseModel):
    text: str = Field(max_length=200)


def browser_id(request: Request) -> str | None:
    cookie = request.cookies.get(COOKIE)
    if cookie:
        try:
            return signer.loads(cookie)
        except BadSignature:
            pass
    return None


def require_expected_member(request: Request, member: User | None) -> None:
    if member is None and request.headers.get("X-Tutorial-Member") == "true":
        raise AppError("AUTH_SESSION_EXPIRED", "请先恢复登录状态。", 401)


def principal(request: Request, member: User | None) -> str:
    require_expected_member(request, member)
    if member is not None:
        return f"member:{member.id}"
    key = browser_id(request)
    if key is None:
        raise AppError("TUTORIAL_BROWSER_REQUIRED", "请重新打开蓑翁引路，并允许使用练习 Cookie。", 409)
    return f"browser:{key}"


def tab_owner(request: Request, owner: str) -> str:
    try:
        tab = UUID(request.headers.get("X-Tutorial-Tab", ""))
    except ValueError:
        raise AppError("TUTORIAL_TAB_REQUIRED", "请从蓑翁引路重新开启练习。", 422) from None
    return f"{owner}:{tab}"


def unavailable() -> AppError:
    return AppError("TUTORIAL_UNAVAILABLE", "练习暂时无法开启或读取，请稍后重试。", 503)


def private(response: Response, result: dict) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get("")
async def overview(request: Request, response: Response, member: Member):
    require_expected_member(request, member)
    if member is None and browser_id(request) is None:
        response.set_cookie(COOKIE, signer.dumps(secrets.token_urlsafe(32)),
                            max_age=86400 * 30, path=COOKIE_PATH, httponly=True,
                            secure=settings.auth_cookie_secure, samesite="lax")
    return private(response, {**tutorial.SCENE, "opponent": tutorial.OPPONENT["character_name"]})


@router.post("/runs", status_code=201)
async def start(body: OpenPractice, request: Request, response: Response, member: Member):
    try:
        owner = principal(request, member)
        state = await tutorial.open_run(body.request_id, tab_owner(request, owner),
                                        request.client.host if request.client else "", owner if member is None else None)
        return private(response, tutorial.public_run(state))
    except RedisError:
        raise unavailable() from None


@router.get("/runs/{run_id}")
async def detail(run_id: UUID, request: Request, response: Response, member: Member):
    try:
        state = await tutorial.read_run(run_id, tab_owner(request, principal(request, member)))
        return private(response, tutorial.public_run(state))
    except RedisError:
        raise unavailable() from None


@router.put("/runs/{run_id}/practice")
async def save(run_id: UUID, body: Practice, request: Request, response: Response, member: Member):
    def edit(state: dict) -> bool:
        if state["status"] != "draft":
            raise tutorial.conflict("推演已经开始，练习内容已锁定。")
        state["practice"] = body.model_dump()
        return True

    try:
        state, _ = await tutorial.update(run_id, edit, owner=tab_owner(request, principal(request, member)))
        return private(response, tutorial.public_run(state))
    except RedisError:
        raise unavailable() from None


@router.post("/runs/{run_id}/deduction", status_code=202)
async def deduction(run_id: UUID, body: Submit, request: Request, response: Response, member: Member):
    owner = tab_owner(request, principal(request, member))
    attempt_id = str(body.request_id)

    def begin(state: dict) -> bool:
        if state.get("attempt_id") == attempt_id or state["status"] in {"inquiry", "complete"}:
            return False
        if state["status"] == "running" and not tutorial.expired(state):
            return False
        if not state.get("practice", {}).get("equipped"):
            raise tutorial.conflict("请先给练习奇人装配奇术。")
        if state["attempt"] >= 2:
            raise tutorial.conflict("本次练习的推演已结束，请重新开启。")
        state.update(status="running", attempt=state["attempt"] + 1, attempt_id=attempt_id,
                     claimed=False, deadline=time.time() + tutorial.JOB_SECONDS)
        return True

    try:
        state, started = await tutorial.update(run_id, begin, owner=owner)
        if started:
            try:
                await dispatch("tutorial_battle", str(run_id), attempt_id, ephemeral=True)
            except Exception:
                state, _ = await tutorial.update(
                    run_id,
                    lambda row: row["status"] == "running" and row["attempt_id"] == attempt_id and tutorial.fail(row),
                    owner=owner,
                )
        return private(response, tutorial.public_run(state))
    except RedisError:
        raise unavailable() from None


@router.post("/runs/{run_id}/inquiry")
async def inquiry(run_id: UUID, body: Inquiry, request: Request, response: Response, member: Member):
    def finish(state: dict) -> bool:
        if state["status"] == "complete":
            return False
        if state["status"] != "inquiry":
            raise tutorial.conflict("请先完成本场推演。")
        if body.text.strip() != tutorial.GUIDED_GUESS:
            raise AppError("TUTORIAL_GUESS_MISMATCH", "请按蓑翁给出的原句道出猜测。", 422)
        state["status"] = "complete"
        return True

    try:
        state, _ = await tutorial.update(run_id, finish, owner=tab_owner(request, principal(request, member)))
        return private(response, tutorial.public_run(state))
    except RedisError:
        raise unavailable() from None
