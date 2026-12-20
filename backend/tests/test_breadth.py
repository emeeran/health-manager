"""Phase 7 breadth: backup create/list/download (restore: test_restore.py)."""


# ── Backup / restore ──────────────────────────────────────────────────


async def test_backup_create_list_download(auth_client, tmp_path, monkeypatch):
    from app.services import backup_service

    monkeypatch.setattr(backup_service, "BACKUPS_DIR", tmp_path)
    import app.routers.backup as backup_router

    monkeypatch.setattr(backup_router, "backup_service", backup_service)

    await auth_client.post("/api/v1/members", json={"name": "Asha"})
    created = await auth_client.post("/api/v1/backup/create")
    assert created.status_code == 200, created.text
    filename = created.json()["filename"]
    assert filename.startswith("backup_") and filename.endswith(".enc")

    listing = (await auth_client.get("/api/v1/backup/list")).json()
    assert [b["filename"] for b in listing] == [filename]

    download = await auth_client.get(f"/api/v1/backup/download/{filename}")
    assert download.status_code == 200
    # The endpoint serves the already-decrypted archive; validate directly.
    backup_service.validate_archive(download.content)

    # Traversal and unknown names rejected. (FastAPI normalizes "../" in
    # the URL before routing, so a traversal can surface as 404 too.)
    traversal = await auth_client.get("/api/v1/backup/download/../../etc/passwd")
    assert traversal.status_code in (400, 404)
    assert (
        await auth_client.get("/api/v1/backup/download/backup_20990101_000000.tar.gz.enc")
    ).status_code == 404


# ── Chat ──────────────────────────────────────────────────────────────


# Member context injection: the provider saw Metformin.
# (FakeChatProvider ignores prompts, so verify via a recorded fake.)
# — covered below by test_chat_injects_member_context.


async def test_backups_require_instance_admin(auth_client, tmp_path, monkeypatch):
    """Archives hold every household's data: only the first (admin) account
    may create, list, download or request a restore."""
    import httpx

    from app.main import app
    from app.services import backup_service

    monkeypatch.setattr(backup_service, "BACKUPS_DIR", tmp_path)
    me = (await auth_client.get("/api/v1/auth/me")).json()
    assert me["role"] == "admin"  # first account on the instance

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as other:
        reg = await other.post(
            "/api/v1/auth/register", json={"username": "second", "password": "Password1!"}
        )
        assert reg.json()["role"] == "user"
        assert (await other.post("/api/v1/backup/create")).status_code == 403
        assert (await other.get("/api/v1/backup/list")).status_code == 403
        assert (
            await other.get("/api/v1/backup/download/backup_20260101_000000.tar.gz.enc")
        ).status_code == 403
        assert (
            await other.post(
                "/api/v1/backup/restore-request",
                json={"filename": "backup_20260101_000000.tar.gz.enc"},
            )
        ).status_code == 403
