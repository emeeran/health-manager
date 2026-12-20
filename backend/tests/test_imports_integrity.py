"""Database integrity card.

The ``mount_import_routers`` fixture registers the router idempotently so
the suite also passes standalone.
"""

import uuid
from datetime import UTC, datetime

import pytest

# ── fixtures ──────────────────────────────────────────────────────────


@pytest.fixture
def mount_import_routers(db_tables):
    from app.main import app

    from app.routers import database

    existing = {getattr(r, "path", "") for r in app.routes}
    for module_router in (database.router,):
        prefix = f"/api/v1{module_router.prefix}"
        if not any(path.startswith(prefix) for path in existing):
            app.include_router(module_router, prefix="/api/v1")


async def _create_member(client, name: str = "Importer") -> str:
    resp = await client.post("/api/v1/members", json={"name": name})
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


# ── database integrity card ───────────────────────────────────────────


@pytest.mark.asyncio
async def test_integrity_clean_db(auth_client, mount_import_routers):
    resp = await auth_client.get("/api/v1/database/integrity")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["ok"] is True
    assert body["integrity_check"] == ["ok"]
    assert body["orphan_count"] == 0
    assert body["attachment_check"]["checked"] == 0
    assert body["attachment_check"]["missing"] == 0


@pytest.mark.asyncio
async def test_integrity_detects_hand_inserted_orphan(
    auth_client, mount_import_routers, session_factory
):
    from app.models import VitalMeasurement

    async with session_factory() as session:
        session.add(
            VitalMeasurement(
                member_id=uuid.uuid4(),  # no such member — an orphan row
                vital_type="weight",
                value_num=80.0,
                measured_at=datetime.now(UTC),
            )
        )
        await session.commit()

    resp = await auth_client.get("/api/v1/database/integrity")
    assert resp.status_code == 200
    body = resp.json()
    # Orphans are data hygiene, not corruption: ok stays True.
    assert body["ok"] is True
    assert body["orphan_count"] >= 1
    vital_orphans = [o for o in body["orphans"] if o["table"] == "vital_measurements"]
    assert vital_orphans and vital_orphans[0]["count"] >= 1


@pytest.mark.asyncio
async def test_integrity_requires_auth(mount_import_routers):
    import httpx

    from app.main import app

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as anon:
        resp = await anon.get("/api/v1/database/integrity")
    assert resp.status_code == 401
