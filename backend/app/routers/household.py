"""Household settings: name."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_household_membership, require_household_admin
from app.models import User
from app.schemas.household import HouseholdInfo, HouseholdUpdate

router = APIRouter(prefix="/household", tags=["household"])

@router.get("", response_model=HouseholdInfo)
async def get_household(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> HouseholdInfo:
    household, role = await get_household_membership(user, db)
    return HouseholdInfo(id=household.id, name=household.name, my_role=role)


@router.patch("", response_model=HouseholdInfo)
async def rename_household(
    body: HouseholdUpdate,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> HouseholdInfo:
    household, role = result
    household.name = body.name
    await db.flush()
    return HouseholdInfo(id=household.id, name=household.name, my_role=role)
