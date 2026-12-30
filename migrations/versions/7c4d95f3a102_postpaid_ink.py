"""Settle user ink after delivery and allow a negative wallet balance."""

from alembic import op

revision = "7c4d95f3a102"
down_revision = "b8d1c0a32641"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""ALTER TABLE llm_gateway.wallets
        DROP CONSTRAINT wallets_check, DROP CONSTRAINT wallets_points_check, DROP COLUMN held""")
    op.execute("ALTER TABLE llm_gateway.actions DROP COLUMN held, DROP COLUMN held_point_units")
    op.execute("""CREATE INDEX actions_unfinished_paid_user_idx ON llm_gateway.actions (user_id)
        WHERE NOT finished AND budget_started""")


def downgrade():
    op.execute("DROP INDEX llm_gateway.actions_unfinished_paid_user_idx")
    op.execute("""ALTER TABLE llm_gateway.actions
        ADD COLUMN held bigint NOT NULL DEFAULT 0, ADD COLUMN held_point_units bigint NOT NULL DEFAULT 0""")
    op.execute("""ALTER TABLE llm_gateway.wallets ADD COLUMN held bigint NOT NULL DEFAULT 0,
        ADD CONSTRAINT wallets_check CHECK (held >= 0 AND held <= points),
        ADD CONSTRAINT wallets_points_check CHECK (points >= 0)""")
