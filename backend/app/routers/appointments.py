"""Appointments: per-member CRUD plus a household-wide upcoming list."""

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_household_id, get_scoped_member
from app.models import Appointment, FamilyMember, HealthRecord, Provider, User
from app.schemas.appointment import AppointmentCreate, AppointmentResponse, AppointmentUpdate
from app.services.today import scheduled_appointments_query

router = APIRouter(prefix="/members/{member_id}/appointments", tags=["appointments"])
upcoming_router = APIRouter(prefix="/appointments", tags=["appointments"])


def _naive_utc(value: datetime) -> datetime:
    """Store naive-UTC so server-side comparisons (scheduler) are sound."""
    if value.tzinfo is not None:
        value = value.astimezone(UTC).replace(tzinfo=None)
    return value


async def _validate_provider(provider_id: uuid.UUID | None, user: User, db: AsyncSession) -> None:
    if provider_id is None:
        return
    provider = await db.get(Provider, provider_id)
    if provider is None or provider.household_id != await get_household_id(user, db):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Provider not found")


async def _validate_record(member_id: uuid.UUID, record_id: uuid.UUID | None, db: AsyncSession):
    if record_id is None:
        return
    record = await db.get(HealthRecord, record_id)
    if record is None or record.member_id != member_id or record.is_deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Record not found")


async def _responses(
    rows: list[Appointment], db: AsyncSession, member_names: dict | None = None
) -> list[AppointmentResponse]:
    provider_ids = {a.provider_id for a in rows if a.provider_id}
    providers = (
        {
            p.id: p.name
            for p in await db.scalars(select(Provider).where(Provider.id.in_(provider_ids)))
        }
        if provider_ids
        else {}
    )
    return [
        AppointmentResponse(
            id=a.id,
            member_id=a.member_id,
            member_name=(member_names or {}).get(a.member_id),
            title=a.title,
            scheduled_at=a.scheduled_at,
            provider_id=a.provider_id,
            provider_name=providers.get(a.provider_id) if a.provider_id else None,
            location=a.location,
            notes=a.notes,
            status=a.status,  # type: ignore[arg-type]
            record_id=a.record_id,
            created_at=a.created_at,
        )
        for a in rows
    ]


async def _get_scoped(
    member_id: uuid.UUID, appointment_id: uuid.UUID, user: User, db: AsyncSession
) -> Appointment:
    await get_scoped_member(member_id, user, db)
    appointment = await db.get(Appointment, appointment_id)
    if appointment is None or appointment.member_id != member_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Appointment not found")
    return appointment


@router.get("", response_model=list[AppointmentResponse])
async def list_appointments(
    member_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> list[AppointmentResponse]:
    await get_scoped_member(member_id, user, db)
    rows = list(
        await db.scalars(
            select(Appointment)
            .where(Appointment.member_id == member_id)
            .order_by(Appointment.scheduled_at)
            .limit(500)
        )
    )
    return await _responses(rows, db)


@router.post("", response_model=AppointmentResponse, status_code=status.HTTP_201_CREATED)
async def create_appointment(
    member_id: uuid.UUID,
    body: AppointmentCreate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> AppointmentResponse:
    await get_scoped_member(member_id, user, db)
    await _validate_provider(body.provider_id, user, db)
    data = body.model_dump()
    data["scheduled_at"] = _naive_utc(data["scheduled_at"])
    appointment = Appointment(member_id=member_id, **data)
    db.add(appointment)
    await db.flush()
    await db.refresh(appointment)
    return (await _responses([appointment], db))[0]


@router.patch("/{appointment_id}", response_model=AppointmentResponse)
async def update_appointment(
    member_id: uuid.UUID,
    appointment_id: uuid.UUID,
    body: AppointmentUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> AppointmentResponse:
    appointment = await _get_scoped(member_id, appointment_id, user, db)
    data = body.model_dump(exclude_unset=True)
    if "provider_id" in data:
        await _validate_provider(data["provider_id"], user, db)
    if "record_id" in data:
        await _validate_record(member_id, data["record_id"], db)
    if data.get("scheduled_at") is not None:
        data["scheduled_at"] = _naive_utc(data["scheduled_at"])
        # Rescheduled: notify again before the new time.
        appointment.notified_at = None
    for field, value in data.items():
        if field in ("title", "scheduled_at", "status") and value is None:
            continue  # non-nullable columns: null means "leave unchanged"
        setattr(appointment, field, value)
    await db.flush()
    await db.refresh(appointment)
    return (await _responses([appointment], db))[0]


@router.delete("/{appointment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_appointment(
    member_id: uuid.UUID,
    appointment_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    appointment = await _get_scoped(member_id, appointment_id, user, db)
    await db.delete(appointment)
    await db.flush()


@upcoming_router.get("/upcoming", response_model=list[AppointmentResponse])
async def upcoming_appointments(
    limit: int = Query(default=10, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> list[AppointmentResponse]:
    """Scheduled appointments from now on, across the caller's household."""
    household_id = await get_household_id(user, db)
    members = {
        m.id: m.name
        for m in await db.scalars(
            select(FamilyMember).where(FamilyMember.household_id == household_id)
        )
    }
    if not members:
        return []
    now = datetime.now(UTC).replace(tzinfo=None)
    rows = list(
        await db.scalars(
            scheduled_appointments_query(list(members), now).limit(limit)
        )
    )
    return await _responses(rows, db, members)
