"""Pairing over the local network (docs/SYNC.md, "Pairing").

Like Bluetooth numeric comparison: both devices tap *Add a device*, one
picks the other from the discovered list, they exchange X25519 public keys
over the sync listener, and each derives the same sync key and a 6-digit
number from the shared secret. The person checks both screens show the
same number and confirms on each; a device in the middle would produce
different numbers. The key never travels.

Sessions live in memory: one at a time, five minutes at most.
"""

import base64
import hashlib
import time
from dataclasses import dataclass, field

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

PAIRING_SECONDS = 300
INFO = b"hmsync-pair-v1"


@dataclass
class Session:
    direction: str  # "incoming" (they picked us) or "outgoing" (we picked them)
    device_id: str
    name: str
    urls: list[str]
    key: str
    code: str
    expires: float = field(default_factory=lambda: time.monotonic() + PAIRING_SECONDS)

    def json(self) -> dict:
        return {"direction": self.direction, "device_id": self.device_id, "name": self.name, "code": self.code}


_mode_until: float = 0.0
_session: Session | None = None


def active() -> bool:
    return time.monotonic() < _mode_until


def remaining() -> int:
    return max(0, round(_mode_until - time.monotonic()))


def set_active(on: bool) -> None:
    global _mode_until, _session
    _mode_until = time.monotonic() + PAIRING_SECONDS if on else 0.0
    if not on:
        _session = None


def session() -> Session | None:
    global _session
    if _session is not None and time.monotonic() > _session.expires:
        _session = None
    return _session


def set_session(s: Session | None) -> None:
    global _session
    _session = s


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def new_keypair() -> tuple[X25519PrivateKey, bytes]:
    private = X25519PrivateKey.generate()
    public = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return private, public


def derive(
    private: X25519PrivateKey,
    their_public: bytes,
    initiator: str,
    responder: str,
    initiator_pub: bytes,
    responder_pub: bytes,
) -> tuple[str, str]:
    """(Fernet sync key, 6-digit confirmation code) for this exchange.

    Must match ``server/src/sync_pairing.rs`` byte for byte."""
    shared = private.exchange(X25519PublicKey.from_public_bytes(their_public))
    transcript = b"|".join([INFO, initiator.encode(), responder.encode()]) + b"|" + initiator_pub + responder_pub
    okm = HKDF(
        algorithm=hashes.SHA256(), length=36, salt=hashlib.sha256(transcript).digest(), info=INFO
    ).derive(shared)
    key = base64.urlsafe_b64encode(okm[:32]).decode()
    code = f"{int.from_bytes(okm[32:36], 'big') % 1_000_000:06d}"
    return key, code
