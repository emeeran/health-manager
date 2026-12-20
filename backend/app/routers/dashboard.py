"""Household dashboard: scores, alerts, activity, family strip."""

from datetime import date, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_household_id
from app.models import FamilyMember, User
from app.schemas.today import TodayAppointment, TodayDose, TodayReminder, TodayResponse
from app.services import today as today_service
from app.services.dashboard_service import DashboardService

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("")
async def get_dashboard(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    """Aggregated household overview.

    Deterministic aggregation only (no AI): health scores with
    breakdowns, alerts (overdue boosters, abnormal labs, low adherence,
    allergy-med conflicts), a cross-member activity feed, vaccination
    status, medication summary, and the per-member strip. Shape mirrors
    v1's /dashboard/summary minus the preventive-care section (no v2
    PreventiveCareService yet).
    """
    hid = await get_household_id(user, db)
    return await DashboardService(db).get_household_summary(hid)


@router.get("/today", response_model=TodayResponse)
async def get_today(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> TodayResponse:
    """What needs doing today across the household (read-only).

    Scheduled doses per member (there is no taken/missed state to report),
    scheduled appointments within the next 48 hours, and reminders that are
    not done and due by the end of today (overdue ones included).
    """
    hid = await get_household_id(user, db)
    names = {
        m.id: m.name
        for m in await db.scalars(
            select(FamilyMember).where(FamilyMember.household_id == hid).order_by(FamilyMember.name)
        )
    }
    day = date.today()
    if not names:
        return TodayResponse(date=day, doses=[], appointments=[], reminders=[])
    member_ids = list(names)

    schedule = await today_service.schedule_for_day(db, member_ids, day)
    doses = [
        TodayDose(member_id=mid, member_name=names[mid], **dose.model_dump())
        for mid in member_ids
        for dose in sorted(schedule.get(mid, ([], []))[0], key=lambda d: d.scheduled_time)
    ]
    doses.sort(key=lambda d: d.scheduled_time)

    now = today_service.utc_now()
    appointments = [
        TodayAppointment(
            id=a.id,
            member_id=a.member_id,
            member_name=names[a.member_id],
            title=a.title,
            scheduled_at=a.scheduled_at,
            location=a.location,
        )
        for a in await db.scalars(
            today_service.scheduled_appointments_query(member_ids, now, now + timedelta(hours=48))
        )
    ]

    reminders = [
        TodayReminder(
            id=r.id,
            member_id=r.member_id,
            member_name=names[r.member_id],
            title=r.title,
            remind_at=r.remind_at,
            overdue=r.remind_at.replace(tzinfo=None) < now,
        )
        for r in await db.scalars(
            today_service.due_reminders_query(member_ids, today_service.end_of_local_day_utc())
        )
        if r.member_id is not None
    ]
    return TodayResponse(date=day, doses=doses, appointments=appointments, reminders=reminders)
