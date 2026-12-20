"""Family member CRUD, scoped to the caller's household."""

import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_household_id
from app.models import FamilyMember, User
from app.services.delete_cleanup import gc_unreferenced_files, purge_member_data
from app.schemas.member import (
    MemberCreate,
    MemberResponse,
    MemberUpdate,
)

router = APIRouter(prefix="/members", tags=["members"])


async def _household_id(user: User, db: AsyncSession) -> uuid.UUID:
    return await get_household_id(user, db)


@router.get("", response_model=list[MemberResponse])
async def list_members(
    user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db, scope="function")
) -> list[FamilyMember]:
    hid = await _household_id(user, db)
    rows = await db.scalars(
        select(FamilyMember)
        .where(FamilyMember.household_id == hid)
        .order_by(FamilyMember.created_at)
    )
    return list(rows)


@router.post("", response_model=MemberResponse, status_code=status.HTTP_201_CREATED)
async def create_member(
    body: MemberCreate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> FamilyMember:
    hid = await _household_id(user, db)
    member = FamilyMember(household_id=hid, **body.model_dump())
    db.add(member)
    await db.flush()
    return member


async def _get_scoped(member_id: uuid.UUID, user: User, db: AsyncSession) -> FamilyMember:
    hid = await _household_id(user, db)
    member = await db.get(FamilyMember, member_id)
    if member is None or member.household_id != hid:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Member not found")
    return member


@router.get("/{member_id}", response_model=MemberResponse)
async def get_member(
    member_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> FamilyMember:
    return await _get_scoped(member_id, user, db)


@router.patch("/{member_id}", response_model=MemberResponse)
async def update_member(
    member_id: uuid.UUID,
    body: MemberUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> FamilyMember:
    member = await _get_scoped(member_id, user, db)
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(member, field, value)
    await db.flush()
    return member


@router.delete("/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_member(
    member_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> None:
    member = await _get_scoped(member_id, user, db)
    files = await purge_member_data(db, member.id)
    await db.delete(member)
    await db.commit()  # commit before touching disk so a failed txn keeps its files
    await gc_unreferenced_files(db, files)
