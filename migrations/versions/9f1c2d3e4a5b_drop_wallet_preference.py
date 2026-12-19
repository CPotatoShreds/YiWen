"""Drop the unused wallet credential preference column."""

from alembic import op

revision = "9f1c2d3e4a5b"
down_revision = "0f2e48a6c1bd"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE llm_gateway.wallets DROP CONSTRAINT IF EXISTS wallets_preference_check")
    op.execute("ALTER TABLE llm_gateway.wallets DROP COLUMN IF EXISTS preference")


def downgrade():
    op.execute("ALTER TABLE llm_gateway.wallets ADD COLUMN preference text NOT NULL DEFAULT 'personal'")
    op.execute(
        "ALTER TABLE llm_gateway.wallets ADD CONSTRAINT wallets_preference_check "
        "CHECK (preference IN ('personal', 'platform'))"
    )
