"""Finding sync devices on the local network (docs/SYNC.md, "Discovery").

A device with Wi-Fi sync on answers UDP datagrams ``hmsync-discover-v1`` on
``SYNC_PORT`` with ``{"hmsync": 1, "device_id", "name", "port",
"pairing"}``. Searching broadcasts the query and collects answers for a
moment; the answer's source address plus ``port`` is the device's URL.
"""

import asyncio
import json
import re
import socket
import time
from collections.abc import Callable

from app.core.config import get_settings

MAGIC = b"hmsync-discover-v1"
DEVICE_RE = re.compile(r"[0-9a-f]{32}")
SEARCH_SECONDS = 1.2


def lan_addresses() -> list[str]:
    """This machine's non-loopback IPv4 addresses (best effort)."""
    found: list[str] = []
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))  # no packet is sent for UDP connect
        found.append(str(probe.getsockname()[0]))
    except OSError:
        pass
    finally:
        probe.close()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.append(str(info[4][0]))
    except OSError:
        pass
    return sorted({ip for ip in found if not ip.startswith("127.")})


def targets() -> list[tuple[str, int]]:
    """Where a search sends its query: SYNC_DISCOVERY_TARGETS, else the
    limited broadcast plus each LAN address's /24 broadcast."""
    settings = get_settings()
    configured = [t.strip() for t in settings.SYNC_DISCOVERY_TARGETS.split(",") if t.strip()]
    if configured:
        out = []
        for t in configured:
            host, _, port_text = t.rpartition(":")
            out.append((host, int(port_text)))
        return out
    port = settings.SYNC_PORT
    nets = {ip.rsplit(".", 1)[0] + ".255" for ip in lan_addresses()}
    return [("255.255.255.255", port), *[(n, port) for n in sorted(nets)]]


def parse_answer(data: bytes, ip: str) -> dict | None:
    try:
        msg = json.loads(data)
    except ValueError:
        return None
    if not isinstance(msg, dict) or msg.get("hmsync") != 1:
        return None
    device, name, port = msg.get("device_id"), msg.get("name"), msg.get("port")
    if not isinstance(device, str) or not DEVICE_RE.fullmatch(device):
        return None
    if not isinstance(port, int) or not 0 < port < 65536:
        return None
    return {
        "device_id": device,
        "name": (name if isinstance(name, str) and name else "Device")[:100],
        "url": f"http://{ip}:{port}",
        "pairing": msg.get("pairing") is True,
    }


def _search_blocking(seconds: float) -> list[dict]:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    found: dict[str, dict] = {}
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.bind(("0.0.0.0", 0))  # noqa: S104 — answers come back from the LAN
        for host, port in targets():
            try:
                sock.sendto(MAGIC, (host, port))
            except OSError:
                continue
        deadline = time.monotonic() + seconds
        while (left := deadline - time.monotonic()) > 0:
            sock.settimeout(left)
            try:
                data, (ip, _) = sock.recvfrom(4096)
            except (TimeoutError, OSError):
                break
            answer = parse_answer(data, ip)
            if answer:
                found.setdefault(answer["device_id"], answer)
    finally:
        sock.close()
    return list(found.values())


async def search(exclude: str | None = None, seconds: float = SEARCH_SECONDS) -> list[dict]:
    """Devices with Wi-Fi sync on that answered, sorted by name."""
    found = await asyncio.to_thread(_search_blocking, seconds)
    return sorted((d for d in found if d["device_id"] != exclude), key=lambda d: d["name"].lower())


class Responder(asyncio.DatagramProtocol):
    """Answers discovery queries; ``identity()`` gives the current answer."""

    def __init__(self, identity: Callable[[], dict | None]):
        self.identity = identity
        self.transport: asyncio.DatagramTransport | None = None

    def connection_made(self, transport):  # noqa: ANN001
        self.transport = transport

    def datagram_received(self, data: bytes, addr) -> None:  # noqa: ANN001
        if data.strip() != MAGIC or self.transport is None:
            return
        answer = self.identity()
        if answer is not None:
            self.transport.sendto(json.dumps({"hmsync": 1, **answer}).encode(), addr)
