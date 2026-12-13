"""Generate the Rust backend's schema files from the alembic head.

``server/schema/head.sql`` (fresh databases) and
``server/schema/migrations/<rev>.sql`` (upgrades the Rust backend applies
itself) must match what alembic produces; ``tests/test_rust_schema.py``
fails when they drift. Regenerate with::

    cd backend && uv run python -m app.core.rust_schema
"""

import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

SERVER_SCHEMA = Path(__file__).resolve().parents[3] / "server" / "schema"

# Tables/columns of the database at fe5f6a7b8c9d (the previous head), from
# which a0c1d2e3f4a5 upgrades.
PREVIOUS_HEAD = "fe5f6a7b8c9d"


def _upgraded_db(path: Path, revision: str = "head") -> None:
    code = (
        "import sys; from alembic import command; from alembic.config import Config; "
        "import app.models; "
        "cfg = Config('alembic.ini'); cfg.set_main_option('sqlalchemy.url', 'sqlite:///' + sys.argv[1]); "
        "command.upgrade(cfg, sys.argv[2])"
    )
    backend = Path(__file__).resolve().parents[2]
    subprocess.run([sys.executable, "-c", code, str(path), revision], cwd=backend, check=True)


def head_sql() -> str:
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "head.db"
        _upgraded_db(db)
        conn = sqlite3.connect(db)
        rows = conn.execute(
            "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL "
            "AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
        conn.close()
    order = {"table": 0, "index": 1, "trigger": 2}
    rows.sort(key=lambda r: (order[r[0]], r[1]))
    return "".join(f"{sql};\n" for _, _, sql in rows)


def migration_sql() -> str:
    """a0c1d2e3f4a5 as applied to a database at the previous head."""
    from app.core.sync_schema import upgrade_statements

    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "prev.db"
        # The baseline create_all uses today's models, so build the previous
        # head and strip what the sync migration would add.
        _upgraded_db(db, PREVIOUS_HEAD)
        conn = sqlite3.connect(db)
        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
            if not r[0].startswith("sync_")
        }
        columns = {
            t: {r[1] for r in conn.execute(f"PRAGMA table_info({t})")} - {"sync_updated_at"}
            for t in tables
        }
        conn.close()
    return "".join(f"{s};\n" for s in upgrade_statements(tables, columns))


def main() -> None:
    (SERVER_SCHEMA / "head.sql").write_text(head_sql())
    (SERVER_SCHEMA / "migrations" / "a0c1d2e3f4a5.sql").write_text(migration_sql())
    print("wrote", SERVER_SCHEMA)


if __name__ == "__main__":
    main()
