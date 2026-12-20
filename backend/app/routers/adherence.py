"""Today's dose schedule for a member (expand_day over active medications).

Pill tracking (logging/history) was removed — this is a read-only view of
what is scheduled today, feeding the medicine schedule card.
"""

import uuid
from datetime import date

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_scoped_member
from app.models import User
from app.schemas.adherence import AdherenceTodayResponse
from app.services import today as today_service

router = APIRouter(prefix="/members/{member_id}/adherence", tags=["adherence"])


@router.get("/today", response_model=AdherenceTodayResponse)
async def adherence_today(
    member_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> AdherenceTodayResponse:
    await get_scoped_member(member_id, user, db)
    today = date.today()
    doses, prn = (await today_service.schedule_for_day(db, [member_id], today)).get(
        member_id, ([], [])
    )
    return AdherenceTodayResponse(date=today, doses=doses, prn=prn)
