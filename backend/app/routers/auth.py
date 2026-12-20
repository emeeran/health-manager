"""Auth routes: register, login, refresh, logout, me.

Cookies: access_token (httpOnly, path=/, 30 min) and refresh_token
(httpOnly, path=/api/v1/auth, 7 days, DB-backed by hash). Bearer fallback
is accepted by deps for scripted clients.
"""

import hashlib
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.deps import get_current_user, registration_open, require_registration_open
from app.core.security import (
    create_access_token,
    hash_password,
    verify_password,
)
from app.models import Household, RefreshToken, User
from app.schemas.auth import (
    AuthResponse,
    LoginRequest,
    RegisterRequest,
)

router = APIRouter(prefix="/auth", tags=["auth"])

REFRESH_COOKIE = "refresh_token"

# Two tabs refreshing with the same cookie at once is a benign race, not a
# theft: a token rotated this recently is refused but does not nuke the family.
REPLAY_GRACE = timedelta(seconds=30)

# Verified against when the username is unknown, so a miss costs the same
# argon2 time as a wrong password and response timing can't enumerate users.
_DUMMY_HASH = hash_password(uuid.uuid4().hex)


def _hash_refresh(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _new_refresh_value() -> str:
    return uuid.uuid4().hex + uuid.uuid4().hex


def _set_cookies(response: Response, access: str, refresh: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key="access_token",
        value=access,
        httponly=True,
        samesite="strict",
        secure=settings.is_production,
        max_age=settings.ACCESS_TOKEN_MINUTES * 60,
        path="/",
    )
    response.set_cookie(
        key=REFRESH_COOKIE,
        value=refresh,
        httponly=True,
        samesite="strict",
        secure=settings.is_production,
        max_age=settings.REFRESH_TOKEN_DAYS * 86400,
        path="/api/v1/auth",
    )


async def _issue(
    response: Response, user: User, db: AsyncSession, family_id: uuid.UUID | None = None
) -> AuthResponse:
    """Mint access + refresh cookies; a new login starts a new family."""
    access, _ = create_access_token(str(user.id))
    refresh_value = _new_refresh_value()
    settings = get_settings()
    db.add(
        RefreshToken(
            user_id=user.id,
            family_id=family_id or uuid.uuid4(),
            token_hash=_hash_refresh(refresh_value),
            expires_at=datetime.now(UTC) + timedelta(days=settings.REFRESH_TOKEN_DAYS),
        )
    )
    await db.commit()
    _set_cookies(response, access, refresh_value)
    return AuthResponse.model_validate(user)


@router.get("/registration")
async def registration_status(db: AsyncSession = Depends(get_db, scope="function")) -> dict[str, bool]:
    """Public: lets the login page hide the Register link when closed."""
    return {"open": await registration_open(db)}


@router.post("/register", response_model=AuthResponse)
async def register(
    body: RegisterRequest,
    response: Response,
    db: AsyncSession = Depends(get_db, scope="function"),
    _: None = Depends(require_registration_open),
) -> AuthResponse:
    existing = await db.scalar(select(User).where(User.username == body.username))
    if existing:
        raise HTTPException(status.HTTP_409_CONFLICT, "Username already taken")
    from app.models import UserLevel

    # The first account on an instance administers it (backups/restore).
    first_user = await db.scalar(select(User.id).limit(1)) is None
    user = User(
        username=body.username,
        password_hash=hash_password(body.password),
        role=UserLevel.ADMIN.value if first_user else UserLevel.USER.value,
    )
    db.add(user)
    await db.flush()
    from app.models import HouseholdMember, HouseholdRole

    household = Household(name=body.household_name, primary_user_id=user.id)
    db.add(household)
    await db.flush()
    db.add(
        HouseholdMember(
            household_id=household.id,
            user_id=user.id,
            role=HouseholdRole.ADMIN.value,
        )
    )
    return await _issue(response, user, db)


@router.post("/login", response_model=AuthResponse)
async def login(
    body: LoginRequest, request: Request, response: Response, db: AsyncSession = Depends(get_db, scope="function")
) -> AuthResponse:
    # Per-IP limits don't stop guessing one account from many addresses.
    limiter = getattr(request.app.state, "login_user_rate_limiter", None)
    if limiter is not None:
        allowed, retry_after = await limiter.check(f"login:{body.username.casefold()}")
        if not allowed:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "Too many sign-in attempts for this account. Try again shortly.",
                headers={"Retry-After": str(retry_after)},
            )
    user = await db.scalar(select(User).where(User.username == body.username))
    password_ok = verify_password(body.password, user.password_hash if user else _DUMMY_HASH)
    if user is None or not password_ok:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid credentials")
    if not user.is_active:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Account disabled")
    return await _issue(response, user, db)


@router.post("/refresh", response_model=AuthResponse)
async def refresh(
    request: Request, response: Response, db: AsyncSession = Depends(get_db, scope="function")
) -> AuthResponse:
    value = request.cookies.get(REFRESH_COOKIE)
    if not value:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing refresh token")
    token_hash = _hash_refresh(value)
    now = datetime.now(UTC)
    # Rotate atomically: only one caller can flip revoked_at for a token, so
    # two concurrent refreshes with the same cookie can't both succeed.
    rotated = await db.execute(
        update(RefreshToken)
        .where(
            RefreshToken.token_hash == token_hash,
            RefreshToken.revoked_at.is_(None),
            RefreshToken.expires_at > now,
        )
        .values(revoked_at=now)
    )
    row = await db.scalar(select(RefreshToken).where(RefreshToken.token_hash == token_hash))
    if rotated.rowcount != 1 or row is None:  # type: ignore[attr-defined]
        if row is not None and row.revoked_at is not None:
            revoked_at = row.revoked_at.replace(tzinfo=UTC)
            if now - revoked_at > REPLAY_GRACE:
                await _revoke_family(db, row, now)
                await db.commit()  # persist before raising (get_db rolls back)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid refresh token")
    user = await db.get(User, row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown user")
    return await _issue(response, user, db, family_id=row.family_id or row.id)


async def _revoke_family(db: AsyncSession, row: RefreshToken, now: datetime) -> None:
    """Revoke every live token descended from the same login as *row*."""
    family = row.family_id or row.id
    await db.execute(
        update(RefreshToken)
        .where(RefreshToken.family_id == family, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(request: Request, response: Response, db: AsyncSession = Depends(get_db, scope="function")) -> None:
    value = request.cookies.get(REFRESH_COOKIE)
    if value:
        row = await db.scalar(
            select(RefreshToken).where(RefreshToken.token_hash == _hash_refresh(value))
        )
        if row is not None:  # end this session everywhere it was rotated to
            await _revoke_family(db, row, datetime.now(UTC))
    response.delete_cookie("access_token", path="/")
    response.delete_cookie(REFRESH_COOKIE, path="/api/v1/auth")
    await db.commit()


@router.get("/me", response_model=AuthResponse)
async def me(user: User = Depends(get_current_user)) -> AuthResponse:
    return AuthResponse.model_validate(user)
