"""Scope sessions and remove the old development-only tutorial level."""

from uuid import UUID

import sqlalchemy as sa
from alembic import op

revision = "10df8c9932de"
down_revision = "93bd772a41ef"
branch_labels = None
depends_on = None

OLD_TUTORIAL = UUID("71000000-0000-4000-8000-000000000001")


def upgrade():
    op.add_column("refresh_tokens", sa.Column("session_id", sa.Uuid(), nullable=True))
    op.create_index("ix_refresh_tokens_session_id", "refresh_tokens", ["session_id"])

    db = op.get_bind()
    meta = sa.MetaData()
    levels, rosters, runs = (
        sa.Table(name, meta, autoload_with=db)
        for name in ("scenarios", "scenario_rosters", "scenario_challenge_runs")
    )
    old_roster_ids = sa.select(rosters.c.id).where(rosters.c.scenario_id == OLD_TUTORIAL)
    db.execute(runs.delete().where(runs.c.roster_id.in_(old_roster_ids)))
    db.execute(rosters.delete().where(rosters.c.scenario_id == OLD_TUTORIAL))
    db.execute(levels.delete().where(levels.c.id == OLD_TUTORIAL))


def downgrade():
    raise RuntimeError("旧教程数据已清理，请使用迁移前备份回退。")
