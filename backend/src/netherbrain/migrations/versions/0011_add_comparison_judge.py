"""Le juge des comparaisons : son verdict, et la note de chaque réponse.

Revision ID: 0011
Revises: 0010
Create Date: 2026-11-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("comparisons") as batch:
        batch.add_column(sa.Column("task", sa.String(32), nullable=True))
        batch.add_column(sa.Column("judgement", JSON, nullable=True))
    with op.batch_alter_table("comparison_results") as batch:
        batch.add_column(sa.Column("judge_score", sa.Float(), nullable=True))
        batch.add_column(sa.Column("judge_notes", JSON, nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("comparison_results") as batch:
        batch.drop_column("judge_notes")
        batch.drop_column("judge_score")
    with op.batch_alter_table("comparisons") as batch:
        batch.drop_column("judgement")
        batch.drop_column("task")
