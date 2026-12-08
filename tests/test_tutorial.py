"""独立教程的权限边界、结算与限额。模型使用替身。"""

from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.api.routes import tutorial as routes
from app.core.config import settings
from app.core.redis import get_tutorial_redis
from app.main import app
from app.services.scenario import tutorial

OVERVIEW = "/api/tutorial"
RUNS = OVERVIEW + "/runs"
PRACTICE = {
    "ability": {"name": "定身一息", "effect": "令一人一息内无法移动"},
    "character_name": "行者", "equipped": True, "strategy": "先观察悍匪",
}


@pytest.fixture(autouse=True)
def isolated_tutorial_redis(monkeypatch):
    monkeypatch.setattr(settings, "TUTORIAL_REDIS_URL", "redis://127.0.0.1:6381/15")


def begin(client, key=None):
    return client.post(RUNS, json={"request_id": str(key or uuid4())})


@pytest.mark.parametrize("outcome", ["achieved", "failed"])
def test_guest_play_is_private_and_never_becomes_member_history(monkeypatch, outcome):
    dispatch = AsyncMock()
    adjudicate = AsyncMock(return_value={})
    monkeypatch.setattr(routes, "dispatch", dispatch)
    monkeypatch.setattr(tutorial, "build_adjudication", adjudicate)
    monkeypatch.setattr(tutorial, "generate_battle_skeleton", AsyncMock(
        return_value=SimpleNamespace(outcome=outcome, model_dump=lambda: {"outcome": outcome}),
    ))

    async def narrate(side, **kwargs):
        assert kwargs["challenge_id"] is None
        return "未解锁全文" if side == "global" else "挑战者行迹"

    monkeypatch.setattr(tutorial, "narrate_battle", narrate)
    with TestClient(app, base_url="https://testserver") as visitor, TestClient(app, base_url="https://testserver") as outsider:
        assert visitor.get(OVERVIEW).json()["name"] == "山道遇匪"
        visitor.headers["X-Tutorial-Tab"] = str(uuid4())
        outsider.headers["X-Tutorial-Tab"] = visitor.headers["X-Tutorial-Tab"]
        outsider.get(OVERVIEW)
        assert visitor.get("/api/levels").status_code == 401
        assert visitor.get("/api/creator/characters").status_code == 401
        assert visitor.post("/api/creator/abilities", json=PRACTICE["ability"]).status_code == 401
        assert visitor.post(f"/api/scenario-rosters/{uuid4()}/challenges", json={"character_id": str(uuid4())}).status_code == 401
        assert visitor.get("/api/admin/users").status_code == 401
        key = uuid4()
        first = begin(visitor, key)
        assert first.status_code == 201
        assert begin(visitor, key).json() == first.json()
        current = RUNS + "/" + first.json()["id"]
        assert outsider.get(current).status_code == 404
        assert visitor.get(current, headers={"X-Tutorial-Tab": str(uuid4())}).status_code == 404
        assert outsider.put(current + "/practice", json=PRACTICE).status_code == 404
        assert visitor.post(current + "/inquiry", json={"text": tutorial.GUIDED_GUESS}).status_code == 409
        assert visitor.put(current + "/practice", json=PRACTICE).status_code == 200
        request = {"request_id": str(uuid4())}
        assert visitor.post(current + "/deduction", json=request).status_code == 202
        assert visitor.post(current + "/deduction", json=request).status_code == 202
        assert dispatch.await_count == 1
        visitor.portal.call(tutorial.run_battle, *dispatch.await_args.args[1:])
        assert adjudicate.await_args.args[1] is None
        settled = visitor.get(current).json()
        assert settled["status"] == "inquiry" and settled["won"] == (outcome == "achieved")
        assert settled["message"]["challenger_text"] == "挑战者行迹"
        assert "omniscient" not in settled["message"]
        assert visitor.post(current + "/inquiry", json={"text": "另一个答案"}).status_code == 422
        complete = visitor.post(current + "/inquiry", json={"text": settled["guided_guess"]})
        assert complete.json()["status"] == "complete"
        assert complete.json()["message"]["omniscient"] == "未解锁全文"
        assert visitor.post("/api/auth/register", json={"username": "新手" + uuid4().hex[:8], "password": "secret123"}).status_code == 201
        assert visitor.get(current).status_code == 404
        assert outsider.get(current, headers={"X-Tutorial-Member": "true"}).status_code == 401
        assert visitor.get("/api/creator/characters").json() == []
        assert visitor.get("/api/creator/abilities").json() == []
        assert visitor.get("/api/auth/me/export").json()["challenges"] == []


def test_quota_rolls_over_and_failed_job_can_retry_only_once(monkeypatch):
    monkeypatch.setattr(routes, "dispatch", AsyncMock(side_effect=RuntimeError))
    day = ["test-" + uuid4().hex]
    monkeypatch.setattr(tutorial, "quota_day", lambda: (day[0], int(datetime.now().timestamp()) + 60))
    with TestClient(app, base_url="https://testserver") as browser:
        browser.headers["X-Tutorial-Tab"] = str(uuid4())
        browser.get(OVERVIEW)
        first = begin(browser)
        assert first.status_code == 201
        assert begin(browser).status_code == 201
        assert begin(browser).status_code == 201
        assert begin(browser).status_code == 429
        day[0] += "-next"
        assert begin(browser).status_code == 201
        current = RUNS + "/" + first.json()["id"]
        assert browser.put(current + "/practice", json=PRACTICE).status_code == 200
        for attempt in (1, 2):
            result = browser.post(current + "/deduction", json={"request_id": str(uuid4())})
            assert result.json()["status"] == "failed" and result.json()["attempt"] == attempt
        assert browser.post(current + "/deduction", json={"request_id": str(uuid4())}).status_code == 409
        async def expire():
            await get_tutorial_redis().expire(tutorial.run_key(first.json()["id"]), 0)

        browser.portal.call(expire)
        assert browser.get(current).status_code == 404
