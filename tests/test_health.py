from fastapi.testclient import TestClient

from unittest.mock import AsyncMock

from app.api.routes import health
from app.core.errors import AppError
from app.main import app


def test_health_check():
    with TestClient(app) as client:
        resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["db"] == "ok"
    assert body["redis"] == "ok"
    assert "x-request-id" in {k.lower() for k in resp.headers}
    assert resp.headers["x-content-type-options"] == "nosniff"


def test_readiness_reports_gateway_without_blocking_browsing(monkeypatch):
    probe = AsyncMock(side_effect=AppError("LLM_GATEWAY_UNAVAILABLE", "不可用", 503))
    monkeypatch.setattr(health, "call_gateway", probe)
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        missing = client.get("/api/ready")
        assert missing.status_code == 200
        assert missing.json()["decisions"] == "missing_config"
        assert missing.json()["llm_gateway"] == "unavailable"
        probe.side_effect = None
        probe.return_value = {"ok": True, "decisions": True}
        ready = client.get("/api/ready")
        assert ready.status_code == 200
        assert ready.json()["decisions"] == "configured"
        assert ready.json()["llm_gateway"] == "ok"
