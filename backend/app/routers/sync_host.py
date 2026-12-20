"""Sync listener endpoints (``/sync/v1/*``, docs/SYNC.md).

Served only by the LAN listener (``app/services/sync_listener.py``), never
by the main app. Every body is a Fernet token under the pair's sync key, so
without the key nothing here reveals or accepts data.
"""

import json
import re

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.services import sync_pairing
from app.services import sync_service as sync
from app.services.delete_cleanup import gc_unreferenced_files

router = APIRouter(prefix="/sync/v1")
TOKEN = "application/octet-stream"


def _device(request: Request) -> str:
    device = request.headers.get("x-sync-device", "")
    if not re.fullmatch(r"[0-9a-f]{32}", device):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Unknown device")
    return device


async def _open(request: Request, db: AsyncSession, *, pending_ok: bool):
    device = _device(request)
    body = await request.body()
    try:
        peer, plain = await sync.identify(db, body, device, sync.REQUEST_TTL_SECONDS)
    except sync.SyncError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, str(exc)) from exc
    if peer.device_id not in (None, device) or (peer.device_id is None and not pending_ok):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Unknown device")
    return device, peer, plain


@router.post("/hello")
async def hello(request: Request, db: AsyncSession = Depends(get_db, scope="function")) -> Response:
    """Completes a pairing started on this device; answers with our identity."""
    device, peer, plain = await _open(request, db, pending_ok=True)
    try:
        data = json.loads(plain)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request") from exc
    urls = [u for u in data.get("urls") or [] if isinstance(u, str)][:8]
    sync.complete_pairing(peer, device, data.get("name"), urls)
    await db.flush()
    reply = {"device_id": await sync.device_id(db), "name": await sync.device_name(db)}
    return Response(sync.peer_fernet(peer).encrypt(json.dumps(reply).encode()), media_type=TOKEN)


@router.post("/pair")
async def pair(request: Request, db: AsyncSession = Depends(get_db, scope="function")) -> dict:
    """Start pairing with this device (it must be in pairing mode): swap
    X25519 public keys; both sides then show the same 6-digit number."""
    if not sync_pairing.active():
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This device is not adding a device right now")
    try:
        body = await request.json()
        device, their_pub = body["device_id"], sync_pairing.unb64(body["pub"])
    except (ValueError, KeyError, TypeError) as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request") from exc
    me = await sync.device_id(db)
    if not isinstance(device, str) or not re.fullmatch(r"[0-9a-f]{32}", device) or device == me:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request")
    if len(their_pub) != 32:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request")
    current = sync_pairing.session()
    if current is not None and current.device_id != device:
        raise HTTPException(status.HTTP_409_CONFLICT, "This device is pairing with another one")
    private, mine = sync_pairing.new_keypair()
    try:
        key, code = sync_pairing.derive(private, their_pub, device, me, their_pub, mine)
    except ValueError as exc:  # degenerate (low-order) public key
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request") from exc
    name, urls = body.get("name"), body.get("urls") or []
    sync_pairing.set_session(
        sync_pairing.Session(
            direction="incoming",
            device_id=device,
            name=(name if isinstance(name, str) and name else "Device")[:100],
            urls=[u for u in urls if isinstance(u, str)][:8] if isinstance(urls, list) else [],
            key=key,
            code=code,
        )
    )
    return {"device_id": me, "name": await sync.device_name(db), "pub": sync_pairing.b64(mine)}


@router.post("/exchange")
async def exchange(request: Request, db: AsyncSession = Depends(get_db, scope="function")) -> Response:
    device, peer, plain = await _open(request, db, pending_ok=True)
    try:
        cs = json.loads(plain)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request") from exc
    if not isinstance(cs, dict) or cs.get("from_device") != device:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Bad request")
    sync.complete_pairing(peer, device, cs.get("from_name"), None)
    try:
        result = await sync.apply_changes(db, peer, cs)
    except sync.SyncError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    reply = {
        "changeset": await sync.export_changes(db, peer, exclude=result["applied_ids"]),
        "need_blobs": await sync.missing_blobs(db, peer),
    }
    peer.last_sync_at = sync.now_utc()
    peer.last_error = None
    await db.commit()
    await gc_unreferenced_files(db, result["gc_files"])
    return Response(sync.peer_fernet(peer).encrypt(json.dumps(reply).encode()), media_type=TOKEN)


async def _blob_peer(request: Request, db: AsyncSession):
    peer = await sync.find_peer_by_device(db, _device(request))
    if peer is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Unknown device")
    return peer


@router.get("/blob/{content_hash}")
async def get_blob(content_hash: str, request: Request, db: AsyncSession = Depends(get_db, scope="function")) -> Response:
    peer = await _blob_peer(request, db)
    rel = (await sync.blob_paths(db, peer, {content_hash})).get(content_hash)
    data = sync.read_blob(rel) if rel else None
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    return Response(sync.peer_fernet(peer).encrypt(data), media_type=TOKEN)


@router.put("/blob/{content_hash}", status_code=status.HTTP_204_NO_CONTENT)
async def put_blob(content_hash: str, request: Request, db: AsyncSession = Depends(get_db, scope="function")) -> None:
    peer = await _blob_peer(request, db)
    data = sync.decrypt_with(peer, await request.body(), sync.REQUEST_TTL_SECONDS)
    if data is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Unknown device")
    rel = (await sync.blob_paths(db, peer, {content_hash})).get(content_hash)
    if rel is None or not sync.write_blob(rel, content_hash, data):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Unexpected file")


def create_host_app() -> FastAPI:
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    app.include_router(router)

    @app.exception_handler(Exception)
    async def _hide_errors(request: Request, exc: Exception):  # noqa: ARG001
        return JSONResponse({"detail": "Sync failed on this device"}, status_code=500)

    return app
