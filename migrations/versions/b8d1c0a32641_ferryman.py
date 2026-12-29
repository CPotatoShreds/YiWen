"""Ferryman checkpoints, volume access and fresh database content."""

import json
from pathlib import Path

import sqlalchemy as sa
from alembic import op

revision = "b8d1c0a32641"
down_revision = "9f1c2d3e4a5b"


def upgrade():
    op.execute("ALTER TABLE users ADD COLUMN guide jsonb NOT NULL DEFAULT '{}'::jsonb")
    op.execute("""
        CREATE FUNCTION volumes_unlocked(player bigint) RETURNS boolean
        LANGUAGE sql STABLE AS $$
            SELECT count(*) = 3
            FROM scenarios s JOIN scenario_roster_progress p ON p.roster_id = s.id
            WHERE s.level_number BETWEEN 1 AND 3 AND p.challenger_id = player
              AND p.first_victory_challenges IS NOT NULL
        $$
    """)
    db = op.get_bind()
    if not db.scalar(sa.text("SELECT EXISTS (SELECT FROM scenarios)")):
        seed_opening(db)


def seed_opening(db):
    # A non-login author keeps official imprints distinct from ownerless level opponents.
    db.execute(sa.text("""
        INSERT INTO users (id, username, password_hash, role)
        VALUES (-1, '蓑翁', '', 'system')
    """))
    for scene in json.loads(Path(__file__).with_name("opening.json").read_text(encoding="utf8")):
        owner = -1 if scene["level_number"] is None else None
        db.execute(sa.text("""
            INSERT INTO scenarios (id, level_number, name, slug, normalized_name, subtitle,
                introduction, background, rules, victory_condition, judgement_rules,
                created_by, status, published_at)
            VALUES (:id, :level_number, :name, :slug, :normalized_name, :subtitle,
                :introduction, :background, :rules, :victory_condition, :judgement_rules,
                :owner, 'published', now())
        """), {**scene, "owner": owner, "rules": json.dumps(scene["rules"]),
               "judgement_rules": json.dumps(scene["judgement_rules"])})
        for roster in scene["rosters"]:
            db.execute(sa.text("""
                INSERT INTO scenario_rosters (id, scenario_id, owner_id, name, character_name,
                    character_bio, guidance, state, published_at)
                VALUES (:id, :scene, :owner, :name, :character_name,
                    :character_bio, :guidance, 'published', now())
            """), {**roster, "scene": scene["id"], "owner": owner})
            for position, (name, effect, detail) in enumerate(roster["abilities"], 1):
                db.execute(sa.text("""
                    INSERT INTO scenario_roster_abilities (roster_id, position, name, effect, detail)
                    VALUES (:id, :position, :name, :effect, :detail)
                """), dict(id=roster["id"], position=position, name=name, effect=effect, detail=detail))


def downgrade():
    op.execute("DROP FUNCTION volumes_unlocked(bigint)")
    op.drop_column("users", "guide")
