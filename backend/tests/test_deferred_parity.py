"""Scheduler jobs: reminders + token pruning."""

from datetime import UTC, datetime, timedelta


# ── Scheduler jobs ────────────────────────────────────────────────────


async def test_process_reminders_fires_and_repeats(auth_client, monkeypatch):
    from app.core import jobs

    member = (await auth_client.post("/api/v1/members", json={"name": "Asha"})).json()
    due = await auth_client.post(
        "/api/v1/reminders",
        json={
            "title": "Refill",
            "member_id": member["id"],
            "remind_at": (
                datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=5)
            ).isoformat(),
            "repeat": "daily",
        },
    )
    one_shot = await auth_client.post(
        "/api/v1/reminders",
        json={
            "title": "One-off",
            "member_id": member["id"],
            "remind_at": (
                datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=5)
            ).isoformat(),
        },
    )
    assert due.status_code == 201 and one_shot.status_code == 201

    fired = await jobs.process_reminders()
    assert fired >= 2

    from app.core.database import SessionLocal
    from sqlalchemy import select

    from app.core.encryption import decrypt_secret
    from app.models import Notification, Reminder

    async with SessionLocal() as db:
        rows = {r.title: r for r in (await db.scalars(select(Reminder))).all()}
        titles = [
            decrypt_secret(n.title_encrypted)
            for n in (await db.scalars(select(Notification))).all()
        ]
    # Member-scoped reminders surface as in-app notifications.
    assert "Reminder: Refill" in titles
    assert rows["One-off"].done is True  # one-shot marked done
    assert rows["Refill"].done is False  # daily advanced, still active
    assert rows["Refill"].remind_at > datetime.now(UTC).replace(tzinfo=None)


async def test_prune_tokens(auth_client):
    from app.core import jobs
    from app.core.database import SessionLocal
    from sqlalchemy import func, select

    from app.models import RefreshToken

    async with SessionLocal() as db:
        await db.execute(
            RefreshToken.__table__.insert().values(
                id=__import__("uuid").uuid4(),
                user_id=(await db.scalars(select(RefreshToken.user_id).limit(1))).first()
                or __import__("uuid").uuid4(),
                token_hash="expired-token-hash",
                expires_at=datetime.utcnow() - timedelta(days=2),
            )
        )
        await db.commit()

    pruned = await jobs.prune_tokens()
    assert pruned >= 1
    async with SessionLocal() as db:
        count = await db.scalar(
            select(func.count()).where(RefreshToken.token_hash == "expired-token-hash")
        )
    assert count == 0
