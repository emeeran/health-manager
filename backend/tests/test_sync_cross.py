"""Two real devices syncing (docs/SYNC.md): Python ⇄ Python and, when the
Rust server is built, Python ⇄ Rust — over the network and by sync file.

Each device is a separate server process with its own data dir and
ENCRYPTION_KEY, exactly as a desktop and a phone would be.
"""

import base64
import os
import secrets
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

BACKEND = Path(__file__).resolve().parents[1]
RUST = os.environ.get("HM_PARITY_SERVER") or str(BACKEND.parent / "server/target/release/hm-server")
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Device:
    def __init__(self, kind: str, workdir: Path, name: str):
        self.kind = kind
        data = workdir / "data"
        data.mkdir(parents=True)
        port, self.sync_port = _free_port(), _free_port()
        env = {
            **os.environ,
            "APP_ENV": "test",
            "SECRET_KEY": secrets.token_urlsafe(32),
            "ENCRYPTION_KEY": base64.urlsafe_b64encode(os.urandom(32)).decode(),
            "ALLOW_REGISTRATION": "true",
            "DATABASE_URL": f"sqlite+aiosqlite:///{data}/health.db",
            "STORAGE_PATH": str(data / "attachments"),
            "RUN_SCHEDULER": "false",
            "SYNC_LISTEN": "true",
            "SYNC_PORT": str(self.sync_port),
            "SYNC_ADVERTISE_URLS": f"http://127.0.0.1:{self.sync_port}",
            "HM_PORT": str(port),
            "RUST_LOG": "warn",
        }
        if kind == "python":
            cmd = [sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(port), "--log-level", "warning"]
            cwd = BACKEND
        else:
            cmd, cwd = [RUST], workdir
        self.proc = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.http = httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=60)
        deadline = time.monotonic() + 30
        while True:
            assert self.proc.poll() is None, f"{kind} server exited"
            try:
                if self.http.get("/api/v1/health/ready").status_code == 200:
                    break
            except httpx.TransportError:
                pass
            assert time.monotonic() < deadline, f"{kind} server did not start"
            time.sleep(0.1)
        r = self.http.post("/api/v1/auth/register", json={"username": "owner", "password": "TestPass1!"})
        assert r.status_code == 200, r.text
        self.put("/api/v1/sync/settings", {"device_name": name})

    def stop(self):
        self.http.close()
        self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()

    def _ok(self, r: httpx.Response):
        assert r.status_code < 300, f"{self.kind}: {r.request.method} {r.request.url} → {r.status_code} {r.text}"
        return r.json() if r.content and r.headers.get("content-type", "").startswith("application/json") else r

    def get(self, path):
        return self._ok(self.http.get(path))

    def post(self, path, body=None, **kw):
        return self._ok(self.http.post(path, json=body, **kw))

    def put(self, path, body):
        return self._ok(self.http.put(path, json=body))

    def patch(self, path, body):
        return self._ok(self.http.patch(path, json=body))

    def delete(self, path):
        return self._ok(self.http.delete(path))

    def members(self) -> dict[str, dict]:
        return {m["name"]: m for m in self.get("/api/v1/members")}

    def peer_id(self) -> str:
        (peer,) = self.get("/api/v1/sync/status")["peers"]
        return peer["id"]


def _pairs():
    """(device that shows the code, device that scans it)."""
    yield "python", "python"
    if Path(RUST).is_file():
        yield "python", "rust"
        yield "rust", "python"


@pytest.fixture(params=list(_pairs()), ids=lambda p: "-".join(p))
def devices(request, tmp_path):
    started = []
    shows, scans = request.param
    try:
        desktop = Device(shows, tmp_path / "desktop", "Desktop")
        started.append(desktop)
        phone = Device(scans, tmp_path / "phone", "Phone")
        started.append(phone)
        yield desktop, phone
    finally:
        for d in started:
            d.stop()


def test_network_and_file_sync(devices):
    desktop, phone = devices

    # Desktop data before pairing: a member with a record, file and medication.
    asha = desktop.post("/api/v1/members", {"name": "Asha", "medical_history": "asthma"})
    rec = desktop.post(
        f"/api/v1/members/{asha['id']}/records", {"record_type": "lab_test", "record_date": "2026-01-02"}
    )
    up = desktop.http.post(
        f"/api/v1/members/{asha['id']}/records/{rec['id']}/attachments",
        files={"files": ("scan.png", PNG, "image/png")},
    )
    assert up.status_code in (200, 201), up.text
    desktop.post(f"/api/v1/members/{asha['id']}/medications", {"medicine": "Salbutamol", "dosage": "100mcg"})

    # Pair: phone scans the desktop's code; the hello completes both sides.
    code = desktop.post("/api/v1/sync/pairing")["code"]
    added = phone.post("/api/v1/sync/peers", {"code": code})
    assert added["reachable"] is True and added["peer"]["name"] == "Desktop"
    (dpeer,) = desktop.get("/api/v1/sync/status")["peers"]
    assert dpeer["paired"] and dpeer["name"] == "Phone"

    # 1. phone ← desktop over the network.
    out = phone.post(f"/api/v1/sync/peers/{phone.peer_id()}/sync")
    assert out["received"]["rows"] >= 4 and out["received"]["blobs"] == 1, out
    got = phone.members()["Asha"]
    assert got["id"] == asha["id"] and got["medical_history"] == "asthma"
    (prec,) = _items(phone.get(f"/api/v1/members/{asha['id']}/records"))
    meds = phone.get(f"/api/v1/members/{asha['id']}/medications")
    assert [m["medicine"] for m in meds] == ["Salbutamol"]
    (att,) = phone.get(f"/api/v1/members/{asha['id']}/records/{prec['id']}")["attachments"]
    blob = phone.http.get(f"/api/v1/attachments/{att['id']}/download")
    assert blob.status_code == 200 and blob.content == PNG

    # Nothing new: a second sync applies nothing (rows inside the 5 s
    # overlap are re-sent and skipped as not newer).
    again = phone.post(f"/api/v1/sync/peers/{phone.peer_id()}/sync")
    assert again["received"]["rows"] == 0 and again["received"]["blobs"] == 0, again

    # 2. Edits on the phone, then the desktop pulls (its own sync button).
    phone.patch(f"/api/v1/members/{asha['id']}", {"name": "Asha K"})
    ravi = phone.post("/api/v1/members", {"name": "Ravi"})
    out = desktop.post(f"/api/v1/sync/peers/{desktop.peer_id()}/sync")
    assert out["received"]["rows"] == 2, out
    assert set(desktop.members()) == {"Asha K", "Ravi"}

    # 3. Both edit the same row: the later edit wins on both.
    desktop.patch(f"/api/v1/members/{ravi['id']}", {"name": "Ravi (desktop)"})
    time.sleep(0.05)
    phone.patch(f"/api/v1/members/{ravi['id']}", {"name": "Ravi (phone)"})
    desktop.post(f"/api/v1/sync/peers/{desktop.peer_id()}/sync")
    assert "Ravi (phone)" in desktop.members() and "Ravi (phone)" in phone.members()

    # 4. Deletes travel and don't come back.
    phone.delete(f"/api/v1/members/{ravi['id']}")
    phone.post(f"/api/v1/sync/peers/{phone.peer_id()}/sync")
    assert set(desktop.members()) == {"Asha K"}
    desktop.post(f"/api/v1/sync/peers/{desktop.peer_id()}/sync")
    assert set(phone.members()) == {"Asha K"}

    # 5. Sync file, both directions.
    desktop.post("/api/v1/members", {"name": "From file"})
    f = desktop.http.get(f"/api/v1/sync/peers/{desktop.peer_id()}/file")
    assert f.status_code == 200
    out = phone.post("/api/v1/sync/import", files={"file": ("d.hmsync", f.content)})
    assert out["received"]["rows"] >= 1 and out["peer"]["name"] == "Desktop", out
    assert "From file" in phone.members()
    phone.post("/api/v1/members", {"name": "Back by file"})
    f = phone.http.get(f"/api/v1/sync/peers/{phone.peer_id()}/file")
    desktop.post("/api/v1/sync/import", files={"file": ("p.hmsync", f.content)})
    assert set(desktop.members()) == set(phone.members()) == {"Asha K", "From file", "Back by file"}


def test_file_only_pairing(devices):
    """No shared Wi-Fi: the first sync file completes the pairing."""
    desktop, phone = devices
    desktop.post("/api/v1/members", {"name": "Asha"})
    code = desktop.post("/api/v1/sync/pairing")["code"]
    # The phone can't reach the desktop (wrong address in the code)...
    phone_peer = phone.post("/api/v1/sync/peers", {"code": _without_urls(code)})
    assert phone_peer["reachable"] is False
    # ...so the desktop's peer is still pending until a file arrives.
    assert desktop.get("/api/v1/sync/status")["peers"][0]["paired"] is False
    f = phone.http.get(f"/api/v1/sync/peers/{phone.peer_id()}/file")
    phone.post("/api/v1/members", {"name": "Not in the file"})
    out = desktop.post("/api/v1/sync/import", files={"file": ("p.hmsync", f.content)})
    assert out["peer"]["name"] == "Phone" and out["peer"]["paired"] is True
    f = desktop.http.get(f"/api/v1/sync/peers/{desktop.peer_id()}/file")
    phone.post("/api/v1/sync/import", files={"file": ("d.hmsync", f.content)})
    assert "Asha" in phone.members()
    assert set(desktop.members()) == {"Asha"}


def _without_urls(code: str) -> str:
    import json

    raw = code.removeprefix("hmsync1:")
    data = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
    data["urls"] = []
    return "hmsync1:" + base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


def _items(body):
    return body["items"] if isinstance(body, dict) else body
