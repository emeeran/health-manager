"""Device sync: API surface (both backends) and merge rules (docs/SYNC.md).

Two real devices syncing — Python ⇄ Rust over the network and by file —
live in tests/test_sync_cross.py.
"""

import base64
import json
import uuid
from pathlib import Path

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import text

from app.models import SyncPeer
from app.services import sync_service as sync


def _code(device: str, key: str | None = None, urls=None, name="Phone") -> str:
    payload = {"device_id": device, "name": name, "key": key or Fernet.generate_key().decode(), "urls": urls or []}
    raw = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    return "hmsync1:" + raw


async def _member(client, name="Asha") -> str:
    resp = await client.post("/api/v1/members", json={"name": name})
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


async def test_status_and_settings(auth_client):
    status = (await auth_client.get("/api/v1/sync/status")).json()
    assert len(status["device_id"]) == 32
    assert status["device_name"]
    assert status["lan_enabled"] is False
    assert status["peers"] == []
    again = (await auth_client.get("/api/v1/sync/status")).json()
    assert again["device_id"] == status["device_id"]  # stable

    resp = await auth_client.put("/api/v1/sync/settings", json={"device_name": "Family laptop"})
    assert resp.status_code == 200, resp.text
    assert resp.json()["device_name"] == "Family laptop"
    bad = await auth_client.put("/api/v1/sync/settings", json={"device_name": ""})
    assert bad.status_code == 422


async def test_pairing_code_round_trip(auth_client):
    resp = await auth_client.post("/api/v1/sync/pairing")
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body["code"].startswith("hmsync1:")
    assert body["peer"]["paired"] is False
    decoded = sync.parse_code(body["code"])
    status = (await auth_client.get("/api/v1/sync/status")).json()
    assert decoded["device_id"] == status["device_id"]
    assert status["lan_enabled"] is True
    assert [p["id"] for p in status["peers"]] == [body["peer"]["id"]]

    own = await auth_client.post("/api/v1/sync/peers", json={"code": body["code"]})
    assert own.status_code == 400
    assert "own" in own.json()["detail"]

    removed = await auth_client.delete(f"/api/v1/sync/peers/{body['peer']['id']}")
    assert removed.status_code == 204
    assert (await auth_client.delete(f"/api/v1/sync/peers/{body['peer']['id']}")).status_code == 404


async def test_add_peer_from_code(auth_client):
    other = uuid.uuid4().hex
    garbage = await auth_client.post("/api/v1/sync/peers", json={"code": "hello"})
    assert garbage.status_code == 400
    damaged = await auth_client.post("/api/v1/sync/peers", json={"code": "hmsync1:!!!"})
    assert damaged.status_code == 400

    resp = await auth_client.post("/api/v1/sync/peers", json={"code": _code(other, name="Ravi's phone")})
    assert resp.status_code == 201, resp.text
    peer = resp.json()["peer"]
    assert resp.json()["reachable"] is False  # no address in the code
    assert peer["device_id"] == other and peer["paired"] is True and peer["name"] == "Ravi's phone"

    # Re-scanning the same device updates it rather than adding another.
    again = await auth_client.post("/api/v1/sync/peers", json={"code": _code(other, name="Ravi")})
    assert again.json()["peer"]["id"] == peer["id"]
    status = (await auth_client.get("/api/v1/sync/status")).json()
    assert [p["name"] for p in status["peers"]] == ["Ravi"]

    unreachable = await auth_client.post(f"/api/v1/sync/peers/{peer['id']}/sync")
    assert unreachable.status_code == 502
    assert "isn't reachable" in unreachable.json()["detail"]
    status = (await auth_client.get("/api/v1/sync/status")).json()
    assert status["peers"][0]["last_error"]


async def test_export_saves_into_folder(auth_client):
    await _member(auth_client)
    peer = (await auth_client.post("/api/v1/sync/peers", json={"code": _code(uuid.uuid4().hex)})).json()["peer"]
    resp = await auth_client.post(f"/api/v1/sync/peers/{peer['id']}/export")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    path = Path(body["path"])
    assert path.name == body["filename"] and body["filename"].endswith(".hmsync")
    assert path.is_file() and path.stat().st_size > 512
    assert body["sent"]["rows"] >= 1 and body["sent"]["blobs"] == 0
    path.unlink()


async def test_sync_file_and_import_errors(auth_client):
    await _member(auth_client)
    peer = (await auth_client.post("/api/v1/sync/peers", json={"code": _code(uuid.uuid4().hex)})).json()["peer"]
    resp = await auth_client.get(f"/api/v1/sync/peers/{peer['id']}/file")
    assert resp.status_code == 200
    assert resp.headers["content-disposition"].endswith('.hmsync"')
    assert len(resp.content) > 512  # a tar with the encrypted changeset

    # Our own file can't be imported back here.
    own = await auth_client.post("/api/v1/sync/import", files={"file": ("x.hmsync", resp.content)})
    assert own.status_code == 400
    junk = await auth_client.post("/api/v1/sync/import", files={"file": ("x.hmsync", b"not a tar")})
    assert junk.status_code == 400
    missing = await auth_client.get(f"/api/v1/sync/peers/{uuid.uuid4()}/file")
    assert missing.status_code == 404


# ── merge rules (engine, one database + a fake peer) ───────────────────


async def _fake_peer(session_factory, household_hex: str) -> uuid.UUID:
    async with session_factory() as db:
        peer = SyncPeer(
            device_id=uuid.uuid4().hex,
            name="Other",
            sync_key=Fernet.generate_key().decode(),
            household_id=uuid.UUID(household_hex),
        )
        db.add(peer)
        await db.commit()
        return peer.id


async def _household_hex(session_factory) -> str:
    async with session_factory() as db:
        return (await db.execute(text("SELECT id FROM households LIMIT 1"))).scalar_one()


@pytest.mark.python_only
async def test_triggers_track_changes(auth_client, session_factory):
    mid = uuid.UUID(await _member(auth_client)).hex
    async with session_factory() as db:
        first = await db.scalar(text("SELECT sync_updated_at FROM family_members WHERE id = :i"), {"i": mid})
    assert first and len(first) == 23
    await auth_client.patch(f"/api/v1/members/{uuid.UUID(mid)}", json={"name": "Asha K"})
    async with session_factory() as db:
        second = await db.scalar(text("SELECT sync_updated_at FROM family_members WHERE id = :i"), {"i": mid})
    assert second >= first
    await auth_client.delete(f"/api/v1/members/{uuid.UUID(mid)}")
    async with session_factory() as db:
        tomb = await db.scalar(
            text("SELECT deleted_at FROM sync_tombstones WHERE table_name='family_members' AND row_id=:i"),
            {"i": mid},
        )
    assert tomb >= second


@pytest.mark.python_only
async def test_last_writer_wins_and_tombstones(auth_client, session_factory):
    mid = await _member(auth_client)
    hh = await _household_hex(session_factory)
    pid = await _fake_peer(session_factory, hh)
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        cs = await sync.export_changes(db, peer)
    member = next(r for r in cs["rows"]["family_members"] if r["id"] == uuid.UUID(mid).hex)
    assert member["name"] == "Asha"
    assert cs["ack"] is None and cs["from_device"]

    def incoming(**row) -> dict:
        return {
            "format": 1, "from_device": peer.device_id, "from_name": "Other",
            "generated_at": "2099-01-01 00:00:00.000", "ack": cs["generated_at"],
            "rows": {"family_members": [member | row]}, "tombstones": [],
        }

    # Older edit loses.
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        out = await sync.apply_changes(db, peer, incoming(name="Old", sync_updated_at="2000-01-01 00:00:00.000"))
        await db.commit()
    assert out["rows"] == 0 and out["skipped"] == 1
    # Newer edit wins; household is rewritten to ours; marks advance.
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        out = await sync.apply_changes(
            db, peer, incoming(name="New", household_id="f" * 32, sync_updated_at="2098-01-01 00:00:00.000")
        )
        await db.commit()
        assert peer.recv_mark == "2099-01-01 00:00:00.000" and peer.sent_ack == cs["generated_at"]
    assert out["rows"] == 1
    got = (await auth_client.get(f"/api/v1/members/{mid}")).json()
    assert got["name"] == "New"  # still in our household, so visible
    # A brand-new remote row is inserted, encrypted columns re-encrypted here.
    new_id = uuid.uuid4().hex
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        await sync.apply_changes(
            db, peer,
            incoming(id=new_id, name="Ravi", medical_history="asthma", sync_updated_at="2098-01-01 00:00:00.000"),
        )
        await db.commit()
        stored = await db.scalar(text("SELECT medical_history FROM family_members WHERE id=:i"), {"i": new_id})
    assert stored != "asthma"
    assert (await auth_client.get(f"/api/v1/members/{uuid.UUID(new_id)}")).json()["medical_history"] == "asthma"
    # An older tombstone loses to the newer local row; a newer one deletes it.
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        tomb = {"table": "family_members", "row_id": new_id, "deleted_at": "2000-01-01 00:00:00.000"}
        out = await sync.apply_changes(db, peer, incoming() | {"rows": {}, "tombstones": [tomb]})
        assert out["tombstones"] == 0 and out["skipped"] == 1
        tomb["deleted_at"] = "2099-06-01 00:00:00.000"
        out = await sync.apply_changes(db, peer, incoming() | {"rows": {}, "tombstones": [tomb]})
        await db.commit()
    assert out["tombstones"] == 1
    assert (await auth_client.get(f"/api/v1/members/{uuid.UUID(new_id)}")).status_code == 404
    # ...and a stale copy of the deleted row does not resurrect it.
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        out = await sync.apply_changes(
            db, peer, incoming(id=new_id, name="Ravi", sync_updated_at="2098-12-01 00:00:00.000")
        )
        await db.commit()
    assert out["rows"] == 0
    # Unknown tables and foreign formats are refused or ignored.
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        out = await sync.apply_changes(db, peer, incoming() | {"rows": {"users": [{"id": "x"}]}})
        assert out["rows"] == 0
        with pytest.raises(sync.SyncError):
            await sync.apply_changes(db, peer, incoming() | {"format": 2})
        with pytest.raises(sync.SyncError):
            await sync.apply_changes(db, peer, incoming() | {"from_device": "someone-else"})


@pytest.mark.python_only
async def test_export_since_ack_and_margin(auth_client, session_factory):
    await _member(auth_client, "Before")
    hh = await _household_hex(session_factory)
    pid = await _fake_peer(session_factory, hh)
    async with session_factory() as db:
        peer = await db.get(SyncPeer, pid)
        peer.sent_ack = "2999-01-01 00:00:00.000"
        assert (await sync.export_changes(db, peer))["rows"] == {}
        peer.sent_ack = "2000-01-01 00:00:00.000"
        assert "family_members" in (await sync.export_changes(db, peer))["rows"]
    assert sync.minus_margin("2026-01-01 00:00:03.250") == "2025-12-31 23:59:58.250"


@pytest.mark.python_only
def test_pairing_derivation_vector():
    """Pinned with server/src/sync_pairing.rs: both backends must derive the
    same key and number from the same exchange (key compared by hash)."""
    import hashlib

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey

    from app.services import sync_pairing

    def pub(k):
        return k.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)

    a = X25519PrivateKey.from_private_bytes(bytes(range(32)))
    b = X25519PrivateKey.from_private_bytes(bytes(range(32, 64)))
    pa, pb = pub(a), pub(b)
    key, code = sync_pairing.derive(a, pb, "a" * 32, "b" * 32, pa, pb)
    assert sync_pairing.derive(b, pa, "a" * 32, "b" * 32, pa, pb) == (key, code)
    assert code == "712204"
    assert hashlib.sha256(key.encode()).hexdigest() == (
        "da5b2043201412c7ba791b15bd8e4d996e98730c10a7255386a698d365f5805a"
    )
    Fernet(key.encode())  # a valid Fernet key


async def test_pairing_mode_and_address_errors(auth_client):
    st = (await auth_client.get("/api/v1/sync/status")).json()
    assert st["pairing"] == {"active": False, "seconds_left": 0, "session": None}
    assert st["auto_sync_seconds"] >= 0
    on = (await auth_client.post("/api/v1/sync/pairing-mode", json={"on": True})).json()
    assert on["pairing"]["active"] is True and 0 < on["pairing"]["seconds_left"] <= 300
    assert on["lan_enabled"] is True
    off = (await auth_client.post("/api/v1/sync/pairing-mode", json={"on": False})).json()
    assert off["pairing"]["active"] is False
    bad = await auth_client.post("/api/v1/sync/pair", json={"address": "not an address!"})
    assert bad.status_code == 400 and "192.168.1.20" in bad.json()["detail"]
    nobody = await auth_client.post("/api/v1/sync/pair", json={"address": "127.0.0.1:9"})
    assert nobody.status_code == 400 and "Couldn't reach" in nobody.json()["detail"]
    confirm = await auth_client.post("/api/v1/sync/pair/confirm")
    assert confirm.status_code == 409
    found = (await auth_client.get("/api/v1/sync/discover")).json()
    assert found == {"devices": []}
