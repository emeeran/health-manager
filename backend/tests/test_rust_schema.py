"""The Rust backend's schema files must match the alembic head (docs/SYNC.md)."""

from app.core import rust_schema


def test_head_sql_matches_alembic():
    assert (rust_schema.SERVER_SCHEMA / "head.sql").read_text() == rust_schema.head_sql()


def test_sync_migration_matches_alembic():
    path = rust_schema.SERVER_SCHEMA / "migrations" / "a0c1d2e3f4a5.sql"
    assert path.read_text() == rust_schema.migration_sql()
