"""测试环境：隔离 PostgreSQL 测试库，使用正式迁移创建表。"""

import os
import secrets
import subprocess
from pathlib import Path

import psycopg
import pytest
from alembic import command
from alembic.config import Config

from tests.ai_runtime import AIClient, environment, process, simulator

port = int(os.environ.get("YNFIGHT_TEST_PORT", "5432"))
stream_port = int(os.environ.get("YNFIGHT_TEST_REDIS_PORT", "6380"))
limit_port = int(os.environ.get("YNFIGHT_TEST_LIMIT_REDIS_PORT", "6382"))
os.environ["DATABASE_URL"] = f"postgresql+asyncpg://ynfight:ynfight@127.0.0.1:{port}/ynfight_test"
os.environ["REDIS_URL"] = f"redis://127.0.0.1:{stream_port}/15"
os.environ["LLM_LIMIT_REDIS_URL"] = f"redis://127.0.0.1:{limit_port}/15"
os.environ["SECRET_KEY"] = secrets.token_hex(32)
os.environ["DEBUG"] = "true"
os.environ["DB_POOL_ENABLED"] = "false"
# 限流阈值在测试中放开：TestClient 同源 IP 共享计数，避免与业务断言无关的 429；
# 限流行为本身由对运行实例的手动验收覆盖（见 docs/plans/2026-09-12-hardening-p0.md）。
os.environ["RATELIMIT_LOGIN"] = "10000/minute"
os.environ["RATELIMIT_REGISTER"] = "10000/minute"
try:
    admin_conn = psycopg.connect(
        f"postgresql://ynfight:ynfight@127.0.0.1:{port}/postgres", autocommit=True
    )
    admin_conn.execute("DROP DATABASE IF EXISTS ynfight_test WITH (FORCE)")
    admin_conn.execute("CREATE DATABASE ynfight_test")
    admin_conn.close()
except psycopg.Error as exc:
    raise RuntimeError("测试需要本地 Docker PostgreSQL") from exc

command.upgrade(Config("alembic.ini"), "head")


@pytest.fixture(scope="session")
def ai_service(tmp_path_factory):
    executable = tmp_path_factory.mktemp("ai") / "server.exe"
    subprocess.run(["go", "build", "-o", str(executable), "."], cwd="gateway", check=True)
    with simulator() as provider:
        env = environment(
            provider,
            os.environ["DATABASE_URL"],
            os.environ["REDIS_URL"],
            os.environ["SECRET_KEY"],
        )
        env["LLM_LIMIT_REDIS_URL"] = os.environ["LLM_LIMIT_REDIS_URL"]
        if os.environ.get("YNFIGHT_TEST_AI_ROLE") == "llm_gateway":
            with psycopg.connect(env["LLM_GATEWAY_DATABASE_URL"], autocommit=True) as conn:
                conn.execute(Path("tests/ai-grants.sql").read_text(encoding="utf-8"))
            env["LLM_GATEWAY_DATABASE_URL"] += "?options=-c%20role%3Dllm_gateway"
        AIClient.address = "http://" + env["AI_PUBLIC_LISTEN"]
        with process([str(executable)], env, "http://" + env["LLM_GATEWAY_LISTEN"] + "/health"):
            yield provider
        AIClient.address = ""
