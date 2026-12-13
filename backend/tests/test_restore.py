"""In-process restore, applied at startup before migrations."""

import io
import json
import sqlite3
import tarfile

import pytest
from cryptography.fernet import Fernet

from app.core.encryption import encrypt_bytes
from app.services import backup_service

ARCHIVE = "backup_20260101_000000.tar.gz.enc"


def _make_db(path, marker: str) -> None:
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE marker (v TEXT)")
    conn.execute("INSERT INTO marker VALUES (?)", (marker,))
    conn.commit()
    conn.close()


def _marker(path) -> str:
    conn = sqlite3.connect(path)
    try:
        return conn.execute("SELECT v FROM marker").fetchone()[0]
    finally:
        conn.close()


def _archive(tmp_path, *, db_bytes: bytes | None = None, attachment: bytes | None) -> bytes:
    if db_bytes is None:
        new_db = tmp_path / "new.db"
        _make_db(new_db, "new")
        db_bytes = new_db.read_bytes()
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        info = tarfile.TarInfo("health.db")
        info.size = len(db_bytes)
        tar.addfile(info, io.BytesIO(db_bytes))
        if attachment is not None:
            info = tarfile.TarInfo("attachments/files/ab/abc.pdf")
            info.size = len(attachment)
            tar.addfile(info, io.BytesIO(attachment))
    return encrypt_bytes(buf.getvalue())


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    """A self-contained live data dir: health.db 'old' + one attachment."""
    data = tmp_path / "data"
    backups = data / "backups"
    backups.mkdir(parents=True)
    live_db = data / "health.db"
    _make_db(live_db, "old")
    att = data / "attachments" / "files" / "ab"
    att.mkdir(parents=True)
    (att / "old.pdf").write_bytes(b"old-attachment")

    monkeypatch.setattr(backup_service, "BACKUPS_DIR", backups)
    monkeypatch.setattr(backup_service, "RESTORE_REQUEST", data / ".restore-request")
    monkeypatch.setattr(backup_service, "RESTORE_RESULT", data / ".restore-result")
    monkeypatch.setattr(backup_service, "_sqlite_path", lambda: str(live_db))
    monkeypatch.setattr(backup_service, "storage_root", lambda: data / "attachments")
    return data


def test_no_request_is_a_no_op(data_dir):
    assert backup_service.apply_pending_restore() is None
    assert _marker(data_dir / "health.db") == "old"


def test_restore_swaps_db_and_attachments_and_keeps_safety_copy(data_dir, tmp_path):
    (data_dir / "backups" / ARCHIVE).write_bytes(_archive(tmp_path, attachment=b"restored"))
    backup_service.request_restore(ARCHIVE)
    assert backup_service.pending_restore() == ARCHIVE

    result = backup_service.apply_pending_restore()

    assert result["status"] == "ok" and result["filename"] == ARCHIVE
    assert _marker(data_dir / "health.db") == "new"
    files = data_dir / "attachments" / "files" / "ab"
    assert (files / "abc.pdf").read_bytes() == b"restored"
    assert not (files / "old.pdf").exists()
    safety = list((data_dir / "backups").glob("backup_prerestore_*.db"))
    assert len(safety) == 1 and _marker(safety[0]) == "old"
    assert backup_service.pending_restore() is None
    assert backup_service.last_restore_result()["status"] == "ok"
    # No staging or swap leftovers.
    assert not [p for p in data_dir.iterdir() if p.name.startswith(".restore-staging")]
    assert not [p for p in data_dir.iterdir() if p.name.startswith(".attachments-prerestore")]


@pytest.mark.parametrize(
    "archive_bytes",
    [
        pytest.param(lambda tmp: b"not a fernet token", id="undecryptable"),
        pytest.param(
            lambda tmp: Fernet(Fernet.generate_key()).encrypt(b"other key"), id="other-key"
        ),
        pytest.param(
            lambda tmp: _archive(
                tmp, db_bytes=b"SQLite format 3\x00" + b"\x00" * 200, attachment=None
            ),
            id="corrupt-db",
        ),
    ],
)
def test_bad_archive_leaves_live_data_untouched(data_dir, tmp_path, archive_bytes):
    (data_dir / "backups" / ARCHIVE).write_bytes(archive_bytes(tmp_path))
    backup_service.request_restore(ARCHIVE)

    result = backup_service.apply_pending_restore()

    assert result["status"] == "failed" and result["error"]
    assert _marker(data_dir / "health.db") == "old"
    assert (data_dir / "attachments" / "files" / "ab" / "old.pdf").exists()
    # Consumed even on failure, so a bad archive can't wedge every start.
    assert backup_service.pending_restore() is None
    assert not list((data_dir / "backups").glob("backup_prerestore_*.db"))


def test_tampered_request_file_is_rejected(data_dir):
    (data_dir / ".restore-request").write_text("../../etc/passwd\n")
    result = backup_service.apply_pending_restore()
    assert result["status"] == "failed"
    assert _marker(data_dir / "health.db") == "old"


@pytest.mark.python_only
async def test_restore_status_and_cancel_endpoints(auth_client, data_dir, tmp_path):
    (data_dir / "backups" / ARCHIVE).write_bytes(_archive(tmp_path, attachment=None))

    queued = await auth_client.post("/api/v1/backup/restore-request", json={"filename": ARCHIVE})
    assert queued.status_code == 202
    assert "Restart the app" in queued.json()["message"]

    status = (await auth_client.get("/api/v1/backup/restore-status")).json()
    assert status == {"pending": ARCHIVE, "last_result": None}

    assert (await auth_client.delete("/api/v1/backup/restore-request")).status_code == 204
    assert (await auth_client.delete("/api/v1/backup/restore-request")).status_code == 404
    status = (await auth_client.get("/api/v1/backup/restore-status")).json()
    assert status["pending"] is None

    (data_dir / ".restore-result").write_text(json.dumps({"status": "ok", "filename": ARCHIVE}))
    status = (await auth_client.get("/api/v1/backup/restore-status")).json()
    assert status["last_result"]["status"] == "ok"
