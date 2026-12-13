"""Device sync bookkeeping (docs/SYNC.md).

Row change tracking itself is SQL-level (``sync_updated_at`` columns kept
by triggers, created in migration ``a0c1d2e3f4a5``) so no router has to
know about sync; these tables hold the per-device state.
"""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, String, Text, Uuid, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.types import EncryptedText


class SyncMeta(Base):
    """Key/value: device_id, device_name, lan_enabled."""

    __tablename__ = "sync_meta"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str | None] = mapped_column(Text, nullable=True)


class SyncTombstone(Base):
    """A synced row deleted on this device (written by the delete triggers)."""

    __tablename__ = "sync_tombstones"

    table_name: Mapped[str] = mapped_column(String(64), primary_key=True)
    row_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    deleted_at: Mapped[str] = mapped_column(String(32), index=True)


class SyncPeer(Base):
    """A paired device. ``device_id`` is NULL while the pairing is pending."""

    __tablename__ = "sync_peers"

    id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4)
    device_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(100))
    # The pair's Fernet sync key, encrypted at rest like other secrets.
    sync_key: Mapped[str] = mapped_column(EncryptedText)
    # JSON list of the peer's sync listener urls.
    urls: Mapped[str | None] = mapped_column(Text, nullable=True)
    household_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True))
    recv_mark: Mapped[str | None] = mapped_column(String(32), nullable=True)
    sent_ack: Mapped[str | None] = mapped_column(String(32), nullable=True)
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
