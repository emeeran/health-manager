"""Condition episodes CRUD + record/medication linking (problem list)."""

import json
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_scoped_member
from app.models import Appointment, HealthRecord, LabResult, Medication, User
from app.models.condition import ConditionEpisode, ConditionStatus
from app.schemas.condition import (
    ConditionCreate,
    ConditionMedicationBrief,
    ConditionOverview,
    ConditionRecordBrief,
    ConditionResponse,
    ConditionUpdate,
    TrackedLab,
)
from app.schemas.lab import TrendSeriesResponse
from app.services.lab_trends import analyte_name, build_series, suggest_tests
from app.services.delete_cleanup import detach_condition

router = APIRouter(prefix="/members/{member_id}/conditions", tags=["conditions"])


async def _get_condition_or_404(
    member_id: uuid.UUID, condition_id: uuid.UUID, db: AsyncSession
) -> ConditionEpisode:
    condition = await db.get(ConditionEpisode, condition_id)
    if condition is None or condition.member_id != member_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Condition not found")
    return condition


async def _counts(
    db: AsyncSession, member_id: uuid.UUID, condition_id: uuid.UUID
) -> tuple[int, int]:
    records = await db.scalar(
        select(func.count())
        .select_from(HealthRecord)
        .where(
            HealthRecord.condition_id == condition_id,
            HealthRecord.member_id == member_id,
            HealthRecord.is_deleted.is_(False),
        )
    )
    medications = await db.scalar(
        select(func.count())
        .select_from(Medication)
        .where(
            Medication.condition_id == condition_id,
            Medication.member_id == member_id,
        )
    )
    return int(records or 0), int(medications or 0)


def _tracked(condition: ConditionEpisode) -> tuple[list[str], bool]:
    """(tracked lab keys, chosen by the user?)."""
    if condition.tracked_labs is not None:
        try:
            chosen = json.loads(condition.tracked_labs)
        except ValueError:
            chosen = None
        if isinstance(chosen, list):
            return [str(k) for k in chosen], True
    return suggest_tests(condition.name, condition.icd10_code), False


async def _to_response(db: AsyncSession, condition: ConditionEpisode) -> ConditionResponse:
    record_count, medication_count = await _counts(db, condition.member_id, condition.id)
    tracked, custom = _tracked(condition)
    return ConditionResponse(
        id=condition.id,
        member_id=condition.member_id,
        name=condition.name,
        icd10_code=condition.icd10_code,
        status=ConditionStatus(condition.status),
        onset_date=condition.onset_date,
        resolution_date=condition.resolution_date,
        notes=condition.notes,
        created_at=condition.created_at,
        record_count=record_count,
        medication_count=medication_count,
        tracked_labs=tracked,
        tracked_labs_custom=custom,
    )


def _validate_course(condition: ConditionEpisode) -> None:
    """Episode-course invariants, enforced on every write."""
    if (
        condition.resolution_date
        and condition.onset_date
        and condition.resolution_date < condition.onset_date
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "resolution_date cannot precede onset_date",
        )
    if condition.status == ConditionStatus.RESOLVED and not condition.resolution_date:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "resolved conditions require a resolution_date",
        )


@router.get("", response_model=list[ConditionResponse])
async def list_conditions(
    member_id: uuid.UUID,
    condition_status: ConditionStatus | None = Query(default=None, alias="status"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> list[ConditionResponse]:
    """List a member's problem list, newest episode first."""
    await get_scoped_member(member_id, user, db)
    stmt = (
        select(ConditionEpisode)
        .where(ConditionEpisode.member_id == member_id)
        .order_by(ConditionEpisode.created_at.desc())
    )
    if condition_status:
        stmt = stmt.where(ConditionEpisode.status == condition_status.value)
    rows = await db.scalars(stmt)
    return [await _to_response(db, c) for c in rows]


@router.post("", response_model=ConditionResponse, status_code=status.HTTP_201_CREATED)
async def create_condition(
    member_id: uuid.UUID,
    body: ConditionCreate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> ConditionResponse:
    """Add an episode to the member's problem list."""
    await get_scoped_member(member_id, user, db)
    condition = ConditionEpisode(
        member_id=member_id,
        name=body.name,
        icd10_code=body.icd10_code,
        status=body.status.value,
        onset_date=body.onset_date,
        resolution_date=body.resolution_date,
        notes=body.notes,
    )
    _validate_course(condition)
    db.add(condition)
    await db.flush()
    await db.refresh(condition)
    return await _to_response(db, condition)


@router.get("/{condition_id}", response_model=ConditionResponse)
async def get_condition(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> ConditionResponse:
    """Fetch one episode with linked-entity counts."""
    await get_scoped_member(member_id, user, db)
    condition = await _get_condition_or_404(member_id, condition_id, db)
    return await _to_response(db, condition)


@router.patch("/{condition_id}", response_model=ConditionResponse)
async def update_condition(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    body: ConditionUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> ConditionResponse:
    """Update an episode (partial); course invariants hold after the merge."""
    await get_scoped_member(member_id, user, db)
    condition = await _get_condition_or_404(member_id, condition_id, db)
    for key, value in body.model_dump(exclude_unset=True).items():
        if key == "tracked_labs":
            # null → back to suggestions; a list (even empty) is the choice.
            condition.tracked_labs = (
                None if value is None else json.dumps(list(dict.fromkeys(value)))
            )
            continue
        setattr(condition, key, value.value if hasattr(value, "value") else value)
    _validate_course(condition)
    await db.flush()
    await db.refresh(condition)
    return await _to_response(db, condition)


@router.get("/{condition_id}/overview", response_model=ConditionOverview)
async def condition_overview(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> ConditionOverview:
    """The condition page: linked visits and medications, trends for the
    tracked tests, and the member's next appointments."""
    await get_scoped_member(member_id, user, db)
    condition = await _get_condition_or_404(member_id, condition_id, db)

    records = list(
        await db.scalars(
            select(HealthRecord)
            .where(
                HealthRecord.member_id == member_id,
                HealthRecord.condition_id == condition_id,
                HealthRecord.is_deleted.is_(False),
            )
            .order_by(HealthRecord.record_date.desc())
            .limit(200)
        )
    )
    medications = list(
        await db.scalars(
            select(Medication)
            .where(Medication.member_id == member_id, Medication.condition_id == condition_id)
            .order_by(Medication.created_at.desc())
        )
    )
    labs = list(await db.scalars(select(LabResult).where(LabResult.member_id == member_id)))
    all_series = build_series(labs)
    by_key: dict[str, list] = {}
    for series in all_series:
        by_key.setdefault(series.key, []).append(series)

    tracked, custom = _tracked(condition)
    if not custom:
        # Tests reported on this condition's own visits count as tracked.
        record_ids = {r.id for r in records}
        linked_labs = [lab for lab in labs if lab.record_id in record_ids]
        for series in build_series(linked_labs):
            if series.key not in tracked:
                tracked.append(series.key)

    def _name(key: str) -> str:
        found = by_key.get(key)
        return found[0].name if found else analyte_name(key)

    now = datetime.now(UTC).replace(tzinfo=None)
    appointments = list(
        await db.scalars(
            select(Appointment)
            .where(
                Appointment.member_id == member_id,
                Appointment.status == "scheduled",
                Appointment.scheduled_at >= now,
            )
            .order_by(Appointment.scheduled_at)
            .limit(3)
        )
    )
    from app.routers.appointments import _responses as appointment_responses

    return ConditionOverview(
        condition=await _to_response(db, condition),
        records=[
            ConditionRecordBrief(
                id=r.id,
                record_type=r.record_type,
                record_date=r.record_date,
                doctor_name=r.doctor_name,
                diagnosis=r.diagnosis,
            )
            for r in records
        ],
        medications=[
            ConditionMedicationBrief(
                id=m.id,
                medicine=m.medicine,
                dosage=m.dosage,
                timing=m.timing,
                status=m.status,
                start_date=m.start_date,
                end_date=m.end_date,
            )
            for m in medications
        ],
        tracked_labs=[TrackedLab(key=k, name=_name(k), has_data=k in by_key) for k in tracked],
        lab_trends=[TrendSeriesResponse.from_series(s) for k in tracked for s in by_key.get(k, [])],
        available_labs=[
            TrackedLab(key=s.key, name=s.name, has_data=True)
            for s in sorted({s.key: s for s in all_series}.values(), key=lambda s: s.name.lower())
        ],
        upcoming_appointments=await appointment_responses(appointments, db),
    )


@router.delete("/{condition_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_condition(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    """Delete an episode; linked records/medications survive, unlinked."""
    await get_scoped_member(member_id, user, db)
    condition = await _get_condition_or_404(member_id, condition_id, db)
    await detach_condition(db, condition.id)
    await db.delete(condition)
    await db.flush()


# --- record & medication linking ---------------------------------------------


async def _link(condition_id: uuid.UUID, target, db: AsyncSession) -> None:
    if target.condition_id == condition_id:
        return  # idempotent re-link
    target.condition_id = condition_id
    await db.flush()


async def _get_linked_record(
    member_id: uuid.UUID, record_id: uuid.UUID, db: AsyncSession
) -> HealthRecord:
    record = await db.get(HealthRecord, record_id)
    if record is None or record.member_id != member_id or record.is_deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Record not found")
    return record


async def _get_linked_medication(
    member_id: uuid.UUID, medication_id: uuid.UUID, db: AsyncSession
) -> Medication:
    medication = await db.get(Medication, medication_id)
    if medication is None or medication.member_id != member_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Medication not found")
    return medication


@router.post("/{condition_id}/records/{record_id}", status_code=status.HTTP_204_NO_CONTENT)
async def link_record(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    record_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    """Attach a record to an episode."""
    await get_scoped_member(member_id, user, db)
    await _get_condition_or_404(member_id, condition_id, db)
    record = await _get_linked_record(member_id, record_id, db)
    await _link(condition_id, record, db)


@router.delete("/{condition_id}/records/{record_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unlink_record(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    record_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    """Detach a record from an episode."""
    await get_scoped_member(member_id, user, db)
    record = await _get_linked_record(member_id, record_id, db)
    if record.condition_id != condition_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Record is not linked to this condition")
    record.condition_id = None
    await db.flush()


@router.post("/{condition_id}/medications/{medication_id}", status_code=status.HTTP_204_NO_CONTENT)
async def link_medication(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    medication_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    """Attach a medication to an episode."""
    await get_scoped_member(member_id, user, db)
    await _get_condition_or_404(member_id, condition_id, db)
    medication = await _get_linked_medication(member_id, medication_id, db)
    await _link(condition_id, medication, db)


@router.delete(
    "/{condition_id}/medications/{medication_id}", status_code=status.HTTP_204_NO_CONTENT
)
async def unlink_medication(
    member_id: uuid.UUID,
    condition_id: uuid.UUID,
    medication_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    """Detach a medication from an episode."""
    await get_scoped_member(member_id, user, db)
    medication = await _get_linked_medication(member_id, medication_id, db)
    if medication.condition_id != condition_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Medication is not linked to this condition")
    medication.condition_id = None
    await db.flush()
