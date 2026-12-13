"""SQL for sync change tracking (migration ``a0c1d2e3f4a5``, docs/SYNC.md).

Shared by the alembic migration and the schema test that checks the Rust
backend's copy (``server/schema/migrations/a0c1d2e3f4a5.sql``) matches.
"""

SYNCED_TABLES = (
    "family_members",
    "providers",
    "provider_assignments",
    "health_records",
    "attachments",
    "lab_results",
    "vital_measurements",
    "medications",
    "allergies",
    "condition_episodes",
    "appointments",
    "reminders",
)

# UTC, millisecond precision; sorts lexicographically.
NOW = "strftime('%Y-%m-%d %H:%M:%f', 'now')"

SYNC_TABLES_DDL = {
    "sync_meta": (
        "CREATE TABLE sync_meta (\n"
        "\tkey VARCHAR(64) NOT NULL, \n"
        "\tvalue TEXT, \n"
        "\tPRIMARY KEY (key)\n"
        ")"
    ),
    "sync_tombstones": (
        "CREATE TABLE sync_tombstones (\n"
        "\ttable_name VARCHAR(64) NOT NULL, \n"
        "\trow_id VARCHAR(64) NOT NULL, \n"
        "\tdeleted_at VARCHAR(32) NOT NULL, \n"
        "\tPRIMARY KEY (table_name, row_id)\n"
        ")"
    ),
    "sync_peers": (
        "CREATE TABLE sync_peers (\n"
        "\tid CHAR(32) NOT NULL, \n"
        "\tdevice_id VARCHAR(64), \n"
        "\tname VARCHAR(100) NOT NULL, \n"
        "\tsync_key TEXT NOT NULL, \n"
        "\turls TEXT, \n"
        "\thousehold_id CHAR(32) NOT NULL, \n"
        "\trecv_mark VARCHAR(32), \n"
        "\tsent_ack VARCHAR(32), \n"
        "\tlast_sync_at DATETIME, \n"
        "\tlast_error TEXT, \n"
        "\tcreated_at DATETIME DEFAULT (CURRENT_TIMESTAMP) NOT NULL, \n"
        "\tPRIMARY KEY (id)\n"
        ")"
    ),
}

SYNC_INDEXES = (
    ("sync_tombstones", "CREATE INDEX ix_sync_tombstones_deleted_at ON sync_tombstones (deleted_at)"),
    ("sync_peers", "CREATE INDEX ix_sync_peers_device_id ON sync_peers (device_id)"),
)


def trigger_names(table: str) -> tuple[str, str, str]:
    return (f"sync_ins_{table}", f"sync_upd_{table}", f"sync_del_{table}")


def triggers(table: str) -> list[str]:
    ins, upd, dele = trigger_names(table)
    return [
        f"CREATE TRIGGER {ins} AFTER INSERT ON {table} "
        f"WHEN NEW.sync_updated_at IS NULL BEGIN "
        f"UPDATE {table} SET sync_updated_at = {NOW} WHERE rowid = NEW.rowid; END",
        f"CREATE TRIGGER {upd} AFTER UPDATE ON {table} "
        f"WHEN NEW.sync_updated_at IS OLD.sync_updated_at BEGIN "
        f"UPDATE {table} SET sync_updated_at = {NOW} WHERE rowid = NEW.rowid; END",
        f"CREATE TRIGGER {dele} AFTER DELETE ON {table} BEGIN "
        f"INSERT OR REPLACE INTO sync_tombstones (table_name, row_id, deleted_at) "
        f"VALUES ('{table}', OLD.id, {NOW}); END",
    ]


def upgrade_statements(tables: set[str], columns: dict[str, set[str]]) -> list[str]:
    """Statements still needed for a database with these tables/columns."""
    out: list[str] = []
    for name, ddl in SYNC_TABLES_DDL.items():
        if name not in tables:
            out.append(ddl)
            out.extend(sql for t, sql in SYNC_INDEXES if t == name)
    for table in SYNCED_TABLES:
        if "sync_updated_at" not in columns.get(table, set()):
            out.append(f"ALTER TABLE {table} ADD COLUMN sync_updated_at VARCHAR(32)")
            out.append(f"UPDATE {table} SET sync_updated_at = {NOW}")
        for ddl in triggers(table):
            name = ddl.split()[2]
            out.append(f"DROP TRIGGER IF EXISTS {name}")
            out.append(ddl)
    out.append("CREATE INDEX IF NOT EXISTS ix_sync_tombstones_deleted_at ON sync_tombstones (deleted_at)")
    return out


def install(sync_conn) -> None:  # noqa: ANN001  (a SQLAlchemy Connection)
    """Bring a ``create_all`` SQLite database up to the sync schema.

    ``sync_updated_at`` and the triggers are SQL-only, so ``create_all``
    (tests) leaves them out; alembic installs them via the same statements."""
    from sqlalchemy import inspect, text

    insp = inspect(sync_conn)
    tables = set(insp.get_table_names())
    columns = {t: {c["name"] for c in insp.get_columns(t)} for t in SYNCED_TABLES if t in tables}
    for sql in upgrade_statements(tables, columns):
        sync_conn.execute(text(sql))
