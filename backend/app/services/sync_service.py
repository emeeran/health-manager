"""Device sync engine (docs/SYNC.md): changesets, merge, pairing, transport.

Changes are tracked in SQL (``sync_updated_at`` + triggers, see
``app/core/sync_schema.py``); this module reads and applies them with raw
SQL so every synced table is handled the same way. Encrypted columns travel
decrypted inside a Fernet envelope under the pair's sync key and are
re-encrypted with this device's key on arrival.
"""

import asyncio
import base64
import binascii
import hashlib
import io
import json
import re
import socket
import tarfile
import uuid
from collections.abc import Collection
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import httpx
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select, text
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import Base
from app.core.encryption import decrypt_bytes, decrypt_secret, encrypt_bytes, encrypt_secret
from app.core.storage import storage_root
from app.core.sync_schema import NOW, SYNCED_TABLES
from app.models import SyncMeta, SyncPeer
from app.models.types import EncryptedText

FORMAT = 1
CODE_PREFIX = "hmsync1:"
MARGIN = timedelta(seconds=5)
# No Fernet TTL on sync messages: it also rejects tokens >60 s "in the
# future", which would break sync between devices whose clocks differ by a
# minute. Replays gain nothing — replies are sealed to the pair key and
# re-applying a changeset is a no-op (docs/SYNC.md).
REQUEST_TTL_SECONDS = None
FILE_PATH_RE = re.compile(r"files/[0-9a-f]{2}/([0-9a-f]{64})\.[a-z0-9]+")

_MEMBERS = "SELECT id FROM family_members WHERE household_id = :hh"
SCOPE = {
    "family_members": "household_id = :hh",
    "providers": "household_id = :hh",
    "attachments": f"record_id IN (SELECT id FROM health_records WHERE member_id IN ({_MEMBERS}))",
}
HOUSEHOLD_TABLES = ("family_members", "providers")


class SyncError(Exception):
    """A sync failure to show the user (HTTP 400/502 at the router)."""


def _encrypted_columns() -> dict[str, set[str]]:
    import app.models  # noqa: F401  (register tables)

    return {
        t: {c.name for c in Base.metadata.tables[t].columns if isinstance(c.type, EncryptedText)}
        for t in SYNCED_TABLES
    }


ENCRYPTED = _encrypted_columns()


def minus_margin(ts: str) -> str:
    dt = datetime.fromisoformat(ts) - MARGIN
    return dt.strftime("%Y-%m-%d %H:%M:%S.") + f"{dt.microsecond // 1000:03d}"


def _later(a: str | None, b: str | None) -> str | None:
    if a is None:
        return b
    if b is None:
        return a
    return max(a, b)


# ── device identity ────────────────────────────────────────────────────


async def _meta(db: AsyncSession, key: str) -> str | None:
    row = await db.get(SyncMeta, key)
    return row.value if row else None


async def _set_meta(db: AsyncSession, key: str, value: str | None) -> None:
    row = await db.get(SyncMeta, key)
    if row is None:
        db.add(SyncMeta(key=key, value=value))
    else:
        row.value = value
    await db.flush()


async def device_id(db: AsyncSession) -> str:
    value = await _meta(db, "device_id")
    if not value:
        value = uuid.uuid4().hex
        await _set_meta(db, "device_id", value)
    return value


async def device_name(db: AsyncSession) -> str:
    return await _meta(db, "device_name") or default_device_name()


def default_device_name() -> str:
    return (socket.gethostname() or "Desktop")[:100]


async def set_device_name(db: AsyncSession, name: str) -> None:
    await _set_meta(db, "device_name", name)


async def lan_enabled(db: AsyncSession) -> bool:
    return (await _meta(db, "lan_enabled")) == "1"


async def set_lan_enabled(db: AsyncSession, on: bool) -> None:
    await _set_meta(db, "lan_enabled", "1" if on else "0")


def lan_addresses() -> list[str]:
    from app.services.sync_discovery import lan_addresses as _lan

    return _lan()


def listener_urls(port: int) -> list[str]:
    advertised = get_settings().SYNC_ADVERTISE_URLS
    if advertised:
        return [u.strip().rstrip("/") for u in advertised.split(",") if u.strip()]
    return [f"http://{ip}:{port}" for ip in lan_addresses()]


# ── pairing codes ──────────────────────────────────────────────────────


def make_code(device: str, name: str, key: str, urls: list[str]) -> str:
    payload = json.dumps(
        {"device_id": device, "name": name, "key": key, "urls": urls}, separators=(",", ":")
    )
    return CODE_PREFIX + base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def parse_code(code: str) -> dict:
    code = "".join(code.split())
    if not code.startswith(CODE_PREFIX):
        raise SyncError("Not a Health Manager pairing code")
    raw = code[len(CODE_PREFIX) :]
    try:
        data = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        Fernet(data["key"].encode())
    except (ValueError, KeyError, TypeError, binascii.Error) as exc:
        raise SyncError("The pairing code is damaged — copy or scan it again") from exc
    device, name, urls = data.get("device_id"), data.get("name"), data.get("urls") or []
    if not isinstance(device, str) or not re.fullmatch(r"[0-9a-f]{32}", device):
        raise SyncError("The pairing code is damaged — copy or scan it again")
    if not isinstance(urls, list) or not all(isinstance(u, str) for u in urls):
        raise SyncError("The pairing code is damaged — copy or scan it again")
    return {
        "device_id": device,
        "name": (name if isinstance(name, str) and name else "Device")[:100],
        "key": data["key"],
        "urls": [u for u in urls if re.fullmatch(r"https?://[^\s/]+(:\d+)?", u)][:8],
    }


def new_sync_key() -> str:
    return Fernet.generate_key().decode()


def peer_fernet(peer: SyncPeer) -> Fernet:
    return Fernet(peer.sync_key.encode())


def peer_urls(peer: SyncPeer) -> list[str]:
    try:
        urls = json.loads(peer.urls or "[]")
    except ValueError:
        return []
    return [u for u in urls if isinstance(u, str)]


# ── changesets ─────────────────────────────────────────────────────────


async def db_now(db: AsyncSession) -> str:
    return str(await db.scalar(text(f"SELECT {NOW}")))


async def _columns(db: AsyncSession, table: str) -> list[str]:
    return [r[1] for r in (await db.execute(text(f"PRAGMA table_info({table})"))).all()]


async def export_changes(
    db: AsyncSession, peer: SyncPeer, exclude: dict[str, set[str]] | None = None
) -> dict:
    """This device's changes for ``peer`` since its last acknowledgement."""
    generated_at = await db_now(db)
    since = minus_margin(peer.sent_ack) if peer.sent_ack else None
    params = {"hh": peer.household_id.hex, "since": since}
    rows: dict[str, list[dict]] = {}
    for table in SYNCED_TABLES:
        where = SCOPE.get(table, f"member_id IN ({_MEMBERS})")
        if since:
            where += " AND sync_updated_at > :since"
        result = await db.execute(text(f"SELECT * FROM {table} WHERE {where}"), params)
        skip = (exclude or {}).get(table, set())
        out = []
        for row in result.mappings():
            if row["id"] in skip:
                continue
            item = dict(row)
            for col in ENCRYPTED[table]:
                if item.get(col):
                    item[col] = decrypt_secret(item[col])
            out.append(item)
        if out:
            rows[table] = out
    tomb_sql = "SELECT table_name, row_id, deleted_at FROM sync_tombstones"
    if since:
        tomb_sql += " WHERE deleted_at > :since"
    tombstones = [
        {"table": t, "row_id": r, "deleted_at": d}
        for t, r, d in (await db.execute(text(tomb_sql), params)).all()
        if t in SYNCED_TABLES
    ]
    return {
        "format": FORMAT,
        "from_device": await device_id(db),
        "from_name": await device_name(db),
        "generated_at": generated_at,
        "ack": peer.recv_mark,
        "rows": rows,
        "tombstones": tombstones,
    }


def changeset_size(cs: dict) -> tuple[int, int]:
    return sum(len(v) for v in cs.get("rows", {}).values()), len(cs.get("tombstones", []))


async def apply_changes(db: AsyncSession, peer: SyncPeer, cs: dict) -> dict:
    """Merge a peer's changeset (last writer wins). Does not commit.

    Returns counts, the ids applied per table (to keep them out of the
    reply) and attachment files whose rows were deleted (for GC)."""
    if not isinstance(cs, dict) or cs.get("format") != FORMAT:
        raise SyncError("Unsupported sync data — update the app on both devices")
    if peer.device_id and cs.get("from_device") != peer.device_id:
        raise SyncError("Sync data came from a different device")
    hh = peer.household_id.hex
    applied, removed, skipped = 0, 0, 0
    applied_ids: dict[str, set[str]] = {}
    gc_files: list[tuple[str, str]] = []
    rows = cs.get("rows") or {}
    for table in SYNCED_TABLES:
        incoming = rows.get(table) or []
        if not incoming:
            continue
        local_cols = set(await _columns(db, table))
        for row in incoming:
            rid, ts = (row.get("id"), row.get("sync_updated_at")) if isinstance(row, dict) else (None, None)
            if not isinstance(rid, str) or not isinstance(ts, str):
                skipped += 1
                continue
            local_ts = (
                await db.execute(text(f"SELECT sync_updated_at FROM {table} WHERE id = :id"), {"id": rid})
            ).first()
            if local_ts is not None and local_ts[0] is not None and local_ts[0] >= ts:
                skipped += 1
                continue
            tomb = await db.scalar(
                text("SELECT deleted_at FROM sync_tombstones WHERE table_name = :t AND row_id = :id"),
                {"t": table, "id": rid},
            )
            if tomb is not None and tomb >= ts:
                skipped += 1
                continue
            values = {c: v for c, v in row.items() if c in local_cols}
            if table in HOUSEHOLD_TABLES:
                values["household_id"] = hh
            for col in ENCRYPTED[table]:
                if values.get(col):
                    values[col] = encrypt_secret(str(values[col]))
            cols = list(values)
            names = {f"p{i}": values[c] for i, c in enumerate(cols)}
            sql = (
                f"INSERT OR IGNORE INTO {table} ({', '.join(cols)}) "
                f"VALUES ({', '.join(':p' + str(i) for i in range(len(cols)))}) "
                f"ON CONFLICT(id) DO UPDATE SET "
                + ", ".join(f"{c} = excluded.{c}" for c in cols if c != "id")
            )
            result = cast(CursorResult[Any], await db.execute(text(sql), names))
            if result.rowcount == 0:  # another unique key already holds it
                skipped += 1
                continue
            if tomb is not None:
                await db.execute(
                    text("DELETE FROM sync_tombstones WHERE table_name = :t AND row_id = :id"),
                    {"t": table, "id": rid},
                )
            applied += 1
            applied_ids.setdefault(table, set()).add(rid)
    for tb in cs.get("tombstones") or []:
        fields = tb if isinstance(tb, dict) else {}
        t_name, t_id, t_at = fields.get("table"), fields.get("row_id"), fields.get("deleted_at")
        if t_name not in SYNCED_TABLES or not isinstance(t_id, str) or not isinstance(t_at, str):
            skipped += 1
            continue
        extra = ", content_hash, file_path" if t_name == "attachments" else ""
        local = (
            await db.execute(text(f"SELECT sync_updated_at{extra} FROM {t_name} WHERE id = :id"), {"id": t_id})
        ).first()
        if local is not None and local[0] is not None and local[0] > t_at:
            skipped += 1
            continue
        if local is not None:
            if t_name == "attachments":
                gc_files.append((local[1], local[2]))
            await db.execute(text(f"DELETE FROM {t_name} WHERE id = :id"), {"id": t_id})
            removed += 1
            set_clause = "deleted_at = excluded.deleted_at"
        else:
            set_clause = "deleted_at = max(deleted_at, excluded.deleted_at)"
        await db.execute(
            text(
                "INSERT INTO sync_tombstones (table_name, row_id, deleted_at) VALUES (:t, :id, :at) "
                f"ON CONFLICT(table_name, row_id) DO UPDATE SET {set_clause}"
            ),
            {"t": t_name, "id": t_id, "at": t_at},
        )
    generated = cs.get("generated_at")
    if isinstance(generated, str):
        peer.recv_mark = _later(peer.recv_mark, generated)
    ack = cs.get("ack")
    if isinstance(ack, str):
        peer.sent_ack = _later(peer.sent_ack, ack)
    await db.flush()
    return {
        "rows": applied,
        "tombstones": removed,
        "skipped": skipped,
        "applied_ids": applied_ids,
        "gc_files": gc_files,
    }


# ── attachment files ───────────────────────────────────────────────────


async def blob_paths(
    db: AsyncSession, peer: SyncPeer, hashes: Collection[str] | None = None
) -> dict[str, str]:
    """content_hash → file_path for the paired household's attachments."""
    rows = await db.execute(
        text(f"SELECT DISTINCT content_hash, file_path FROM attachments WHERE {SCOPE['attachments']}"),
        {"hh": peer.household_id.hex},
    )
    out = {}
    for h, path in rows.all():
        m = FILE_PATH_RE.fullmatch(path or "")
        if m and m.group(1) == h and (hashes is None or h in hashes):
            out[h] = path
    return out


async def missing_blobs(db: AsyncSession, peer: SyncPeer) -> list[str]:
    root = storage_root()
    return sorted(h for h, p in (await blob_paths(db, peer)).items() if not (root / p).is_file())


def read_blob(rel_path: str) -> bytes | None:
    path = storage_root() / rel_path
    if not path.is_file():
        return None
    return decrypt_bytes(path.read_bytes())


def write_blob(rel_path: str, content_hash: str, data: bytes) -> bool:
    """Store a received file (re-encrypted with this device's key)."""
    if hashlib.sha256(data).hexdigest() != content_hash:
        return False
    dest = storage_root() / rel_path
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".tmp")
        tmp.write_bytes(encrypt_bytes(data))
        tmp.replace(dest)
    return True


# ── peers ──────────────────────────────────────────────────────────────


async def peers(db: AsyncSession) -> list[SyncPeer]:
    return list(await db.scalars(select(SyncPeer).order_by(SyncPeer.created_at, SyncPeer.name)))


def peer_json(peer: SyncPeer) -> dict:
    def iso(dt):
        if dt is None:
            return None
        return dt.replace(tzinfo=UTC).isoformat().replace("+00:00", "Z")

    return {
        "id": str(peer.id),
        "device_id": peer.device_id,
        "name": peer.name,
        "paired": peer.device_id is not None,
        "urls": peer_urls(peer),
        "last_sync_at": iso(peer.last_sync_at),
        "last_error": peer.last_error,
        "created_at": iso(peer.created_at),
    }


async def find_peer_by_device(db: AsyncSession, device: str) -> SyncPeer | None:
    return await db.scalar(select(SyncPeer).where(SyncPeer.device_id == device))


def decrypt_with(peer: SyncPeer, token: bytes, ttl: int | None = None) -> bytes | None:
    try:
        return peer_fernet(peer).decrypt(token, ttl=ttl)
    except (InvalidToken, ValueError):
        return None


async def identify(db: AsyncSession, token: bytes, device: str | None, ttl: int | None) -> tuple[SyncPeer, bytes]:
    """The peer whose key opens ``token``: by device id, else any pending one."""
    if device:
        peer = await find_peer_by_device(db, device)
        if peer is not None:
            plain = decrypt_with(peer, token, ttl)
            if plain is not None:
                return peer, plain
    for peer in await peers(db):
        if peer.device_id is None or not device:
            plain = decrypt_with(peer, token, ttl)
            if plain is not None:
                return peer, plain
    raise SyncError("This sync data is not from a paired device")


def complete_pairing(peer: SyncPeer, device: str, name: str | None, urls: list[str] | None) -> None:
    if peer.device_id is None:
        peer.device_id = device
    if name:
        peer.name = name[:100]
    if urls:
        peer.urls = json.dumps(urls)


def now_utc() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


# ── network client ─────────────────────────────────────────────────────


async def network_sync(
    db: AsyncSession, peer: SyncPeer, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[dict, list[tuple[str, str]]]:
    """One exchange with the peer's listener plus file transfers.

    Commits the merge before the file transfers. Returns the summary and
    attachment files to GC once the caller commits."""
    urls = peer_urls(peer)
    if peer.device_id is None:
        raise SyncError("Pairing with this device isn't finished yet — import a sync file from it first")
    me = await device_id(db)
    fernet = peer_fernet(peer)
    cs = await export_changes(db, peer)
    sent_rows, sent_tombs = changeset_size(cs)
    body = fernet.encrypt(json.dumps(cs).encode())
    headers = {"X-Sync-Device": me, "Content-Type": "application/octet-stream"}
    timeout = httpx.Timeout(300.0, connect=5.0)
    last_exc: Exception | None = None
    async with httpx.AsyncClient(timeout=timeout, transport=transport) as client:
        resp, base = None, ""
        tried: list[str] = []
        for attempt in range(2):
            if attempt == 1:
                # Addresses change (DHCP): look the device up on the network.
                from app.services.sync_discovery import search

                found = [d["url"] for d in await search(exclude=me) if d["device_id"] == peer.device_id]
                urls = [u for u in found if u not in tried]
            for base in urls:
                tried.append(base)
                try:
                    resp = await client.post(f"{base}/sync/v1/exchange", content=body, headers=headers)
                except httpx.HTTPError as exc:
                    last_exc = exc
                    continue
                if resp.status_code != 200:
                    raise SyncError(_remote_error(resp))
                break
            if resp is not None:
                break
        if resp is None:
            raise SyncError(
                f"{peer.name} isn't reachable. Open the app on it, on the same Wi-Fi, and try again."
            ) from last_exc
        urls = tried
        try:
            reply = json.loads(fernet.decrypt(resp.content, ttl=REQUEST_TTL_SECONDS))
        except (InvalidToken, ValueError) as exc:
            raise SyncError("The other device answered with data this pairing cannot read") from exc
        result = await apply_changes(db, peer, reply.get("changeset"))
        # Commit before moving files: holding SQLite's write lock through
        # the transfers would block the rest of the app.
        await db.commit()
        sent_blobs = received_blobs = 0
        need = reply.get("need_blobs") or []
        for h, rel in (await blob_paths(db, peer, set(need) if need else set())).items():
            data = read_blob(rel)
            if data is None:
                continue
            r = await client.put(f"{base}/sync/v1/blob/{h}", content=fernet.encrypt(data), headers=headers)
            if r.status_code == 204:
                sent_blobs += 1
        missing = set(await missing_blobs(db, peer))
        for h, rel in (await blob_paths(db, peer, missing)).items():
            r = await client.get(f"{base}/sync/v1/blob/{h}", headers=headers)
            if r.status_code != 200:
                continue
            try:
                data = fernet.decrypt(r.content, ttl=REQUEST_TTL_SECONDS)
            except InvalidToken:
                continue
            if write_blob(rel, h, data):
                received_blobs += 1
    known = peer_urls(peer)
    if known[:1] != [base]:  # remember the address that worked first
        peer.urls = json.dumps([base] + [u for u in known if u != base][:7])
    peer.last_sync_at = now_utc()
    peer.last_error = None
    await db.flush()
    return summary(sent_rows, sent_tombs, sent_blobs, result, received_blobs), result["gc_files"]


# One sync at a time on this device (button, timer and pairing share it).
SYNC_LOCK = asyncio.Lock()


async def sync_peer(peer_id: uuid.UUID) -> dict:
    """Network-sync one peer in its own session; records the outcome on the
    peer. Raises SyncError (message already stored as ``last_error``)."""
    from app.core.database import SessionLocal
    from app.services.delete_cleanup import gc_unreferenced_files

    async with SYNC_LOCK, SessionLocal() as db:
        peer = await db.get(SyncPeer, peer_id)
        if peer is None:
            raise SyncError("Device not found")
        try:
            out, gc_files = await network_sync(db, peer)
        except SyncError as exc:
            await db.rollback()
            peer = await db.get(SyncPeer, peer_id)
            if peer is not None:
                peer.last_error = str(exc)
                await db.commit()
            raise
        await db.commit()
        await gc_unreferenced_files(db, gc_files)
        return out


def _remote_error(resp: httpx.Response) -> str:
    try:
        detail = resp.json().get("detail")
    except ValueError:
        detail = None
    return f"The other device refused the sync: {detail or resp.status_code}"


def summary(sent_rows: int, sent_tombs: int, sent_blobs: int, result: dict, received_blobs: int) -> dict:
    return {
        "sent": {"rows": sent_rows, "tombstones": sent_tombs, "blobs": sent_blobs},
        "received": {"rows": result["rows"], "tombstones": result["tombstones"], "blobs": received_blobs},
        "skipped": result["skipped"],
        "at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
    }


# ── sync files ─────────────────────────────────────────────────────────


def _tar_add(tar: tarfile.TarFile, name: str, data: bytes) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mode = 0o600
    tar.addfile(info, io.BytesIO(data))


async def write_sync_file(db: AsyncSession, peer: SyncPeer, dest: Path) -> dict:
    """Write this device's changes for ``peer`` (and their files) to ``dest``."""
    fernet = peer_fernet(peer)
    cs = await export_changes(db, peer)
    rows, tombs = changeset_size(cs)
    hashes = {r["content_hash"] for r in cs["rows"].get("attachments", []) if r.get("content_hash")}
    blobs = 0
    with tarfile.open(dest, "w", format=tarfile.PAX_FORMAT) as tar:
        _tar_add(tar, "changeset.json.fernet", fernet.encrypt(json.dumps(cs).encode()))
        for h, rel in (await blob_paths(db, peer, hashes)).items():
            data = read_blob(rel)
            if data is not None:
                _tar_add(tar, f"blobs/{h}.fernet", fernet.encrypt(data))
                blobs += 1
    return {"rows": rows, "tombstones": tombs, "blobs": blobs}


async def import_sync_file(db: AsyncSession, path: Path) -> tuple[SyncPeer, dict]:
    """Apply a sync file from any paired (or pending) device. Does not commit."""
    try:
        tar = tarfile.open(path, "r:")
    except tarfile.TarError as exc:
        raise SyncError("Not a Health Manager sync file") from exc
    with tar:
        try:
            member = tar.getmember("changeset.json.fernet")
        except KeyError as exc:
            raise SyncError("Not a Health Manager sync file") from exc
        token = tar.extractfile(member).read()  # type: ignore[union-attr]
        peer, plain = await identify(db, token, None, None)
        try:
            cs = json.loads(plain)
        except ValueError as exc:
            raise SyncError("The sync file is damaged") from exc
        sender = cs.get("from_device") if isinstance(cs, dict) else None
        if not isinstance(sender, str) or not re.fullmatch(r"[0-9a-f]{32}", sender):
            raise SyncError("The sync file is damaged")
        if sender == await device_id(db):
            raise SyncError("This sync file was made on this device — import it on the other one")
        complete_pairing(peer, sender, cs.get("from_name"), None)
        result = await apply_changes(db, peer, cs)
        fernet = peer_fernet(peer)
        wanted = await blob_paths(db, peer, set(await missing_blobs(db, peer)))
        received = 0
        for m in tar.getmembers():
            match = re.fullmatch(r"blobs/([0-9a-f]{64})\.fernet", m.name)
            if not match or match.group(1) not in wanted or not m.isfile():
                continue
            try:
                data = fernet.decrypt(tar.extractfile(m).read())  # type: ignore[union-attr]
            except InvalidToken:
                continue
            if write_blob(wanted[match.group(1)], match.group(1), data):
                received += 1
    peer.last_sync_at = now_utc()
    peer.last_error = None
    await db.flush()
    result["blobs"] = received
    return peer, result


def export_dirs() -> list[Path]:
    configured = get_settings().SYNC_EXPORT_DIR
    dirs = [Path(configured)] if configured else []
    return [*dirs, Path.home() / "Downloads", Path("data") / "sync-exports"]


async def save_sync_file(db: AsyncSession, peer: SyncPeer) -> tuple[Path, dict]:
    """Write the sync file into the first writable export folder."""
    name = sync_file_name(peer, await device_name(db))
    for folder in export_dirs():
        try:
            folder.mkdir(parents=True, exist_ok=True)
            dest = folder / name
            counts = await write_sync_file(db, peer, dest)
            return dest.resolve(), counts
        except OSError:
            continue
    raise SyncError("No folder to save the sync file in is writable")


def sync_file_name(peer: SyncPeer, my_name: str) -> str:
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    safe = re.sub(r"[^A-Za-z0-9_-]+", "-", my_name).strip("-") or "device"
    return f"{safe}_to_{re.sub(r'[^A-Za-z0-9_-]+', '-', peer.name).strip('-') or 'device'}_{stamp}.hmsync"


def listener_port() -> int:
    return get_settings().SYNC_PORT
