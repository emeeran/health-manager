"""Device sync API for the app (docs/SYNC.md): status, pairing, peers,
network sync, sync files. The device-to-device endpoints live in
``sync_host.py`` on the LAN listener."""

import json
import os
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
from app.services import sync_listener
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
    return {
        "device_id": await sync.device_id(db),
        "device_name": await sync.device_name(db),
        "lan_enabled": await sync.lan_enabled(db),
        "listening": listening,
        "listen_error": sync_listener.last_error(),
        "port": sync.listener_port(),
        "urls": sync.listener_urls(sync.listener_port()) if listening else [],
        "peers": [sync.peer_json(p) for p in await sync.peers(db) if p.household_id == household_id],
    }


@router.get("/status")
async def get_status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)) -> dict:
    household, _ = await get_household_membership(user, db)
    return await _status(db, household.id)


@router.put("/settings")
async def put_settings(
    body: SettingsUpdate,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db),
) -> dict:
    household, _ = result
    if body.device_name is not None:
        await sync.set_device_name(db, body.device_name.strip() or sync.default_device_name())
    if body.lan_enabled is not None:
        await sync.set_lan_enabled(db, body.lan_enabled)
        await (sync_listener.start() if body.lan_enabled else sync_listener.stop())
    return await _status(db, household.id)


@router.post("/pairing", status_code=status.HTTP_201_CREATED)
async def create_pairing(
    result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db)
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
    db: AsyncSession = Depends(get_db),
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
    peer_id: str, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db)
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
    peer_id: str, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db)
) -> dict:
    """One network sync with a paired device."""
    household, _ = result
    pid = _uuid_or_404(peer_id)
    peer = await db.get(SyncPeer, pid)
    if peer is None or peer.household_id != household.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    try:
        out, gc_files = await sync.network_sync(db, peer)
    except sync.SyncError as exc:
        await db.rollback()
        peer = await db.get(SyncPeer, pid)
        if peer is not None:
            peer.last_error = str(exc)
            await db.commit()
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    await db.commit()
    await gc_unreferenced_files(db, gc_files)
    return out


@router.get("/peers/{peer_id}/file")
async def download_sync_file(
    peer_id: str,
    background: BackgroundTasks,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db),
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
    peer_id: str, result: tuple = Depends(require_household_admin), db: AsyncSession = Depends(get_db)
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
    db: AsyncSession = Depends(get_db),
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
