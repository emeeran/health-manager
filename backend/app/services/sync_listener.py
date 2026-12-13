"""The LAN sync listener: a second uvicorn server on 0.0.0.0:SYNC_PORT
serving only ``/sync/v1/*`` (app/routers/sync_host.py). Runs while Wi-Fi
sync is on; started from the lifespan and toggled by PUT /sync/settings.
"""

import asyncio
import contextlib
import logging
import socket

import uvicorn

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class _Server(uvicorn.Server):
    # The main server owns signal handling.
    @contextlib.contextmanager
    def capture_signals(self):
        yield


_server: _Server | None = None
_task: asyncio.Task | None = None
_error: str | None = None


def running() -> bool:
    return _task is not None and not _task.done()


def last_error() -> str | None:
    return _error


async def start() -> None:
    global _server, _task, _error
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
    logger.info("Sync listener on port %s", settings.SYNC_PORT)


async def stop() -> None:
    global _server, _task
    if _server is not None and _task is not None:
        _server.should_exit = True
        with contextlib.suppress(Exception):
            await asyncio.wait_for(_task, timeout=5)
    _server, _task = None, None
