"""Test fixtures.

Env vars are set BEFORE app imports so Settings() picks them up. A temp-file
SQLite DB is shared session-wide; each test drops/recreates all tables.
Auth rides the httpx cookie jar.
"""

import base64
import os
import secrets
import tempfile

import pytest

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("SECRET_KEY", secrets.token_urlsafe(32))
# ENCRYPTION_KEY must be a valid Fernet key (44-char urlsafe base64).
os.environ.setdefault("ENCRYPTION_KEY", base64.urlsafe_b64encode(os.urandom(32)).decode())
os.environ.setdefault("ALLOW_REGISTRATION", "true")
# Ops middleware: keep the suite under the rate limits (each test's requests
# share one client IP, so the real 100/10 caps would trip across tests).
# Rate-limit behaviour itself is tested in test_ops_jobs.py against a mini
# app whose limiters are retuned in place.
os.environ.setdefault("RATE_LIMIT_GENERAL", "1000000")
os.environ.setdefault("RATE_LIMIT_AUTH", "1000000")
# Sync listener only where a test opens it (tests/test_sync_cross.py).
os.environ.setdefault("SYNC_LISTEN", "false")
# Device searches must not broadcast on the real network during tests.
os.environ.setdefault("SYNC_DISCOVERY_TARGETS", "127.0.0.1:9")
os.environ.setdefault("SYNC_EXPORT_DIR", tempfile.mkdtemp(prefix="hm-sync-exports-"))

_dbfile = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
os.environ.setdefault("DATABASE_URL", f"sqlite+aiosqlite:///{_dbfile.name}")

# Run from a throwaway working directory. The app resolves data/backups,
# data/attachments, data/staging, data/.restore-request and the scheduler
# lock relative to the CWD, and several jobs under test delete files there —
# from backend/ that would be the developer's real data. This also keeps the
# developer's backend/.env out of the test settings.
# Resolve before the chdir below so a relative HM_PARITY_SERVER still works.
if os.environ.get("HM_PARITY_SERVER"):
    os.environ["HM_PARITY_SERVER"] = os.path.abspath(os.environ["HM_PARITY_SERVER"])

_workdir = tempfile.mkdtemp(prefix="hm-tests-")
os.chdir(_workdir)
os.environ["STORAGE_PATH"] = os.path.join(_workdir, "data", "attachments")

import httpx  # noqa: E402
import pytest_asyncio  # noqa: E402
from sqlalchemy.ext.asyncio import async_sessionmaker  # noqa: E402

from app.core.database import Base, engine  # noqa: E402


@pytest_asyncio.fixture(autouse=True)
async def db_tables():
    from app import models  # noqa: F401
    from app.core import sync_schema

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
        await conn.run_sync(sync_schema.install)
    yield
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)


def pytest_collection_modifyitems(config, items):
    """python_only tests reach into Python internals; skip them in parity runs."""
    if not os.environ.get("HM_PARITY_SERVER"):
        return
    skip = pytest.mark.skip(reason="inspects Python internals (parity run)")
    for item in items:
        if "python_only" in item.keywords:
            item.add_marker(skip)


@pytest.fixture(scope="session")
def parity_server():
    """Base URL of the Rust server under test, or None for the Python app.

    HM_PARITY_SERVER=/path/to/hm-server runs the HTTP tests against the
    Rust port (server/) instead: it is started on the same DATABASE_URL,
    keys and STORAGE_PATH as this process, so direct-DB assertions and
    fixtures still line up. See server/README.md.
    """
    binary = os.environ.get("HM_PARITY_SERVER")
    if not binary:
        yield None
        return
    import socket
    import subprocess
    import time

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    proc = subprocess.Popen(
        [binary],
        env={**os.environ, "HM_PORT": str(port), "RUST_LOG": "warn", "RUN_SCHEDULER": "false"},
        cwd=_workdir,
    )
    url = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 30
    while True:
        if proc.poll() is not None:
            raise RuntimeError(f"parity server exited with {proc.returncode}")
        try:
            if httpx.get(f"{url}/api/v1/health/ready").status_code == 200:
                break
        except httpx.TransportError:
            pass
        if time.monotonic() > deadline:
            proc.kill()
            raise RuntimeError("parity server did not become ready")
        time.sleep(0.1)
    yield url
    proc.terminate()
    proc.wait(timeout=10)


@pytest_asyncio.fixture
async def client(db_tables, parity_server):
    if parity_server:
        async with httpx.AsyncClient(base_url=parity_server) as c:
            yield c
        return

    from app.core.database import SessionLocal
    from app.main import app

    async def _override_get_db():
        async with SessionLocal() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    app.dependency_overrides.clear()
    from app.core.database import get_db

    app.dependency_overrides[get_db] = _override_get_db
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def auth_client(client):
    """Client with a registered + logged-in user (cookie jar holds auth)."""
    register = await client.post(
        "/api/v1/auth/register",
        json={"username": "testuser", "password": "TestPass1!"},
    )
    assert register.status_code == 200, register.text
    return client


@pytest.fixture
def session_factory():
    return async_sessionmaker(engine, expire_on_commit=False)
