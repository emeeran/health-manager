"""Database integrity card router (Data tab)."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, require_instance_admin
from app.services.database_maintenance import check_integrity, repair_orphans
from app.services.delete_cleanup import gc_unreferenced_files

router = APIRouter(prefix="/database", tags=["database"])


@router.get("/integrity")
async def get_integrity(
    _user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    """Read-only structural integrity scan. Safe for any authenticated user."""
    return await check_integrity(db)


@router.post("/repair-orphans")
async def post_repair_orphans(
    _admin=Depends(require_instance_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    """Delete orphaned rows and null dangling references.

    The scan is open to any user, but this deletes data and the scan is
    instance-wide (every household), so it is limited to the instance admin,
    like backups.
    """
    report, files = await repair_orphans(db)
    await db.commit()
    report["files_removed"] = await gc_unreferenced_files(db, files)
    report["total"] = sum(report["deleted"].values()) + sum(report["nulled"].values())
    return report
