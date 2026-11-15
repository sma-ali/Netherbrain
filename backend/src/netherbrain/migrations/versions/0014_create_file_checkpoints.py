"""Les fichiers écrits par l'agent, avant et après : de quoi annuler ses modifications.

Revision ID: 0014
Revises: 0013
Create Date: 2026-11-15
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "file_checkpoints",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "conversation_id",
            sa.Uuid(),
            sa.ForeignKey("conversations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("message_id", sa.Uuid(), nullable=False),
        sa.Column("path", sa.Text(), nullable=False),
        sa.Column("before", sa.Text(), nullable=True),
        sa.Column("after", sa.Text(), nullable=False),
        sa.Column("reverted", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index("ix_file_checkpoints_conversation_id", "file_checkpoints", ["conversation_id"])
    op.create_index("ix_file_checkpoints_message_id", "file_checkpoints", ["message_id"])


def downgrade() -> None:
    op.drop_table("file_checkpoints")
