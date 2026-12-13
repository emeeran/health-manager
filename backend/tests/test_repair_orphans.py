"""Admin orphan repair: removes only rows whose parent is missing."""

import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import func, select, text

from app.core import storage
from app.models import (
    Allergy,
    Appointment,
    Attachment,
    HealthRecord,
    Provider,
    ProviderAssignment,
    Reminder,
    VitalMeasurement,
)

URL = "/api/v1/database/repair-orphans"


def _vital(member_id, record_id=None):
    return VitalMeasurement(
        member_id=member_id,
        record_id=record_id,
        vital_type="weight",
        value_num=70.0,
        measured_at=datetime.now(UTC),
    )


def _record(member_id, **kw):
    return HealthRecord(member_id=member_id, record_type="lab_test", record_date=date.today(), **kw)


def _attachment(record_id, content_hash, path):
    return Attachment(
        record_id=record_id,
        file_path=path,
        content_hash=content_hash,
        file_size=3,
        mime="application/pdf",
        original_name="x.pdf",
    )


async def _count(session, model):
    return await session.scalar(select(func.count()).select_from(model))


async def _seed(auth_client, session_factory, tmp_path):
    live = (await auth_client.post("/api/v1/members", json={"name": "Live"})).json()["id"]
    live_id = uuid.UUID(live)
    ghost = uuid.uuid4()
    gone_provider = uuid.uuid4()
    gone_condition = uuid.uuid4()
    for name in ("orphan.bin", "shared.bin", "live.bin"):
        (tmp_path / name).write_bytes(b"abc")

    async with session_factory() as s:
        household_id = await s.scalar(
            text("SELECT household_id FROM family_members LIMIT 1")
        )
        live_provider = Provider(name="Dr Live", household_id=uuid.UUID(str(household_id)))
        live_rec = _record(live_id, provider_id=gone_provider, condition_id=gone_condition)
        ghost_rec = _record(ghost)
        s.add_all([live_provider, live_rec, ghost_rec])
        await s.flush()
        s.add_all(
            [
                _vital(live_id),
                _vital(ghost),
                Allergy(member_id=ghost, substance="pollen"),
                Allergy(member_id=live_id, substance="dust"),
                Reminder(member_id=None, title="household", remind_at=datetime.now(UTC)),
                Reminder(member_id=ghost, title="orphan", remind_at=datetime.now(UTC)),
                Appointment(
                    member_id=live_id,
                    scheduled_at=datetime.now(UTC),
                    title="Checkup",
                    provider_id=gone_provider,
                ),
                ProviderAssignment(member_id=ghost, provider_id=live_provider.id),
                ProviderAssignment(member_id=live_id, provider_id=gone_provider),
                # file only used by the orphan record
                _attachment(ghost_rec.id, "h-orphan", "orphan.bin"),
                # file shared between orphan record and a live record
                _attachment(ghost_rec.id, "h-shared", "shared.bin"),
                _attachment(live_rec.id, "h-shared", "shared.bin"),
                _attachment(live_rec.id, "h-live", "live.bin"),
                # attachment whose record is simply missing
                _attachment(uuid.uuid4(), "h-orphan", "orphan.bin"),
            ]
        )
        await s.commit()
    return live_id, live_rec.id


@pytest.mark.python_only
async def test_repair_removes_only_orphans(auth_client, session_factory, tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "storage_root", lambda: tmp_path)
    live_id, live_rec_id = await _seed(auth_client, session_factory, tmp_path)

    before = (await auth_client.get("/api/v1/database/integrity")).json()
    assert before["orphan_count"] > 0

    resp = await auth_client.post(URL)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["deleted"]["vital_measurements"] == 1
    assert body["deleted"]["allergies"] == 1
    assert body["deleted"]["health_records"] == 1
    assert body["deleted"]["provider_assignments"] == 2
    assert body["deleted"]["attachments"] == 3  # 2 on orphan record + 1 record-less
    assert body["nulled"]["health_records.provider_id"] == 1
    assert body["nulled"]["health_records.condition_id"] == 1
    assert body["nulled"]["appointments.provider_id"] == 1
    assert body["files_removed"] >= 1

    # Orphan-only file gone; shared + live files kept.
    assert not (tmp_path / "orphan.bin").exists()
    assert (tmp_path / "shared.bin").exists()
    assert (tmp_path / "live.bin").exists()

    async with session_factory() as s:
        assert await _count(s, VitalMeasurement) == 1
        assert await _count(s, Allergy) == 1
        assert await _count(s, Reminder) == 1  # member-less reminder is not an orphan
        assert await _count(s, Appointment) == 1
        assert await _count(s, Attachment) == 2
        assert await _count(s, ProviderAssignment) == 0
        rec = await s.get(HealthRecord, live_rec_id)
        assert rec is not None and rec.provider_id is None and rec.condition_id is None
        assert (await s.execute(select(Appointment.provider_id))).scalar_one() is None
        assert await s.scalar(select(func.count()).select_from(text("family_members"))) == 1

    after = (await auth_client.get("/api/v1/database/integrity")).json()
    assert after["orphan_count"] == 0


async def test_repair_is_idempotent(auth_client, session_factory, tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "storage_root", lambda: tmp_path)
    await _seed(auth_client, session_factory, tmp_path)
    assert (await auth_client.post(URL)).json()["total"] > 0

    again = (await auth_client.post(URL)).json()
    assert again["total"] == 0
    assert again["files_removed"] == 0
    assert all(v == 0 for v in again["deleted"].values())
    assert all(v == 0 for v in again["nulled"].values())


async def test_repair_requires_instance_admin(auth_client, session_factory):
    async with session_factory() as s:
        await s.execute(text("UPDATE users SET role = 'user'"))
        await s.commit()
    assert (await auth_client.post(URL)).status_code == 403
    # The read-only scan stays open to any authenticated user.
    assert (await auth_client.get("/api/v1/database/integrity")).status_code == 200


async def test_repair_requires_auth(client):
    assert (await client.post(URL)).status_code == 401
