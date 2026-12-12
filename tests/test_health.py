from unittest.mock import AsyncMock

import httpx
from fastapi.testclient import TestClient
from redis.exceptions import ConnectionError as RedisConnectionError

from app.api.routes import health
from app.main import app


def test_health_check():
    with TestClient(app) as client:
        resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["db"] == "ok"
    assert body["redis"] == "ok"
    assert body["stream_redis"] == "ok"
    assert body["limiter_redis"] == "ok"
    assert "x-request-id" in {k.lower() for k in resp.headers}
    assert resp.headers["x-content-type-options"] == "nosniff"


def test_limiter_outage_keeps_platform_health_readable(monkeypatch):
    cache = AsyncMock()
    cache.ping.side_effect = RedisConnectionError("offline")
    monkeypatch.setattr(health, "get_limiter_redis", lambda: cache)
    with TestClient(app) as client:
        response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "degraded"
    assert response.json()["stream_redis"] == "ok"
    assert response.json()["limiter_redis"] == "fail"


def test_readiness_reports_gateway_without_blocking_browsing(monkeypatch):
    probe = AsyncMock(side_effect=httpx.ConnectError("offline"))
    monkeypatch.setattr(health.httpx.AsyncClient, "get", probe)
    with TestClient(app) as client:
        assert client.get("/api/health").status_code == 200
        missing = client.get("/api/ready")
        assert missing.status_code == 200
        assert missing.json()["decisions"] == "missing_config"
        assert missing.json()["llm_gateway"] == "unavailable"
        probe.side_effect = None
        probe.return_value = httpx.Response(
            200,
            request=httpx.Request("GET", "http://ai/health"),
            json={"ok": True, "decisions": True, "platform": True},
        )
        ready = client.get("/api/ready")
        assert ready.status_code == 200
        assert ready.json()["platform"] == "available"
        assert ready.json()["decisions"] == "configured"
        assert ready.json()["llm_gateway"] == "ok"
