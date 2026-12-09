"""模型设置的登录入口。上游地址和密钥存储均由网关管理。"""

from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel

from app.core.errors import AppError
from app.core.security import get_current_user
from app.models.user import User
from app.schemas.llm_profile import LlmProfileCreate, LlmProfileOut, LlmProfileUpdate
from app.services.llm.gateway import call_gateway

router = APIRouter(tags=["llm-profiles"])
Member = Annotated[User, Depends(get_current_user)]
PROFILES = "/internal/profiles"


class Preference(BaseModel):
    preference: Literal["personal", "platform"]


def require_secure_key_transport(request: Request) -> None:
    if request.url.scheme == "https":
        return
    loopback = {"localhost", "127.0.0.1", "::1"}
    origin = request.headers.get("origin")
    try:
        local_origin = origin is None or urlsplit(origin).hostname in loopback
    except ValueError:
        local_origin = False
    if (
        local_origin and request.url.hostname in loopback and request.client is not None and request.client.host in loopback
    ):
        return
    raise AppError("LLM_KEY_HTTPS_REQUIRED", "请通过 HTTPS 提交模型密钥。", 403)


@router.get("/llm/providers")
async def providers(current: Member):
    return await call_gateway("GET", "/internal/providers", user=current.id)


@router.get("/llm/credits")
async def credits(current: Member):
    return await call_gateway("GET", "/internal/wallet", user=current.id)


@router.post("/llm/credits/check-in")
async def check_in(current: Member):
    return await call_gateway("POST", "/internal/check-in", user=current.id)


@router.put("/llm/preference")
async def set_preference(body: Preference, current: Member):
    return await call_gateway("PUT", "/internal/preference", user=current.id, body=body.model_dump())


@router.get("/llm/usage")
async def usage(current: Member):
    return await call_gateway("GET", "/internal/usage", user=current.id)


@router.get("/llm-profiles", response_model=list[LlmProfileOut])
async def list_profiles(current: Member):
    return await call_gateway("GET", PROFILES, user=current.id)


@router.post("/llm-profiles", response_model=LlmProfileOut, status_code=201)
async def create_profile(body: LlmProfileCreate, current: Member, request: Request):
    require_secure_key_transport(request)
    return await call_gateway("POST", PROFILES, user=current.id, body=body.model_dump())


@router.put("/llm-profiles/{profile_id}", response_model=LlmProfileOut)
async def update_profile(profile_id: int, body: LlmProfileUpdate, current: Member, request: Request):
    if body.api_key:
        require_secure_key_transport(request)
    return await call_gateway("PUT", f"{PROFILES}/{profile_id}", user=current.id,
                              body=body.model_dump(exclude_unset=True, exclude_none=True))


@router.post("/llm-profiles/{profile_id}/activate", response_model=LlmProfileOut)
async def activate_profile(profile_id: int, current: Member):
    return await call_gateway("POST", f"{PROFILES}/{profile_id}/activate", user=current.id)


@router.post("/llm-profiles/{profile_id}/test")
async def test_profile(profile_id: int, current: Member):
    return await call_gateway("POST", f"{PROFILES}/{profile_id}/test", user=current.id)


@router.delete("/llm-profiles/{profile_id}", status_code=204)
async def delete_profile(profile_id: int, current: Member):
    await call_gateway("DELETE", f"{PROFILES}/{profile_id}", user=current.id)
    return Response(status_code=204)
