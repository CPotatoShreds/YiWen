#!/bin/sh
set -e

: "${SECRET_KEY:?Set the same SECRET_KEY for the platform and AI service}"

echo "[entrypoint] Running database migrations…"
alembic upgrade head
echo "[entrypoint] Migrations complete"

echo "[entrypoint] Starting uvicorn on ${HOST:-0.0.0.0}:${PORT:-8102}"
exec uvicorn app.main:app --host "${HOST:-0.0.0.0}" --port "${PORT:-8102}"
