"""同事务交接、版本隔离与真实 Go 消费者。"""

import json
import os

import psycopg
from sqlalchemy import text

from app.db.base import async_session_factory
from app.main import app
from app.services.ai_jobs import stage_account_removal
from tests.ai_runtime import AIClient, wait_for
from tests.test_scenario_domain import _user


async def test_rolled_back_account_job_is_not_visible():
    async with async_session_factory() as db:
        await stage_account_removal(db, 123456789)
        await db.rollback()
        assert not await db.scalar(
            text("SELECT 1 FROM llm_gateway.jobs WHERE id='account:123456789'")
        )


def test_ability_edit_fences_stale_results(ai_service):
    with (
        AIClient(app) as client,
        psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db,
    ):
        _, headers = _user(client, "slots")
        client.headers.update(headers)
        assert client.post("/api/llm/credits/check-in").is_success
        base = "/api/creator/abilities"
        data = {"name": "观察", "effect": "留下痕迹"}
        aid = client.post(base, json=data).json()["id"]
        assert client.put(f"{base}/{aid}", json={**data, "effect": "新的痕迹"}).is_success

        def jobs():
            return db.execute(
                "SELECT state FROM llm_gateway.jobs WHERE target=%s ORDER BY created_at", (aid,)
            ).fetchall()

        assert wait_for(jobs, lambda rows: rows == [("done",), ("done",)])
        rev, effect, slot = db.execute(
            "SELECT understanding_revision, effect, understanding FROM abilities WHERE id=%s",
            (aid,),
        ).fetchone()
        assert rev == 2 and effect == "新的痕迹"
        assert json.loads(slot)["verdict"]["summary"] == "测试槽位"
