"""Independent levels, inquiry replay and account tutorial."""
from uuid import UUID

import sqlalchemy as sa
from alembic import op

revision = "93bd772a41ef"
down_revision = "a7b8c9d0e1f2"
branch_labels = None
depends_on = None

FIRST = UUID("71000000-0000-4000-8000-000000000001")


def upgrade():
    op.add_column("scenarios", sa.Column("level_number", sa.Integer()))
    op.create_index("ix_scenarios_level_number", "scenarios", ["level_number"])
    op.create_index("uq_level_order", "scenarios", ["level_number"], unique=True,
                    postgresql_where=sa.text("level_number > 0"))
    op.add_column("scenarios", sa.Column("ability_revision", sa.Integer(), nullable=False, server_default="0"))
    op.alter_column("scenarios", "created_by", nullable=True)
    op.alter_column("scenario_rosters", "owner_id", nullable=True)
    op.add_column("users", sa.Column("tutorial", sa.JSON()))
    op.add_column("scenario_challenge_runs", sa.Column("text_unlocked", sa.Boolean(), nullable=False, server_default="false"))
    op.add_column("scenario_roster_progress", sa.Column("synced_revision", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("scenario_roster_progress", sa.Column("operations", sa.JSON(), nullable=False, server_default="[]"))
    op.add_column("scenario_roster_progress", sa.Column("inquiry_job", sa.JSON()))

    db = op.get_bind()
    meta = sa.MetaData()
    scenarios, rosters, arts = (sa.Table(n, meta, autoload_with=db) for n in
                                ("scenarios", "scenario_rosters", "scenario_roster_abilities"))
    if db.scalar(sa.select(scenarios.c.id).where(scenarios.c.id == FIRST)):
        return
    db.execute(scenarios.insert().values(
        id=FIRST, level_number=1, name="山道遇匪", slug=f"level-{FIRST.hex}", normalized_name=f"level:{FIRST.hex[:24]}",
        subtitle="", introduction="", status="draft",
        background="山道上，一名悍匪拦住了你的去路，双方已经注意到彼此。",
        rules=["此次对决只有双方参与，无旁人介入。"], victory_condition="击败悍匪。",
        judgement_rules=["悍匪认输或失去继续对抗的能力视为达成。", "仅绕行离开、僵持或双方同时失败均不算达成。"],
    ))
    db.execute(rosters.insert().values(id=FIRST, scenario_id=FIRST, name="悍匪", character_name="悍匪",
                                       character_bio="一名拦路的普通悍匪。", guidance="", state="draft"))
    db.execute(arts.insert().values(roster_id=FIRST, position=1, name="悍匪刀法",
                                    effect="一门普通本领，无超常效果。", detail=""))


def downgrade():
    raise RuntimeError("回退会丢失关卡与玩家进度，请使用迁移前备份恢复。")
