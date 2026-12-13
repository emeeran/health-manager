"""Device sync: change timestamps, delete tombstones, sync state.

Adds ``sync_updated_at`` to every synced table plus triggers that keep it
current and record deletions in ``sync_tombstones`` (docs/SYNC.md). The
statements live in ``app/core/sync_schema.py`` so the Rust backend's copy
(server/schema/migrations) can be checked against them. Existence-guarded:
fresh databases already got the sync tables from the baseline create_all.

Revision ID: a0c1d2e3f4a5
Revises: fe5f6a7b8c9d
Create Date: 2026-12-13

"""

import sqlalchemy as sa
from alembic import op

revision = "a0c1d2e3f4a5"
down_revision = "fe5f6a7b8c9d"
branch_labels = None
depends_on = None


def upgrade() -> None:
    from app.core.sync_schema import upgrade_statements

    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    columns = {t: {c["name"] for c in inspector.get_columns(t)} for t in tables}
    for statement in upgrade_statements(tables, columns):
        op.execute(statement)


def downgrade() -> None:
    from app.core.sync_schema import SYNCED_TABLES, trigger_names

    for table in SYNCED_TABLES:
        for name in trigger_names(table):
            op.execute(f"DROP TRIGGER IF EXISTS {name}")
        op.drop_column(table, "sync_updated_at")
    for table in ("sync_peers", "sync_tombstones", "sync_meta"):
        op.execute(f"DROP TABLE IF EXISTS {table}")
