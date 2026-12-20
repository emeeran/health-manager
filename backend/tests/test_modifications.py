"""Modification-plan features: member current-medications and
prescription ↔ doctor-visit linking."""

import pytest_asyncio

from tests.test_dashboard import _create_member


@pytest_asyncio.fixture
def api(auth_client):
    return auth_client


# ── member current_medications ────────────────────────────────────────


async def test_current_medications_roundtrip(api):
    member = await _create_member(api, "Asha")

    resp = await api.patch(
        f"/api/v1/members/{member['id']}",
        json={"current_medications": "Metformin — 500 mg, twice daily"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["current_medications"] == "Metformin — 500 mg, twice daily"

    # Nullable: clearing the field comes back as null, not an error.
    resp = await api.patch(f"/api/v1/members/{member['id']}", json={"current_medications": None})
    assert resp.status_code == 200, resp.text
    assert resp.json()["current_medications"] is None


# ── visit ↔ nearby-visit linking ──────────────────────────────────────


async def test_prescription_autofills_from_nearby_visit(api):
    member = await _create_member(api, "Asha")
    await _visit(api, member["id"], "2026-05-04", doctor_name="Dr Rao", diagnosis="Hypertension")

    resp = await api.post(
        f"/api/v1/members/{member['id']}/records",
        json={
            "record_type": "doctor_visit",
            "record_date": "2026-05-06",
            "prescription_text": "Telmisartan 40 mg",
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["doctor_name"] == "Dr Rao"
    assert body["diagnosis"] == "Hypertension"


async def test_prescription_standalone_without_nearby_visit(api):
    member = await _create_member(api, "Asha")
    await _visit(api, member["id"], "2026-01-10", doctor_name="Dr Rao", diagnosis="Old visit")

    resp = await api.post(
        f"/api/v1/members/{member['id']}/records",
        json={
            "record_type": "doctor_visit",
            "record_date": "2026-05-06",
            "prescription_text": "Telmisartan 40 mg",
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["doctor_name"] is None
    assert body["diagnosis"] is None


async def test_prescription_autofill_never_overwrites(api):
    member = await _create_member(api, "Asha")
    await _visit(api, member["id"], "2026-05-04", doctor_name="Dr Rao", diagnosis="Hypertension")

    resp = await api.post(
        f"/api/v1/members/{member['id']}/records",
        json={
            "record_type": "doctor_visit",
            "record_date": "2026-05-05",
            "doctor_name": "Dr Meera",
            "prescription_text": "Telmisartan 40 mg",
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["doctor_name"] == "Dr Meera"  # own value kept
    assert body["diagnosis"] == "Hypertension"  # empty field still filled


async def test_visit_autofill_scopes_to_member(api):
    asha = await _create_member(api, "Asha")
    rahul = await _create_member(api, "Rahul")
    await _visit(api, rahul["id"], "2026-05-04", doctor_name="Dr Rao", diagnosis="Flu")

    resp = await api.post(
        f"/api/v1/members/{asha['id']}/records",
        json={"record_type": "doctor_visit", "record_date": "2026-05-05"},
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["doctor_name"] is None


async def _visit(api, member_id: str, date: str, **fields) -> dict:
    resp = await api.post(
        f"/api/v1/members/{member_id}/records",
        json={"record_type": "doctor_visit", "record_date": date, **fields},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()
