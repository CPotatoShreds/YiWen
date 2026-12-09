"""内部网关契约、按业务动作汇总的事务结算。"""

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from uuid import uuid4

import httpx
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.logger import get_logger
from app.db.base import async_session_factory
from app.models.llm_settlement import LlmSettlement

logger = get_logger("llm_gateway")

MESSAGES = {
    "credential_missing": "请输入可用的模型密钥并确认模型配置。",
    "profile_not_found": "方案不存在。",
    "invalid_profile": "请选择官方厂商与模型，检查方案名称和密钥。",
    "insufficient_points": "模型点数不足，请签到或配置自己的模型。",
    "budget_exhausted": "平台模型今日额度已用完。",
    "rate_limited": "模型请求较多，请稍后重试。",
    "upstream_rate_limited": "供应商当前限流，请稍后重试。",
}


@dataclass
class Billing:
    action: str
    user: int
    kind: str = "member"
    prefix: str = ""
    accepted: list[dict] = field(default_factory=list)


@dataclass
class Attempt:
    node: str
    step: str
    number: int
    sent: bool = False


current_billing: ContextVar[Billing | None] = ContextVar("llm_billing", default=None)
current_attempt: ContextVar[Attempt | None] = ContextVar("llm_attempt", default=None)


@contextmanager
def billing_scope(action: str, user: int | None, *, tutorial: bool = False) -> Iterator[Billing]:
    billing = Billing(action, user or 0, "tutorial" if tutorial else "member")
    reset = current_billing.set(billing)
    try:
        yield billing
    finally:
        current_billing.reset(reset)


def headers(user: int | None = None) -> dict[str, str]:
    result = {"Authorization": f"Bearer {get_settings().LLM_GATEWAY_TOKEN}"}
    if user is not None:
        result["X-LLM-User"] = str(user)
    return result


def apply_call_headers(request: httpx.Request) -> None:
    billing, attempt = current_billing.get(), current_attempt.get()
    if billing is None or attempt is None:
        raise RuntimeError("LLM 调用缺少业务动作与节点")
    request.headers.update(headers(billing.user))
    request.headers.update({
        "X-LLM-Action": billing.action,
        "X-LLM-Kind": billing.kind,
        "X-LLM-Node": attempt.node,
        "X-LLM-Step": attempt.step,
        "X-LLM-Attempt": str(attempt.number),
    })
    attempt.sent = True


async def on_chat_request(request: httpx.Request) -> None:
    apply_call_headers(request)


def attempt_step(node: str, step: str | None = None) -> str:
    billing = current_billing.get()
    key = step or node
    return f"{billing.prefix}:{key}" if billing is not None and billing.prefix else key


def accept(attempt: Attempt) -> None:
    billing = current_billing.get()
    if billing is not None and attempt.sent:
        billing.accepted.append({"node": attempt.node, "step": attempt.step, "number": attempt.number})


def stage_settlement(
    db: AsyncSession, billing: Billing, *, finish: bool = False, step: str | None = None,
) -> None:
    selected = [entry for entry in billing.accepted if step is None or entry["step"] == step]
    if not selected and not finish:
        return
    db.add(LlmSettlement(action_id=billing.action, payload={
        "action": billing.action, "user": billing.user, "accepted": selected, "finish": finish,
    }))
    billing.accepted[:] = [entry for entry in billing.accepted if entry not in selected]


def stage_account_removal(db: AsyncSession, user: int) -> None:
    db.add(LlmSettlement(action_id=f"account:{user}", payload={"delete_user": user}))


def gateway_url(path: str) -> str:
    return get_settings().LLM_GATEWAY_URL.rstrip("/") + path


async def call_gateway(method: str, path: str, *, user: int | None = None, body: dict | None = None):
    try:
        async with httpx.AsyncClient(timeout=40 if path.endswith("/test") else 4, trust_env=False) as client:
            response = await client.request(method, gateway_url(path), headers=headers(user), json=body)
    except httpx.HTTPError as exc:
        raise AppError("LLM_GATEWAY_UNAVAILABLE", "模型服务暂时不可用。", 503) from exc
    if response.status_code >= 400:
        try:
            code = response.json()["error"]["code"]
        except (ValueError, KeyError, TypeError):
            code = "gateway_unavailable"
        raise AppError(code.upper(), MESSAGES.get(code, "模型服务暂时无法完成此操作。"), response.status_code)
    return response.json() if response.content else None


async def flush_settlements() -> None:
    older = aliased(LlmSettlement)
    async with async_session_factory() as db:
        rows = (await db.scalars(
            select(LlmSettlement)
            .where(~exists().where(older.action_id == LlmSettlement.action_id, older.id < LlmSettlement.id))
            .order_by(LlmSettlement.id)
            .limit(32)
        )).all()
    if not rows:
        return

    async def deliver(row: LlmSettlement) -> None:
        try:
            if "delete_user" in row.payload:
                await call_gateway("DELETE", "/internal/account", user=row.payload["delete_user"])
            else:
                await call_gateway("POST", "/internal/settle", body=row.payload)
        except AppError as exc:
            logger.info("llm_settlement_pending action=%s code=%s", row.action_id, exc.code)
            return
        async with async_session_factory() as db:
            stored = await db.get(LlmSettlement, row.id)
            if stored:
                await db.delete(stored)
                await db.commit()

    for index in range(0, len(rows), 8):
        await asyncio.gather(*(deliver(row) for row in rows[index:index + 8]))


async def settlement_loop() -> None:
    while True:
        try:
            await flush_settlements()
        except Exception:
            logger.exception("llm_settlement_dispatch_failed")
        await asyncio.sleep(2)


def action_id(kind: str, target: str) -> str:
    return f"{kind}:{target}:{uuid4().hex}"
