"""Device sync API for the app (docs/SYNC.md): status, pairing, peers,
network sync, sync files. The device-to-device endpoints live in
``sync_host.py`` on the LAN listener."""

import json
import os
import re
import tempfile
import uuid
from pathlib import Path

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_household_membership, require_household_admin
from app.models import SyncPeer, User
from app.core.config import get_settings
from app.services import sync_discovery, sync_listener, sync_pairing
from app.services import sync_service as sync
from app.services.delete_cleanup import gc_unreferenced_files

router = APIRouter(prefix="/sync", tags=["sync"])


class SettingsUpdate(BaseModel):
    device_name: str | None = Field(default=None, min_length=1, max_length=100)
    lan_enabled: bool | None = None


class PeerCreate(BaseModel):
    code: str = Field(min_length=1, max_length=4000)


async def _status(db: AsyncSession, household_id: uuid.UUID) -> dict:
    listening = sync_listener.running()
    me, name = await sync.device_id(db), await sync.device_name(db)
    sync_listener.set_identity(me, name)
    current = sync_pairing.session()
    return {
        "device_id": me,
        "device_name": name,
        "lan_enabled": await sync.lan_enabled(db),
        "listening": listening,
        "listen_error": sync_listener.last_error(),
        "port": sync.listener_port(),
        "urls": sync.listener_urls(sync.listener_port()) if listening else [],
        "peers": [sync.peer_json(p) for p in await sync.peers(db) if p.household_id == household_id],
        "auto_sync_seconds": get_settings().SYNC_INTERVAL_SECONDS,
        "pairing": {
            "active": sync_pairing.active(),
            "seconds_left": sync_pairing.remaining(),
            "session": current.json() if current else None,
        },
    }


@router.get("/status")
async def get_status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db, scope="function")) -> dict:
    household, _ = await get_household_membership(user, db)
    return await _status(db, household.id)


@router.put("/settings")
async def put_settings(
    body: SettingsUpdate,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    household, _ = result
    if body.device_name is not None:
        await sync.set_device_name(db, body.device_name.strip() or sync.default_device_name())
    if body.lan_enabled is not None:
        await sync.set_lan_enabled(db, body.lan_enabled)
        await (sync_listener.start() if body.lan_enabled else sync_listener.stop())
    return await _status(db, household.id)


class PairingMode(BaseModel):
    on: bool


class PairRequest(BaseModel):
    address: str = Field(min_length=1, max_length=200)


async def _lan_on(db: AsyncSession) -> None:
    await sync.set_lan_enabled(db, True)
    sync_listener.set_identity(await sync.device_id(db), await sync.device_name(db))
    await sync_listener.start()


@router.post("/pairing-mode")
async def pairing_mode(
    body: PairingMode, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> dict:
    """"Add a device": for five minutes this device can be found and picked
    by another one (turns Wi-Fi sync on). ``on: false`` cancels."""
    household, _ = result
    sync_pairing.set_active(body.on)
    if body.on:
        await _lan_on(db)
    return await _status(db, household.id)


@router.get("/discover")
async def discover(result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")) -> dict:
    """Devices on this network with Wi-Fi sync on (``pairing``: adding a
    device right now; ``paired``: already paired here)."""
    me = await sync.device_id(db)
    paired = {p.device_id for p in await sync.peers(db) if p.device_id}
    found = await sync_discovery.search(exclude=me)
    return {"devices": [d | {"paired": d["device_id"] in paired} for d in found]}


def _address_url(address: str) -> str:
    text = address.strip().rstrip("/")
    m = re.fullmatch(r"(?:https?://)?([A-Za-z0-9.\-]+)(?::(\d{1,5}))?", text)
    if not m:
        raise sync.SyncError("Enter an address like 192.168.1.20 or 192.168.1.20:8766")
    return f"http://{m.group(1)}:{m.group(2) or sync.listener_port()}"


@router.post("/pair")
async def pair(
    body: PairRequest, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> dict:
    """Pick a device (its address from /discover, or typed): exchange keys
    and get the 6-digit number both screens show."""
    household, _ = result
    try:
        url = _address_url(body.address)
        me, name = await sync.device_id(db), await sync.device_name(db)
        await _lan_on(db)
        sync_pairing.set_active(True)
        private, mine = sync_pairing.new_keypair()
        mine_urls = sync.listener_urls(sync.listener_port()) if sync_listener.running() else []
        payload = {"device_id": me, "name": name, "urls": mine_urls, "pub": sync_pairing.b64(mine)}
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0)) as client:
                resp = await client.post(f"{url}/sync/v1/pair", json=payload)
        except httpx.HTTPError as exc:
            raise sync.SyncError(
                f"Couldn't reach {url}. Check the address, and that the app is open on the same Wi-Fi."
            ) from exc
        if resp.status_code != 200:
            detail = resp.json().get("detail") if resp.headers.get("content-type", "").startswith("application/json") else None
            raise sync.SyncError(detail or f"The other device refused ({resp.status_code})")
        try:
            data = resp.json()
            their, their_pub = data["device_id"], sync_pairing.unb64(data["pub"])
            assert isinstance(their, str) and re.fullmatch(r"[0-9a-f]{32}", their) and len(their_pub) == 32
        except (ValueError, KeyError, TypeError, AssertionError) as exc:
            raise sync.SyncError("That address isn't a Health Manager device") from exc
        try:
            key, code = sync_pairing.derive(private, their_pub, me, their, mine, their_pub)
        except ValueError as exc:
            raise sync.SyncError("That address isn't a Health Manager device") from exc
        their_name = data.get("name") if isinstance(data.get("name"), str) and data.get("name") else "Device"
        sync_pairing.set_session(
            sync_pairing.Session(
                direction="outgoing", device_id=their, name=their_name[:100], urls=[url], key=key, code=code
            )
        )
    except sync.SyncError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return await _status(db, household.id)


@router.post("/pair/confirm")
async def confirm_pair(
    result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> dict:
    """The numbers match: save the pairing, then sync once (it succeeds as
    soon as both sides have confirmed)."""
    household, _ = result
    current = sync_pairing.session()
    if current is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "No pairing in progress — start again with Add a device")
    peer = await sync.find_peer_by_device(db, current.device_id)
    if peer is None:
        peer = SyncPeer(device_id=current.device_id, household_id=household.id, name=current.name, sync_key=current.key)
        db.add(peer)
    elif peer.household_id != household.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "That device is paired with another household here")
    peer.name, peer.sync_key = current.name, current.key
    if current.urls:
        peer.urls = json.dumps(current.urls)
    peer.sent_ack = peer.recv_mark = None  # new key: start over (merging is idempotent)
    peer.last_error = None
    sync_pairing.set_active(False)
    await db.commit()
    await db.refresh(peer)
    synced = None
    try:
        synced = await sync.sync_peer(peer.id)
    except sync.SyncError:
        pass  # the other side hasn't confirmed yet; it syncs when it does
    await db.refresh(peer)
    return {"peer": sync.peer_json(peer), "synced": synced}


@router.post("/pairing", status_code=status.HTTP_201_CREATED)
async def create_pairing(
    result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> dict:
    """A pending peer plus the code the other device scans or pastes."""
    household, _ = result
    key = sync.new_sync_key()
    peer = SyncPeer(name="New device", sync_key=key, household_id=household.id)
    db.add(peer)
    await sync.set_lan_enabled(db, True)
    await sync_listener.start()
    await db.flush()
    await db.refresh(peer)
    urls = sync.listener_urls(sync.listener_port()) if sync_listener.running() else []
    code = sync.make_code(await sync.device_id(db), await sync.device_name(db), key, urls)
    return {"peer": sync.peer_json(peer), "code": code, "urls": urls}


async def _hello(db: AsyncSession, peer: SyncPeer) -> bool:
    """Tell the paired device who we are (completes its pending pairing)."""
    me = await sync.device_id(db)
    mine = sync.listener_urls(sync.listener_port()) if sync_listener.running() else []
    body = sync.peer_fernet(peer).encrypt(
        json.dumps({"name": await sync.device_name(db), "urls": mine}).encode()
    )
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0)) as client:
        for base in sync.peer_urls(peer):
            try:
                resp = await client.post(
                    f"{base}/sync/v1/hello", content=body, headers={"X-Sync-Device": me}
                )
            except httpx.HTTPError:
                continue
            plain = sync.decrypt_with(peer, resp.content, sync.REQUEST_TTL_SECONDS)
            if resp.status_code == 200 and plain is not None:
                name = json.loads(plain).get("name")
                if isinstance(name, str) and name:
                    peer.name = name[:100]
                return True
    return False


@router.post("/peers", status_code=status.HTTP_201_CREATED)
async def add_peer(
    body: PeerCreate,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    """Pair with the device whose code this is (scanned or pasted)."""
    household, _ = result
    try:
        data = sync.parse_code(body.code)
    except sync.SyncError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    if data["device_id"] == await sync.device_id(db):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That is this device's own pairing code")
    peer = await sync.find_peer_by_device(db, data["device_id"])
    if peer is None:
        peer = SyncPeer(device_id=data["device_id"], household_id=household.id, name=data["name"], sync_key=data["key"])
        db.add(peer)
    elif peer.household_id != household.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "That device is paired with another household here")
    peer.name, peer.sync_key, peer.urls = data["name"], data["key"], json.dumps(data["urls"])
    peer.sent_ack = peer.recv_mark = None  # new key: start over (merging is idempotent)
    # Pairing opts into Wi-Fi sync on this side too, so either device can
    # start a sync later.
    await sync.set_lan_enabled(db, True)
    await sync_listener.start()
    await db.flush()
    reachable = await _hello(db, peer)
    await db.flush()
    await db.refresh(peer)
    return {"peer": sync.peer_json(peer), "reachable": reachable}


@router.delete("/peers/{peer_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_peer(
    peer_id: str, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> None:
    household, _ = result
    peer = await db.get(SyncPeer, _uuid_or_404(peer_id))
    if peer is None or peer.household_id != household.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    await db.delete(peer)
    await db.flush()


def _uuid_or_404(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found") from exc


@router.post("/peers/{peer_id}/sync")
async def sync_now(
    peer_id: str, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> dict:
    """One network sync with a paired device."""
    household, _ = result
    pid = _uuid_or_404(peer_id)
    peer = await db.get(SyncPeer, pid)
    if peer is None or peer.household_id != household.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    await db.commit()  # release our read before the sync writes
    try:
        return await sync.sync_peer(pid)
    except sync.SyncError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc


@router.get("/peers/{peer_id}/file")
async def download_sync_file(
    peer_id: str,
    background: BackgroundTasks,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> FileResponse:
    household, _ = result
    peer = await db.get(SyncPeer, _uuid_or_404(peer_id))
    if peer is None or peer.household_id != household.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    fd, tmp = tempfile.mkstemp(suffix=".hmsync")
    os.close(fd)
    await sync.write_sync_file(db, peer, Path(tmp))
    background.add_task(os.unlink, tmp)
    name = sync.sync_file_name(peer, await sync.device_name(db))
    return FileResponse(tmp, media_type="application/octet-stream", filename=name)


@router.post("/peers/{peer_id}/export")
async def save_sync_file(
    peer_id: str, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db, scope="function")
) -> dict:
    """Save the sync file in a folder on this device (for the phone, where
    the webview can't download): Downloads, else data/sync-exports."""
    household, _ = result
    peer = await db.get(SyncPeer, _uuid_or_404(peer_id))
    if peer is None or peer.household_id != household.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    try:
        path, counts = await sync.save_sync_file(db, peer)
    except sync.SyncError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return {"path": str(path), "filename": path.name, "sent": counts}


@router.post("/import")
async def import_sync_file(
    file: UploadFile,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    household, _ = result
    fd, tmp = tempfile.mkstemp(suffix=".hmsync")
    try:
        with os.fdopen(fd, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                out.write(chunk)
        try:
            peer, applied = await sync.import_sync_file(db, Path(tmp))
        except sync.SyncError as exc:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
        if peer.household_id != household.id:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "This sync file is for another household")
    finally:
        os.unlink(tmp)
    await db.commit()
    await gc_unreferenced_files(db, applied["gc_files"])
    return {
        "peer": sync.peer_json(peer),
        "received": {k: applied[k] for k in ("rows", "tombstones", "blobs")},
        "skipped": applied["skipped"],
    }
