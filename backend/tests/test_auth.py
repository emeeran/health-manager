import pytest


async def test_register_login_me(client):
    resp = await client.post(
        "/api/v1/auth/register",
        json={"username": "alice", "password": "Password1!", "household_name": "A"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["username"] == "alice"
    assert "access_token" in resp.cookies
    assert "refresh_token" in resp.cookies

    me = await client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "alice"


async def test_register_duplicate_username(client):
    payload = {"username": "bob", "password": "Password1!"}
    assert (await client.post("/api/v1/auth/register", json=payload)).status_code == 200
    resp = await client.post("/api/v1/auth/register", json=payload)
    assert resp.status_code == 409


async def test_register_validation(client):
    resp = await client.post("/api/v1/auth/register", json={"username": "x", "password": "short"})
    assert resp.status_code == 422


async def test_login_wrong_password(client):
    await client.post("/api/v1/auth/register", json={"username": "carol", "password": "Password1!"})
    resp = await client.post(
        "/api/v1/auth/login", json={"username": "carol", "password": "wrong-pass"}
    )
    assert resp.status_code == 401


async def test_me_requires_auth(client):
    resp = await client.get("/api/v1/auth/me")
    assert resp.status_code == 401


async def test_refresh_rotates_and_old_token_is_single_use(client):
    await client.post("/api/v1/auth/register", json={"username": "dave", "password": "Password1!"})
    refresh_cookie = client.cookies.get("refresh_token")
    assert refresh_cookie

    first = await client.post("/api/v1/auth/refresh")
    assert first.status_code == 200, first.text

    # Old refresh cookie value must be single-use: replay it from a clean jar.
    import httpx

    from app.main import app

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as replay_client:
        replay_client.cookies.set("refresh_token", refresh_cookie)
        replay = await replay_client.post("/api/v1/auth/refresh")
    assert replay.status_code == 401


async def test_logout_revokes_session(client):
    await client.post("/api/v1/auth/register", json={"username": "erin", "password": "Password1!"})
    assert (await client.get("/api/v1/auth/me")).status_code == 200
    assert (await client.post("/api/v1/auth/logout")).status_code == 204
    assert (await client.get("/api/v1/auth/me")).status_code == 401


async def test_bearer_fallback(client):
    await client.post("/api/v1/auth/register", json={"username": "frank", "password": "Password1!"})
    token = client.cookies.get("access_token")
    client.cookies.clear()
    resp = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200


# ── Refresh-token families ───────────────────────────────────────────


async def _refresh_with(cookie: str):
    import httpx

    from app.main import app

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as other:
        other.cookies.set("refresh_token", cookie)
        resp = await other.post("/api/v1/auth/refresh")
        return resp, resp.cookies.get("refresh_token")


async def test_replay_after_grace_revokes_whole_family(client, monkeypatch):
    """A rotated token showing up again means two parties hold the session:
    revoke the family so the thief's copy dies along with the victim's."""
    from datetime import timedelta

    from app.routers import auth as auth_router

    monkeypatch.setattr(auth_router, "REPLAY_GRACE", timedelta(0))
    await client.post("/api/v1/auth/register", json={"username": "gina", "password": "Password1!"})
    stolen = client.cookies.get("refresh_token")

    # Attacker rotates first and now holds a live descendant…
    rotated, attacker_token = await _refresh_with(stolen)
    assert rotated.status_code == 200 and attacker_token
    # …then the victim's (now-rotated) original is presented: replay.
    replay, _ = await _refresh_with(stolen)
    assert replay.status_code == 401

    # The attacker's live token was revoked with the family.
    after, _ = await _refresh_with(attacker_token)
    assert after.status_code == 401


async def test_replay_within_grace_is_refused_but_family_survives(client):
    """Two tabs refreshing at once: the loser gets 401, the winner keeps going."""
    await client.post("/api/v1/auth/register", json={"username": "hank", "password": "Password1!"})
    original = client.cookies.get("refresh_token")
    winner, winner_token = await _refresh_with(original)
    assert winner.status_code == 200
    loser, _ = await _refresh_with(original)
    assert loser.status_code == 401
    still_ok, _ = await _refresh_with(winner_token)
    assert still_ok.status_code == 200


async def test_rotation_keeps_family_and_new_login_starts_one(client, session_factory):
    from sqlalchemy import select

    from app.models import RefreshToken

    await client.post("/api/v1/auth/register", json={"username": "ivy", "password": "Password1!"})
    await client.post("/api/v1/auth/refresh")
    await client.post("/api/v1/auth/refresh")
    await client.post("/api/v1/auth/login", json={"username": "ivy", "password": "Password1!"})
    async with session_factory() as s:
        families = (await s.scalars(select(RefreshToken.family_id))).all()
    assert None not in families
    assert len(families) == 4 and len(set(families)) == 2


async def test_logout_revokes_rotated_descendants(client, session_factory):
    from sqlalchemy import select

    from app.models import RefreshToken

    await client.post("/api/v1/auth/register", json={"username": "jack", "password": "Password1!"})
    await client.post("/api/v1/auth/refresh")
    assert (await client.post("/api/v1/auth/logout")).status_code == 204
    async with session_factory() as s:
        live = (
            await s.scalars(select(RefreshToken).where(RefreshToken.revoked_at.is_(None)))
        ).all()
    assert live == []


@pytest.mark.python_only  # patches the Python router
async def test_unknown_user_login_still_runs_password_hash(client, monkeypatch):
    """No fast path for unknown usernames — timing must not reveal them."""
    from app.routers import auth as auth_router

    calls = []
    real = auth_router.verify_password
    monkeypatch.setattr(auth_router, "verify_password", lambda p, h: calls.append(h) or real(p, h))
    resp = await client.post(
        "/api/v1/auth/login", json={"username": "nobody-here", "password": "Password1!"}
    )
    assert resp.status_code == 401
    assert calls == [auth_router._DUMMY_HASH]


@pytest.mark.python_only  # retunes the Python limiter in place
async def test_login_is_throttled_per_username_across_ips(client):
    from app.main import app

    limiter = app.state.login_user_rate_limiter
    original = limiter.limit
    limiter.limit = 3
    try:
        await client.post(
            "/api/v1/auth/register", json={"username": "kate", "password": "Password1!"}
        )
        bad = {"username": "Kate", "password": "wrong-password"}  # case-folded key
        codes = [(await client.post("/api/v1/auth/login", json=bad)).status_code for _ in range(4)]
        assert codes == [401, 401, 401, 429]
        other = await client.post(
            "/api/v1/auth/login", json={"username": "someone-else", "password": "x" * 10}
        )
        assert other.status_code == 401  # other accounts unaffected
    finally:
        limiter.limit = original
        limiter.window._hits.clear()
