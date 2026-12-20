"""Phase 10 breadth tests: conditions and allergies.

The routers under test are wired here into a local FastAPI app (the
orchestrator registers them in app.main); auth + member + vitals +
medications + labs + records routers are included so fixtures ride the
real endpoints.
"""

from datetime import date, datetime, time, timezone

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.core.database import SessionLocal


def _test_app() -> FastAPI:
    from app.routers import (
        allergies,
        auth,
        conditions,
        labs,
        medications,
        members,
        records,
        vitals,
    )

    app = FastAPI()
    for router in (
        auth.router,
        members.router,
        vitals.router,
        medications.router,
        labs.router,
        records.router,
        conditions.router,
        allergies.router,
        allergies.conflicts_router,
    ):
        app.include_router(router, prefix="/api/v1")
    return app


@pytest_asyncio.fixture
async def api(db_tables):
    app = _test_app()

    async def _override_get_db():
        async with SessionLocal() as session:
            try:
                yield session
                await session.commit()
            except Exception:
                await session.rollback()
                raise

    from app.core.database import get_db

    app.dependency_overrides[get_db] = _override_get_db
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def auth_api(api):
    register = await api.post(
        "/api/v1/auth/register",
        json={"username": "testuser", "password": "TestPass1!"},
    )
    assert register.status_code == 200, register.text
    return api


# ── helpers ───────────────────────────────────────────────────────────


async def _member(client, name: str = "Asha", birth_date: str | None = None) -> dict:
    payload: dict = {"name": name}
    if birth_date:
        payload["birth_date"] = birth_date
    resp = await client.post("/api/v1/members", json=payload)
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _vital(client, member_id: str, vital_type: str, value: float, day: date) -> dict:
    resp = await client.post(
        f"/api/v1/members/{member_id}/vitals",
        json={
            "vital_type": vital_type,
            "value_num": value,
            "measured_at": datetime.combine(day, time(9, 0), tzinfo=timezone.utc).isoformat(),
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _medication(client, member_id: str, medicine: str, **kwargs) -> dict:
    resp = await client.post(
        f"/api/v1/members/{member_id}/medications",
        json={"medicine": medicine, **kwargs},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


async def _allergy(client, member_id: str, substance: str, **kwargs) -> dict:
    resp = await client.post(
        f"/api/v1/members/{member_id}/allergies",
        json={"substance": substance, **kwargs},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


# ── conditions ────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_condition_course_invariants(auth_api):
    c = auth_api
    member = await _member(c)

    # resolution before onset
    resp = await c.post(
        f"/api/v1/members/{member['id']}/conditions",
        json={"name": "Flu", "onset_date": "2026-01-10", "resolution_date": "2026-01-05"},
    )
    assert resp.status_code == 422

    # resolved without a resolution date
    resp = await c.post(
        f"/api/v1/members/{member['id']}/conditions",
        json={"name": "Flu", "status": "resolved"},
    )
    assert resp.status_code == 422

    # valid create
    resp = await c.post(
        f"/api/v1/members/{member['id']}/conditions",
        json={
            "name": "Type 2 Diabetes",
            "icd10_code": "E11.9",
            "status": "chronic",
            "onset_date": "2025-06-01",
        },
    )
    assert resp.status_code == 201, resp.text
    condition = resp.json()
    assert condition["status"] == "chronic"
    assert condition["record_count"] == 0 and condition["medication_count"] == 0

    # transition to resolved without a date → 422 (router-level invariant)
    resp = await c.patch(
        f"/api/v1/members/{member['id']}/conditions/{condition['id']}",
        json={"status": "resolved"},
    )
    assert resp.status_code == 422

    # update that would put resolution before onset → 422
    resp = await c.patch(
        f"/api/v1/members/{member['id']}/conditions/{condition['id']}",
        json={"resolution_date": "2025-01-01"},
    )
    assert resp.status_code == 422

    # legitimate resolution
    resp = await c.patch(
        f"/api/v1/members/{member['id']}/conditions/{condition['id']}",
        json={"status": "resolved", "resolution_date": "2026-02-01"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "resolved"
    assert resp.json()["resolution_date"] == "2026-02-01"


@pytest.mark.asyncio
async def test_condition_record_medication_linking(auth_api):
    c = auth_api
    member = await _member(c)
    cond = (
        await c.post(
            f"/api/v1/members/{member['id']}/conditions",
            json={"name": "Asthma", "onset_date": "2026-01-01"},
        )
    ).json()

    record = (
        await c.post(
            f"/api/v1/members/{member['id']}/records",
            json={"record_type": "doctor_visit", "record_date": "2026-01-15", "summary": "wheeze"},
        )
    ).json()
    med = await _medication(c, member["id"], "Salbutamol", start_date="2026-01-15")

    base = f"/api/v1/members/{member['id']}/conditions/{cond['id']}"
    assert (await c.post(f"{base}/records/{record['id']}")).status_code == 204
    # idempotent re-link
    assert (await c.post(f"{base}/records/{record['id']}")).status_code == 204
    assert (await c.post(f"{base}/medications/{med['id']}")).status_code == 204

    body = (await c.get(base)).json()
    assert body["record_count"] == 1
    assert body["medication_count"] == 1

    # unlinking a non-linked entity 404s
    other_record = (
        await c.post(
            f"/api/v1/members/{member['id']}/records",
            json={"record_date": "2026-01-20"},
        )
    ).json()
    assert (await c.delete(f"{base}/records/{other_record['id']}")).status_code == 404

    assert (await c.delete(f"{base}/records/{record['id']}")).status_code == 204
    body = (await c.get(base)).json()
    assert body["record_count"] == 0

    # deleting the episode leaves the linked medication intact
    assert (await c.delete(base)).status_code == 204
    meds = (await c.get(f"/api/v1/members/{member['id']}/medications")).json()
    assert [m["id"] for m in meds] == [med["id"]]


# ── allergies ─────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_allergy_crud(auth_api):
    c = auth_api
    member = await _member(c)
    allergy = await _allergy(
        c, member["id"], "Peanuts", severity="severe", reaction="anaphylaxis", verified=False
    )
    assert allergy["severity"] == "severe"

    patched = await c.patch(
        f"/api/v1/members/{member['id']}/allergies/{allergy['id']}",
        json={"verified": True},
    )
    assert patched.json()["verified"] is True

    listed = (await c.get(f"/api/v1/members/{member['id']}/allergies")).json()
    assert [a["substance"] for a in listed] == ["Peanuts"]

    assert (
        await c.delete(f"/api/v1/members/{member['id']}/allergies/{allergy['id']}")
    ).status_code == 204
    assert (await c.get(f"/api/v1/members/{member['id']}/allergies")).json() == []


@pytest.mark.asyncio
async def test_allergy_conflict_matching(auth_api):
    c = auth_api
    member = await _member(c)
    url = f"/api/v1/members/{member['id']}/allergy-conflicts"

    # Cross-class: "penicillin" allergy vs "Amoxicillin" — name match only,
    # so this must NOT fire.
    await _allergy(c, member["id"], "penicillin", severity="moderate")
    amox = await _medication(c, member["id"], "Amoxicillin", start_date="2026-01-01")
    assert (await c.get(url)).json() == []

    # Exact normalized-name match fires ("aspirin" ⊂ "aspirin500").
    await _allergy(c, member["id"], "aspirin", severity="severe")
    await _medication(c, member["id"], "Aspirin 500", start_date="2026-01-01")
    conflicts = (await c.get(url)).json()
    assert len(conflicts) == 1
    hit = conflicts[0]
    assert hit["allergy"] == "aspirin"
    assert hit["medication"] == "Aspirin 500"
    assert hit["matched_on"] == "medicine_name"
    assert hit["severity"] == "severe"

    # Very short substances match exactly only — "as" must not fire in Aspirin.
    await _allergy(c, member["id"], "as")
    conflicts = (await c.get(url)).json()
    assert all(hit["allergy"] != "as" for hit in conflicts)

    # Stopped medications don't conflict.
    await c.patch(
        f"/api/v1/members/{member['id']}/medications/{amox['id']}",
        json={"status": "stopped"},
    )
    # amox wasn't matching anyway; stop the aspirin too and the list empties.
    meds = (
        await c.get(f"/api/v1/members/{member['id']}/medications", params={"status": "active"})
    ).json()
    for m in meds:
        await c.patch(
            f"/api/v1/members/{member['id']}/medications/{m['id']}",
            json={"status": "stopped"},
        )
    assert (await c.get(url)).json() == []
