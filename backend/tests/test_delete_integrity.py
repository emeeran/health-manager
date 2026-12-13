"""Hard deletes clean up dependants explicitly (SQLite foreign_keys is OFF)."""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.core import storage
from app.models import (
    Allergy,
    Appointment,
    Attachment,
    ConditionEpisode,
    HealthRecord,
    LabResult,
    Medication,
    ProviderAssignment,
    Reminder,
    VitalMeasurement,
)

PDF_A = b"%PDF-1.4 member-only report"
PDF_SHARED = b"%PDF-1.4 report shared by two members"


async def _member(client, name: str) -> str:
    return (await client.post("/api/v1/members", json={"name": name})).json()["id"]


async def _record(client, member_id: str) -> str:
    resp = await client.post(
        f"/api/v1/members/{member_id}/records",
        json={"record_type": "lab_test", "record_date": "2026-02-20"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def _upload(client, member_id: str, record_id: str, name: str, data: bytes) -> None:
    resp = await client.post(
        f"/api/v1/members/{member_id}/records/{record_id}/attachments",
        files=[("files", (name, data, "application/pdf"))],
    )
    assert resp.status_code == 201, resp.text


async def _provider(client) -> str:
    return (await client.post("/api/v1/providers", json={"name": "Dr Rao"})).json()["id"]


async def _count(session_factory, model, **where) -> int:
    async with session_factory() as s:
        stmt = select(func.count()).select_from(model)
        for col, val in where.items():
            stmt = stmt.where(getattr(model, col) == val)
        return await s.scalar(stmt)


@pytest.mark.python_only
async def test_member_delete_removes_all_owned_rows_and_files(
    auth_client, session_factory, tmp_path, monkeypatch
):
    monkeypatch.setattr(storage, "storage_root", lambda: tmp_path)
    asha = await _member(auth_client, "Asha")
    ravi = await _member(auth_client, "Ravi")
    asha_rec = await _record(auth_client, asha)
    ravi_rec = await _record(auth_client, ravi)
    await _upload(auth_client, asha, asha_rec, "mine.pdf", PDF_A)
    await _upload(auth_client, asha, asha_rec, "shared.pdf", PDF_SHARED)
    await _upload(auth_client, ravi, ravi_rec, "shared.pdf", PDF_SHARED)
    provider = await _provider(auth_client)
    assigned = await auth_client.post(
        f"/api/v1/members/{asha}/providers", json={"provider_id": provider}
    )
    assert assigned.status_code == 201, assigned.text

    mid = uuid.UUID(asha)
    now = datetime.now(UTC)
    async with session_factory() as s:
        s.add_all(
            [
                LabResult(member_id=mid, test_name="HbA1c"),
                VitalMeasurement(member_id=mid, vital_type="weight", value_num=60, measured_at=now),
                Medication(member_id=mid, medicine="Metformin", medicine_key="metformin"),
                Allergy(member_id=mid, substance="Penicillin"),
                ConditionEpisode(member_id=mid, name="Diabetes"),
                Appointment(member_id=mid, scheduled_at=now, title="Checkup"),
                Reminder(member_id=mid, title="Refill", remind_at=now),
            ]
        )
        await s.commit()

    files_before = {p.name for p in (tmp_path / "files").rglob("*.pdf")}
    assert len(files_before) == 2

    resp = await auth_client.delete(f"/api/v1/members/{asha}")
    assert resp.status_code == 204

    for model in (
        HealthRecord,
        LabResult,
        VitalMeasurement,
        Medication,
        Allergy,
        ConditionEpisode,
        Appointment,
        Reminder,
        ProviderAssignment,
    ):
        assert await _count(session_factory, model, member_id=mid) == 0, model.__name__
    async with session_factory() as s:
        hashes = set((await s.scalars(select(Attachment.content_hash))).all())
    assert len(hashes) == 1  # only Ravi's attachment row remains

    # Asha's private file is gone; the file Ravi still references survives.
    files_after = {p.name for p in (tmp_path / "files").rglob("*.pdf")}
    assert files_after == {f"{h}.pdf" for h in hashes}

    # Ravi is untouched.
    assert await _count(session_factory, HealthRecord, member_id=uuid.UUID(ravi)) == 1
    ravi_file = await auth_client.get(f"/api/v1/members/{ravi}/records/{ravi_rec}")
    assert ravi_file.status_code == 200


async def test_condition_delete_unlinks_records_and_medications(auth_client, session_factory):
    member = await _member(auth_client, "Asha")
    base = f"/api/v1/members/{member}"
    record = await _record(auth_client, member)
    condition = (await auth_client.post(f"{base}/conditions", json={"name": "Asthma"})).json()
    async with session_factory() as s:
        med = Medication(
            member_id=uuid.UUID(member), medicine="Salbutamol", medicine_key="salbutamol"
        )
        s.add(med)
        await s.commit()
        med_id = med.id
    for path in (f"records/{record}", f"medications/{med_id}"):
        linked = await auth_client.post(f"{base}/conditions/{condition['id']}/{path}")
        assert linked.status_code in (200, 201, 204), linked.text

    assert (await auth_client.delete(f"{base}/conditions/{condition['id']}")).status_code == 204

    cid = uuid.UUID(condition["id"])
    assert await _count(session_factory, HealthRecord, condition_id=cid) == 0
    assert await _count(session_factory, Medication, condition_id=cid) == 0
    assert await _count(session_factory, HealthRecord, member_id=uuid.UUID(member)) == 1
    assert await _count(session_factory, Medication, member_id=uuid.UUID(member)) == 1


async def test_provider_delete_unlinks_records_appointments_and_assignments(
    auth_client, session_factory
):
    member = await _member(auth_client, "Asha")
    provider = await _provider(auth_client)
    pid = uuid.UUID(provider)
    mid = uuid.UUID(member)
    await auth_client.post(f"/api/v1/members/{member}/providers", json={"provider_id": provider})
    async with session_factory() as s:
        s.add(
            Appointment(
                member_id=mid, scheduled_at=datetime.now(UTC), title="Visit", provider_id=pid
            )
        )
        await s.commit()
    record = await _record(auth_client, member)
    async with session_factory() as s:
        rec = await s.get(HealthRecord, uuid.UUID(record))
        rec.provider_id = pid
        await s.commit()

    assert (await auth_client.delete(f"/api/v1/providers/{provider}")).status_code == 204

    assert await _count(session_factory, HealthRecord, provider_id=pid) == 0
    assert await _count(session_factory, Appointment, provider_id=pid) == 0
    assert await _count(session_factory, ProviderAssignment, provider_id=pid) == 0
    assert await _count(session_factory, Appointment, member_id=mid) == 1
