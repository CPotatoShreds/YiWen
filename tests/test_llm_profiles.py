"""模型设置的公开 API 与内部网关边界。"""

from unittest.mock import AsyncMock
from uuid import uuid4

from fastapi.testclient import TestClient

from app.api.routes import llm_profiles
from app.main import app


def login(client: TestClient) -> int:
    response = client.post("/api/auth/register", json={
        "username": "llm" + uuid4().hex[:10], "password": "password-for-test",
    })
    assert response.status_code == 201
    return response.json()["id"]


def test_settings_require_login(monkeypatch):
    gateway = AsyncMock()
    monkeypatch.setattr(llm_profiles, "call_gateway", gateway)
    with TestClient(app) as client:
        assert client.get("/api/llm-profiles").status_code == 401
        assert client.post("/api/llm/credits/check-in").status_code == 401
    gateway.assert_not_called()


def test_profile_provider_is_selected_by_id_not_url(monkeypatch):
    profile = {
        "id": 1, "label": "个人模型", "provider": "deepseek", "model": "deepseek-flash",
        "base_url": "https://api.deepseek.com", "has_api_key": True, "is_active": True,
        "created_at": "2026-12-09T00:00:00Z", "api_key": "bad-gateway-field",
    }
    gateway = AsyncMock(return_value=profile)
    monkeypatch.setattr(llm_profiles, "call_gateway", gateway)
    body = {"label": "个人模型", "provider": "deepseek", "model": "deepseek-flash", "api_key": "test-secret"}
    with TestClient(app, base_url="https://testserver") as client:
        user = login(client)
        assert client.post("/api/llm-profiles", json={**body, "base_url": "https://example.com"}).status_code == 422
        invalid = client.put("/api/llm-profiles/1", json={"model": None, "api_key": "fixture-sensitive-value"})
        assert invalid.status_code == 422 and "fixture-sensitive-value" not in invalid.text
        assert client.post("/api/llm-profiles", json={**body, "api_key": ""}).status_code == 422
        response = client.post("/api/llm-profiles", json=body)
        assert response.status_code == 201
        assert "api_key" not in response.json()
        gateway.assert_awaited_once_with("POST", "/internal/profiles", user=user, body=body)
        updated = client.put("/api/llm-profiles/1", json={"label": "只改名称"})
        assert updated.status_code == 200
        gateway.assert_awaited_with("PUT", "/internal/profiles/1", user=user, body={"label": "只改名称"})


def test_remote_plain_http_rejects_api_key(monkeypatch):
    gateway = AsyncMock()
    monkeypatch.setattr(llm_profiles, "call_gateway", gateway)
    with TestClient(app) as client:
        login(client)
        response = client.post("/api/llm-profiles", json={
            "label": "个人模型", "provider": "deepseek", "model": "deepseek-flash", "api_key": "test-secret",
        })
        assert response.status_code == 403
        assert response.json()["code"] == "LLM_KEY_HTTPS_REQUIRED"
        gateway.assert_not_called()


def test_points_follow_the_authenticated_account(monkeypatch):
    gateway = AsyncMock(return_value={"points": 100, "available": 100, "checked_in": True, "preference": "platform"})
    monkeypatch.setattr(llm_profiles, "call_gateway", gateway)
    with TestClient(app) as client:
        user = login(client)
        assert client.post("/api/llm/credits/check-in", json={"user": 1234}).json()["points"] == 100
        gateway.assert_awaited_once_with("POST", "/internal/check-in", user=user)
        assert client.put("/api/llm/preference", json={"preference": "platform"}).status_code == 200
        gateway.assert_awaited_with("PUT", "/internal/preference", user=user, body={"preference": "platform"})
