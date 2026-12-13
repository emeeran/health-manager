"""First-account-only registration and off-machine backup copies."""

import os
import time

import httpx
import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.core.encryption import decrypt_secret
from app.models import Notification


def _client():
    from app.main import app

    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _register(client, username):
    return await client.post(
        "/api/v1/auth/register", json={"username": username, "password": "Password1!"}
    )


async def test_registration_closes_after_first_account(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "ALLOW_REGISTRATION", None)
    assert (await client.get("/api/v1/auth/registration")).json() == {"open": True}
    assert (await _register(client, "owner")).status_code == 200

    async with _client() as other:
        assert (await other.get("/api/v1/auth/registration")).json() == {"open": False}
        resp = await _register(other, "stranger")
        assert resp.status_code == 403
        assert "closed" in resp.json()["detail"]


@pytest.mark.python_only
async def test_registration_setting_overrides_default(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "ALLOW_REGISTRATION", False)
    assert (await _register(client, "nobody")).status_code == 403
    monkeypatch.setattr(get_settings(), "ALLOW_REGISTRATION", True)
    assert (await _register(client, "first")).status_code == 200
    async with _client() as other:
        assert (await _register(other, "second")).status_code == 200


def _isolate_backups(monkeypatch, tmp_path):
    from app.services import backup_service

    local = tmp_path / "backups"
    monkeypatch.setattr(backup_service, "BACKUPS_DIR", local)
    monkeypatch.setattr(backup_service, "STATE_FILE", local / ".backup_state.json")
    return backup_service


@pytest.mark.python_only
async def test_backup_is_copied_and_old_copies_pruned(auth_client, tmp_path, monkeypatch):
    from app.core import jobs

    backup_service = _isolate_backups(monkeypatch, tmp_path)
    copies = tmp_path / "usb"
    copies.mkdir()
    stale = copies / "backup_20200101_000000.tar.gz.enc"
    stale.write_bytes(b"old")
    old = time.time() - 40 * 86400
    os.utime(stale, (old, old))
    unrelated = copies / "holiday-photos.zip"
    unrelated.write_bytes(b"keep me")
    os.utime(unrelated, (old, old))
    monkeypatch.setattr(get_settings(), "BACKUP_COPY_DIR", str(copies))

    result = await jobs.run_backup_now()
    assert result is not None
    copy = copies / result["filename"]
    assert copy.read_bytes() == (backup_service.BACKUPS_DIR / result["filename"]).read_bytes()
    assert not stale.exists()
    assert unrelated.exists()  # only our archive names are ever pruned
    assert not list(copies.glob(".*.partial"))

    status = (await auth_client.get("/api/v1/backup/copy-status")).json()
    assert status["copy_dir"] == str(copies)
    assert status["last_copy_archive"] == result["filename"]
    assert status["last_copy_error"] is None


@pytest.mark.python_only
async def test_missing_copy_folder_keeps_local_backup_and_notifies(
    auth_client, tmp_path, monkeypatch
):
    backup_service = _isolate_backups(monkeypatch, tmp_path)
    monkeypatch.setattr(get_settings(), "BACKUP_COPY_DIR", str(tmp_path / "unplugged"))

    resp = await auth_client.post("/api/v1/backup/create")
    assert resp.status_code == 200
    body = resp.json()
    assert body["copied"] is False
    assert (backup_service.BACKUPS_DIR / body["filename"]).is_file()
    assert not (tmp_path / "unplugged").exists()  # never created on the local disk

    status = (await auth_client.get("/api/v1/backup/copy-status")).json()
    assert "not found" in status["last_copy_error"]

    async with SessionLocal() as db:
        titles = [decrypt_secret(n.title_encrypted) for n in await db.scalars(select(Notification))]
    assert titles == ["Backup copy failed"]


async def test_copy_is_off_by_default(auth_client, tmp_path, monkeypatch):
    _isolate_backups(monkeypatch, tmp_path)
    monkeypatch.setattr(get_settings(), "BACKUP_COPY_DIR", "")
    body = (await auth_client.post("/api/v1/backup/create")).json()
    assert body["copied"] is False
    assert (await auth_client.get("/api/v1/backup/copy-status")).json()["copy_dir"] is None
