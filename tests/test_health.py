from fastapi.testclient import TestClient

from app.core.config import settings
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


def test_readiness_requires_decision_configuration(monkeypatch):
    with TestClient(app) as client:
        monkeypatch.setattr(settings, "DECISION_API_KEY", "  ")
        assert client.get("/api/health").status_code == 200
        missing = client.get("/api/ready")
        assert missing.status_code == 503
        assert missing.json()["decisions"] == "missing_config"
        monkeypatch.setattr(settings, "DECISION_API_KEY", "test-placeholder")
        ready = client.get("/api/ready")
        assert ready.status_code == 200
        assert ready.json()["decisions"] == "configured"
