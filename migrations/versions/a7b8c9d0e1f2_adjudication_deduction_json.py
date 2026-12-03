"""新增关键矛盾裁决与推演骨架列。

`adjudication_json`：prepare 站产出的 3–8 个关键矛盾、Jev/Liquid 答案与终审文本。
`deduction_json`：推演站产出的 outcome / key_nodes / timeline / observable。

两列均为可空 JSON，不回填；旧测试局不做兼容。
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a7b8c9d0e1f2"
down_revision: str | Sequence[str] | None = "c1d2e3f4a5b6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "scenario_challenge_runs"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column("adjudication_json", sa.JSON(), nullable=True))
    op.add_column(_TABLE, sa.Column("deduction_json", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column(_TABLE, "deduction_json")
    op.drop_column(_TABLE, "adjudication_json")
