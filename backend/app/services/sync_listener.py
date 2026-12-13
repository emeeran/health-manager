"""The LAN side of sync while Wi-Fi sync is on (docs/SYNC.md):

- a second uvicorn server on 0.0.0.0:SYNC_PORT serving only ``/sync/v1/*``
  (app/routers/sync_host.py);
- a UDP responder on the same port answering device searches;
- a timer syncing with every paired device each SYNC_INTERVAL_SECONDS.

Started from the lifespan and toggled by the sync settings endpoints.
"""

import asyncio
import contextlib
import logging
import socket

import uvicorn

from app.core.config import get_settings
from app.services import sync_pairing
from app.services.sync_discovery import Responder

logger = logging.getLogger(__name__)


class _Server(uvicorn.Server):
    # The main server owns signal handling.
    @contextlib.contextmanager
    def capture_signals(self):
        yield


_server: _Server | None = None
_task: asyncio.Task | None = None
_udp: asyncio.DatagramTransport | None = None
_timer: asyncio.Task | None = None
_error: str | None = None
_identity: dict[str, str] = {}


def running() -> bool:
    return _task is not None and not _task.done()


def last_error() -> str | None:
    return _error


def set_identity(device_id: str, name: str) -> None:
    """What the UDP responder answers with (kept current by the router)."""
    _identity.update(device_id=device_id, name=name)


def _answer() -> dict | None:
    if "device_id" not in _identity:
        return None
    return {**_identity, "port": get_settings().SYNC_PORT, "pairing": sync_pairing.active()}


async def _auto_sync(interval: int) -> None:
    from app.core.database import SessionLocal
    from app.services import sync_service as sync

    await asyncio.sleep(min(15, interval))
    while True:
        try:
            async with SessionLocal() as db:
                ids = [p.id for p in await sync.peers(db) if p.device_id]
            for pid in ids:
                with contextlib.suppress(sync.SyncError):
                    await sync.sync_peer(pid)
        except Exception:  # never let the timer die
            logger.exception("Automatic sync failed")
        await asyncio.sleep(interval)


async def start() -> None:
    global _server, _task, _error, _udp, _timer
    settings = get_settings()
    if not settings.SYNC_LISTEN or running():
        return
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind(("0.0.0.0", settings.SYNC_PORT))  # noqa: S104 — LAN sync by design
    except OSError as exc:
        sock.close()
        _error = f"Port {settings.SYNC_PORT} is in use: {exc.strerror}"
        logger.warning("Sync listener not started: %s", _error)
        return
    from app.routers.sync_host import create_host_app

    _error = None
    config = uvicorn.Config(create_host_app(), log_level="warning", lifespan="off", access_log=False)
    _server = _Server(config)
    _task = asyncio.create_task(_server.serve(sockets=[sock]))
    try:
        _udp, _ = await asyncio.get_running_loop().create_datagram_endpoint(
            lambda: Responder(_answer),
            local_addr=("0.0.0.0", settings.SYNC_PORT),  # noqa: S104
        )
    except OSError as exc:  # search still works from the other side
        logger.warning("Sync discovery responder not started: %s", exc)
    if settings.SYNC_INTERVAL_SECONDS > 0:
        _timer = asyncio.create_task(_auto_sync(settings.SYNC_INTERVAL_SECONDS))
    logger.info("Sync listener on port %s", settings.SYNC_PORT)


async def stop() -> None:
    global _server, _task, _udp, _timer
    if _timer is not None:
        _timer.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await _timer
    if _udp is not None:
        _udp.close()
    if _server is not None and _task is not None:
        _server.should_exit = True
        with contextlib.suppress(Exception):
            await asyncio.wait_for(_task, timeout=5)
    _server, _task, _udp, _timer = None, None, None, None
