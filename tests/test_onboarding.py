from uuid import uuid4

from app.main import app
from tests.ai_runtime import AIClient, wait_for
from tests.test_scenario_domain import _character


def test_welcome_points_are_granted_once_and_skipping_keeps_first_level(ai_service):
    with AIClient(app) as client:
        credentials = {"username": f"skip_{uuid4().hex[:8]}", "password": "onboarding-test"}
        first = "/api/levels/71000000-0000-4000-8000-000000000001"
        progress = "/api/auth/me/onboarding"
        assert client.get(first).status_code == 401
        assert client.post(progress, json={"action": "finish"}).status_code == 401
        for path in ("/api/tutorial", "/api/tutorial/runs"):
            assert client.get(path).status_code == 404
        response = client.post("/api/auth/register", json=credentials)
        assert response.status_code == 201
        assert response.json()["onboarding_status"] == "pending"
        assert client.get("/api/llm/credits").json()["points"] == 100
        for action in ("finish", "finish", "start"):
            result = client.post(progress, json={"action": action})
            assert result.json()["onboarding_status"] == "done"
        assert client.get(first).json()["name"] == "山道遇匪"
        assert client.post("/api/auth/logout").is_success
        assert client.post("/api/auth/login", json=credentials).is_success
        assert client.get("/api/auth/me").json()["onboarding_status"] == "done"
        assert client.get("/api/llm/credits").json()["points"] == 100
        assert client.post("/api/llm/credits/check-in").json()["points"] == 130


def test_first_level_plays_and_records_a_normal_battle_without_winning(ai_service):
    with AIClient(app) as client:
        credentials = {"username": f"guide_{uuid4().hex[:8]}", "password": "onboarding-test"}
        assert client.post("/api/auth/register", json=credentials).status_code == 201
        endpoint = "/api/auth/me/onboarding"
        assert client.post(endpoint, json={"action": "start"}).json()["onboarding_status"] == "started"
        assert client.post("/api/auth/logout").is_success
        assert client.post("/api/auth/login", json=credentials).is_success
        assert client.get("/api/auth/me").json()["onboarding_status"] == "started"
        character = _character(client, {}, "初来客")
        first = client.get("/api/levels").json()[0]
        assert first["number"] == 1 and first["name"] == "山道遇匪"
        path = "/api/levels/" + first["id"]
        previous = ai_service.outcome
        ai_service.outcome = "failed"
        try:
            body = {"character_id": character, "strategy": "察看山道", "request_id": str(uuid4())}
            created = client.post(path + "/challenges", json=body)
            assert created.status_code == 201, created.text
            assert not created.json()["is_trial"]
            state = wait_for(lambda: client.get(path).json(), lambda view: view["my_progress"]["guess_credits"] == 3)
        finally:
            ai_service.outcome = previous
        assert not state["passed"] and state["my_challenges"][0]["status"] == "lost"
        assert client.post(path + "/inquiries", json={"kind": "guess", "text": "普通刀法"}).status_code == 202
        state = wait_for(lambda: client.get(path).json(), lambda view: bool(view["my_progress"]["guess_rounds"]))
        assert state["my_progress"]["guess_credits"] == 2
        assert client.post(endpoint, json={"action": "finish"}).json()["onboarding_status"] == "done"
        assert client.get("/api/creator/characters").json()[0]["id"] == character
        assert client.get(path).json()["my_challenges"][0]["id"] == created.json()["id"]
        assert client.get("/api/llm/credits").json()["points"] < 100
