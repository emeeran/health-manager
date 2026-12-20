import pytest


async def test_liveness(client):
    resp = await client.get("/api/v1/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_readiness(client):
    resp = await client.get("/api/v1/health/ready")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ready"}


@pytest.mark.python_only  # inspects the Python engine
async def test_sqlite_runs_in_wal_mode():
    from sqlalchemy import text

    from app.core.database import engine

    async with engine.connect() as conn:
        mode = (await conn.execute(text("PRAGMA journal_mode"))).scalar()
    assert mode == "wal"


@pytest.mark.python_only  # reads the Python sources
def test_db_session_commits_before_the_response():
    """get_db must be function-scoped everywhere (see its docstring)."""
    import re
    from pathlib import Path

    app_dir = Path(__file__).resolve().parents[1] / "app"
    bad = [
        f"{path.relative_to(app_dir.parent)}:{n}"
        for path in app_dir.rglob("*.py")
        for n, line in enumerate(path.read_text().splitlines(), 1)
        if re.search(r"Depends\(\s*get_db\s*\)", line)
    ]
    assert not bad, f"use Depends(get_db, scope='function'): {bad}"
