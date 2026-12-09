"""Allow Skill API endpoints to follow newly published versions."""

import sqlalchemy as sa
from alembic import op

revision = "20261207_0011"
down_revision = "20261118_0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = sa.inspect(op.get_bind()).get_columns("endpoints")
    if not any(column["name"] == "follow_latest" for column in columns):
        op.add_column(
            "endpoints",
            sa.Column("follow_latest", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    op.drop_column("endpoints", "follow_latest")
