"""Local auto-backup schedule (default-on + Settings endpoints)."""

import json

from sqlalchemy import select

from app.core.database import SessionLocal
from app.models import Household


async def _household_settings() -> dict:
    async with SessionLocal() as db:
        household = (
            await db.scalars(select(Household).order_by(Household.created_at).limit(1))
        ).first()
        assert household is not None
        return json.loads(household.settings_json) if household.settings_json else {}


# ── local auto-backup schedule ────────────────────────────────────────────


async def test_backup_schedule_defaults_to_daily(auth_client):
    resp = await auth_client.get("/api/v1/backup/schedule")
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"schedule": "daily"}


async def test_backup_schedule_roundtrip(auth_client):
    resp = await auth_client.put(
        "/api/v1/backup/schedule", json={"schedule": "weekly"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"schedule": "weekly"}

    resp = await auth_client.get("/api/v1/backup/schedule")
    assert resp.json() == {"schedule": "weekly"}


async def test_backup_schedule_rejects_unknown_values(auth_client):
    resp = await auth_client.put("/api/v1/backup/schedule", json={"schedule": "hourly"})
    assert resp.status_code == 422
