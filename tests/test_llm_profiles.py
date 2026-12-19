"""Use real platform sessions, Go authorization and encrypted storage."""

import os

import psycopg

from app.main import app
from tests.ai_runtime import AIClient, wait_for
from tests.test_scenario_domain import _user

PATH = "/api/llm-profiles"
PROFILE = {
    "label": "我的方案",
    "provider": "deepseek",
    "model": "deepseek-flash",
    "api_key": "fixture-only",
}


def test_session_and_profile_isolation(ai_service):
    with AIClient(app) as client, AIClient(app) as other:
        assert client.get(PATH, headers={"X-LLM-User": "1"}).status_code == 401
        _, headers = _user(client, "profile")
        _user(other, "other")
        assert client.get("/api/llm/providers").is_success
        assert (
            client.post(PATH, json={**PROFILE, "base_url": "http://127.0.0.1"}).status_code == 422
        )
        assert (
            client.post(PATH, json=PROFILE, headers={"Origin": "http://remote.example"}).status_code
            == 403
        )
        assert client.request("HEAD", PATH, json=PROFILE).is_success
        assert client.get(PATH).json() == []
        created = client.post(PATH, json=PROFILE, headers={"X-LLM-User": "1"})
        assert created.status_code == 201 and PROFILE["api_key"] not in created.text
        pid = created.json()["id"]
        assert not created.json()["is_active"]
        assert client.put("/api/llm/selection", json={"profile_id": pid}).status_code == 200
        assert client.get(PATH).json()[0]["is_active"]
        assert other.put("/api/llm/selection", json={"profile_id": pid}).status_code == 404
        assert client.put("/api/llm/selection", json={}).status_code == 422
        assert client.put("/api/llm/selection", json={"profile_id": None}).status_code == 200
        assert not client.get(PATH).json()[0]["is_active"]
        assert client.post(f"{PATH}/{pid}/activate").status_code == 200
        assert client.get(PATH).json()[0]["is_active"]
        assert client.put("/api/llm/selection", json={"profile_id": None}).status_code == 200
        assert other.get(PATH).json() == []
        assert other.delete(f"{PATH}/{pid}").status_code == 404
        assert client.post("/api/llm/credits/check-in").json()["points"] == 130
        assert client.post("/api/llm/credits/check-in").json()["points"] == 130
        assert other.get("/api/llm/credits").json()["points"] == 100
        with psycopg.connect(os.environ["DATABASE_URL"].replace("+asyncpg", "")) as db:

            def secret():
                return db.execute(
                    "SELECT secret FROM llm_gateway.profiles WHERE id=%s", (pid,)
                ).fetchone()

            assert PROFILE["api_key"].encode() not in secret()[0]
            assert (
                client.request("DELETE", "/api/auth/me", json={"password": "secret123"}).status_code
                == 204
            )
            assert client.get(PATH, headers=headers).status_code == 401
            wait_for(secret, lambda row: row is None)


def test_revoked_session_is_rejected_by_go(ai_service):
    with AIClient(app) as client:
        _, headers = _user(client, "revoked")
        assert client.get(PATH, headers=headers).is_success
        assert client.post("/api/auth/logout").is_success
        assert client.get(PATH, headers=headers).status_code == 401
