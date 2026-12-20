"""Regression tests for the audit-fix batch.

Each test pins one defect found in the pre-cleanup audit:
- investigations silently dropped on create / never returned on read
- NaN/Infinity accepted by vital schemas
- unbounded attachment uploads
"""

from tests.test_thumbnails import make_png_bytes


async def _member(client, name="Asha") -> str:
    return (await client.post("/api/v1/members", json={"name": name})).json()["id"]


# ── investigations round-trip ─────────────────────────────────────────


async def test_investigations_round_trip(auth_client):
    member_id = await _member(auth_client)
    resp = await auth_client.post(
        f"/api/v1/members/{member_id}/records",
        json={
            "record_type": "doctor_visit",
            "record_date": "2026-11-01",
            "investigations": "CBC, HbA1c ordered",
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["investigations"] == "CBC, HbA1c ordered"

    got = await auth_client.get(f"/api/v1/members/{member_id}/records/{resp.json()['id']}")
    assert got.status_code == 200
    assert got.json()["investigations"] == "CBC, HbA1c ordered"


# ── NaN / Infinity rejection ──────────────────────────────────────────


async def test_vital_rejects_nan_and_inf(auth_client):
    member_id = await _member(auth_client)
    import json as _json

    for bad in ("NaN", "Infinity"):
        # Raw body: httpx's json= refuses non-compliant floats before send.
        resp = await auth_client.post(
            f"/api/v1/members/{member_id}/vitals",
            content=_json.dumps({"vital_type": "weight", "value_num": bad, "unit": "kg"}),
            headers={"content-type": "application/json"},
        )
        assert resp.status_code == 422, f"{bad}: {resp.text}"


# ── attachment upload cap ─────────────────────────────────────────────


async def test_upload_attachments_caps_file_count(auth_client):
    member_id = await _member(auth_client)
    record = (
        await auth_client.post(
            f"/api/v1/members/{member_id}/records",
            json={"record_type": "doctor_visit", "record_date": "2026-11-01"},
        )
    ).json()
    files = [("files", (f"f{i}.png", make_png_bytes(), "image/png")) for i in range(21)]
    resp = await auth_client.post(
        f"/api/v1/members/{member_id}/records/{record['id']}/attachments", files=files
    )
    assert resp.status_code == 413, resp.text
