"""平台与 AI 执行服务共享的事务边界。调用方负责提交。"""

from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def understanding_statuses(db: AsyncSession, user_id: int) -> dict[str, tuple[bool, str | None]]:
    result = await db.execute(
        text("""
            SELECT DISTINCT ON (target) target, state IN ('ready','running') AS pending,
                CASE WHEN last_error IN ('budget_exhausted','budget_pending','insufficient_points') THEN last_error END
            FROM llm_gateway.jobs
            WHERE user_id = :user_id AND kind = 'ability'
            ORDER BY target, created_at DESC, id DESC
        """),
        {"user_id": user_id},
    )
    return {target: (pending, reason) for target, pending, reason in result}


async def stage_understanding(db: AsyncSession, ability_id: str) -> None:
    await db.flush()
    await db.execute(
        text("""
            WITH changed AS (
                UPDATE abilities
                SET understanding_revision = understanding_revision + 1, understanding = ''
                WHERE id = :target
                RETURNING id, owner_id, understanding_revision
            )
            INSERT INTO llm_gateway.jobs(id, kind, target, user_id, payload)
            SELECT :job, 'ability', id, owner_id,
                   jsonb_build_object('revision', understanding_revision::text)
            FROM changed
        """),
        {"job": f"ability:{uuid4().hex}", "target": ability_id},
    )


async def stage_account_removal(db: AsyncSession, user_id: int) -> None:
    await db.execute(
        text("""
            INSERT INTO llm_gateway.jobs(id, kind, target, user_id)
            VALUES (:job, 'remove_account', :target, :uid) ON CONFLICT (id) DO NOTHING
        """),
        {"job": f"account:{user_id}", "target": str(user_id), "uid": user_id},
    )
