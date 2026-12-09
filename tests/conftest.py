"""测试环境：隔离 PostgreSQL 测试库和后台 LLM 结算。"""
import os
from unittest.mock import AsyncMock

import psycopg
import pytest
os.environ["DATABASE_URL"] = "postgresql+asyncpg://ynfight:ynfight@localhost:5432/ynfight_test"
os.environ["DB_POOL_ENABLED"] = "false"
# 限流阈值在测试中放开：TestClient 同源 IP 共享计数，避免与业务断言无关的 429；
# 限流行为本身由对运行实例的手动验收覆盖（见 docs/plans/2026-09-12-hardening-p0.md）。
os.environ["RATELIMIT_LOGIN"] = "10000/minute"
os.environ["RATELIMIT_REGISTER"] = "10000/minute"
os.environ["RATELIMIT_CHALLENGE"] = "10000/minute"
try:
    admin_conn = psycopg.connect("postgresql://ynfight:ynfight@localhost:5432/postgres", autocommit=True)
    admin_conn.execute("DROP DATABASE IF EXISTS ynfight_test WITH (FORCE)")
    admin_conn.execute("CREATE DATABASE ynfight_test")
    admin_conn.close()
except psycopg.Error as exc:
    raise RuntimeError("测试需要本地 Docker PostgreSQL") from exc


@pytest.fixture(autouse=True)
def _isolate_scenario_recovery_loop(monkeypatch):
    """测试显式驱动恢复扫描，避免 HTTP 测试中的暂停对局被周期任务送到真实模型。"""
    monkeypatch.setattr("app.main._scenario_recovery_loop", AsyncMock())
    monkeypatch.setattr("app.main.settlement_loop", AsyncMock())
