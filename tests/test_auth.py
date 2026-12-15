"""用户系统测试：注册 / 登录 / 当前用户。"""

from uuid import uuid4

from fastapi.testclient import TestClient
from redis import Redis
from redis.exceptions import ConnectionError as RedisConnectionError

from app.core.config import settings
from app.core.ratelimit import limiter
from app.main import app


def test_register_login_me():
    with TestClient(app, base_url="https://testserver") as client:
        uname = "testuser_" + uuid4().hex[:8]

        # 注册
        r = client.post("/api/auth/register", json={"username": uname, "password": "secret123"})
        assert r.status_code == 201
        body = r.json()
        assert body["username"] == uname
        assert "email" not in body
        assert client.get("/api/auth/me").json()["username"] == uname
        assert "rank_points" not in body
        assert "max_loadouts" not in body

        # 重名
        r2 = client.post("/api/auth/register", json={"username": uname, "password": "secret123"})
        assert r2.status_code == 400

        # 密码过短
        r3 = client.post("/api/auth/register", json={"username": "x" + uuid4().hex[:8],"password": "123"})
        assert r3.status_code == 422

        # 登录
        r4 = client.post("/api/auth/login", json={"username": uname, "password": "secret123"})
        assert r4.status_code == 200
        token = r4.json()["access_token"]

        # 错误密码
        r5 = client.post("/api/auth/login", json={"username": uname, "password": "wrongpass"})
        assert r5.status_code == 401

        # 当前用户（带 token）
        r6 = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert r6.status_code == 200
        me = r6.json()
        assert me["username"] == uname
        assert "exp" not in me
        assert "rank_points" not in me
        assert "max_loadouts" not in me

        # 无 cookie / token
        with TestClient(app) as anonymous:
            r7 = anonymous.get("/api/auth/me")
        assert r7.status_code == 401


def test_login_lock_uses_dedicated_redis():
    username = "isolate_" + uuid4().hex[:8]
    key = f"login:fail:{username}"
    with TestClient(app) as client, Redis.from_url(settings.LLM_LIMIT_REDIS_URL) as limits, Redis.from_url(settings.REDIS_URL) as streams:
        response = client.post("/api/auth/login", json={"username": username, "password": "wrongpass"})
        assert response.status_code == 401
        assert limits.get(key) == b"1"
        assert not streams.exists(key)


def test_authentication_fails_closed_when_limit_storage_is_unavailable(monkeypatch):
    def offline(*args, **kwargs):
        raise RedisConnectionError("offline")

    monkeypatch.setattr(limiter._storage, "incr", offline)
    with TestClient(app) as client:
        for endpoint in ("login", "register"):
            response = client.post(f"/api/auth/{endpoint}", json={"username": "isolated", "password": "secret123"})
            assert response.status_code == 503
            assert response.json()["code"] == "LIMITER_UNAVAILABLE"


def test_refresh_rotation_reuse_detection_and_logout_revocation():
    with TestClient(app, base_url="https://testserver") as client:
        uname = "refresher_" + uuid4().hex[:8]
        assert client.post("/api/auth/register", json={"username": uname, "password": "secret123"}).status_code == 201
        r = client.post("/api/auth/login", json={"username": uname, "password": "secret123"})
        assert r.status_code == 200
        refresh1 = r.json()["refresh_token"]
        assert refresh1

        # 旋转：旧令牌作废，签发新对
        r2 = client.post("/api/auth/refresh", json={"refresh_token": refresh1})
        assert r2.status_code == 200
        refresh2 = r2.json()["refresh_token"]
        assert refresh2 and refresh2 != refresh1

        # 已旋转的 refresh1 再次出现 → 401，且按泄露处理撤销该用户全部令牌
        with TestClient(app) as bare:  # 无 cookie 的裸客户端，精确控制出示哪个令牌
            assert bare.post("/api/auth/refresh", json={"refresh_token": refresh1}).status_code == 401
            assert bare.post("/api/auth/refresh", json={"refresh_token": refresh2}).status_code == 401

        # 全撤销后重新登录 → 登出吊销 refresh → 再刷新 401
        r3 = client.post("/api/auth/login", json={"username": uname, "password": "secret123"})
        assert r3.status_code == 200
        assert client.post("/api/auth/logout", json={"refresh_token": r3.json()["refresh_token"]}).status_code == 204
        assert client.post("/api/auth/refresh").status_code == 401


def test_password_change_revokes_all_sessions_and_legacy_email_routes():
    with TestClient(app, base_url="https://testserver") as client, TestClient(app) as other:
        username = "account_" + uuid4().hex[:8]
        credentials = {"username": username, "password": "secret123"}
        too_long = {**credentials, "password": "奇" * 25}
        assert client.post("/api/auth/register", json=too_long).status_code == 422
        assert client.post("/api/auth/register", json=credentials).status_code == 201
        second = other.post("/api/auth/login", json=credentials).json()
        assert client.put("/api/auth/me/password", json={"password": "wrong", "new_password": "newpass123"}).status_code == 403
        assert client.put("/api/auth/me/password", json={"password": "secret123", "new_password": "newpass123"}).status_code == 204
        assert client.get("/api/auth/me").status_code == 401
        assert other.get("/api/auth/me", headers={"Authorization": "Bearer " + second["access_token"]}).status_code == 401
        assert other.post("/api/auth/refresh", json={"refresh_token": second["refresh_token"]}).status_code == 401
        assert client.post("/api/auth/login", json=credentials).status_code == 401
        assert client.post("/api/auth/login", json={**credentials, "password": "newpass123"}).status_code == 200
        for path in ("/forgot-password", "/reset-password", "/verify-email", "/me/email"):
            assert client.post("/api/auth" + path, json={}).status_code == 404
