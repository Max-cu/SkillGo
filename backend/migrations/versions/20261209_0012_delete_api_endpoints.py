"""Retire API endpoints while retaining their invocation history."""

import sqlalchemy as sa
from alembic import op

revision = "20261209_0012"
down_revision = "20261207_0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    columns = {column["name"] for column in inspector.get_columns("endpoints")}
    indexes = {index["name"] for index in inspector.get_indexes("endpoints")}
    if "deleted_at" not in columns:
        op.add_column("endpoints", sa.Column("deleted_at", sa.DateTime(timezone=True)))
    if "uq_endpoints_live_slug" not in indexes:
        live = sa.text("deleted_at IS NULL")
        op.create_index("uq_endpoints_live_slug", "endpoints", ["slug"], unique=True,
                        postgresql_where=live, sqlite_where=live)
    if "ix_endpoints_slug" in indexes:
        op.drop_index("ix_endpoints_slug", table_name="endpoints")


def downgrade() -> None:
    # Creating the former index first prevents losing history when a slug has been reused.
    op.create_index("ix_endpoints_slug", "endpoints", ["slug"], unique=True)
    op.drop_index("uq_endpoints_live_slug", table_name="endpoints")
    op.drop_column("endpoints", "deleted_at")
