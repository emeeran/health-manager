"""Backup endpoints: create, list, download, restore request, schedule."""

import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import Response
from pydantic import BaseModel

from app.core.database import get_db
from app.core.deps import (
    get_current_user,
    get_household_membership,
    require_household_admin,
    require_instance_admin,
)
from app.models import Household, User
from app.services import backup_service
from sqlalchemy.ext.asyncio import AsyncSession

router = APIRouter(prefix="/backup", tags=["backup"])


RESTORE_QUEUED_MESSAGE = (
    "Restore queued. Restart the app to apply it — quit and reopen the desktop app, "
    "or restart the server. Your current data is kept as a safety copy."
)


class RestoreRequest(BaseModel):
    filename: str


class ScheduleUpdate(BaseModel):
    schedule: Literal["off", "daily", "weekly"]


def _settings_dict(household: Household) -> dict:
    """settings_json parsed, preserving unknown keys (ai-config lives here too)."""
    if not household.settings_json:
        return {}
    try:
        parsed = json.loads(household.settings_json)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


@router.post("/create")
async def create_backup(_: User = Depends(require_instance_admin)) -> dict:
    from app.core.jobs import copy_backup_offsite

    path = backup_service.create_backup()
    copied = await copy_backup_offsite(path)
    return {"filename": path.name, "size_bytes": path.stat().st_size, "copied": copied}


@router.get("/copy-status")
async def copy_status(_: User = Depends(require_instance_admin)) -> dict:
    """Where archives are copied and how the last copy went."""
    from app.core.config import get_settings

    state = backup_service.read_backup_state()
    return {
        "copy_dir": get_settings().BACKUP_COPY_DIR or None,
        "last_copy_at": state.get("last_copy_at"),
        "last_copy_archive": state.get("last_copy_archive"),
        "last_copy_error": state.get("last_copy_error"),
        "last_copy_error_at": state.get("last_copy_error_at"),
    }


@router.get("/list")
async def list_backups(_: User = Depends(require_instance_admin)) -> list[dict]:
    return backup_service.list_backups()


@router.get("/download/{filename}")
async def download_backup(filename: str, _: User = Depends(require_instance_admin)) -> Response:
    try:
        data = backup_service.read_backup(filename)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Backup not found") from exc
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/schedule")
async def get_backup_schedule(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    household, _ = await get_household_membership(user, db)
    settings = _settings_dict(household)
    schedule = settings.get("backup_schedule", "daily")
    if schedule not in ("off", "daily", "weekly"):
        schedule = "daily"
    return {"schedule": schedule}


@router.put("/schedule")
async def put_backup_schedule(
    body: ScheduleUpdate,
    request: Request,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    """Store the schedule on the household's settings_json alongside (not
    clobbering) the ai-config keys — see jobs.get_backup_schedule."""
    household, _ = result
    settings = _settings_dict(household)
    settings["backup_schedule"] = body.schedule
    household.settings_json = json.dumps(settings)
    await db.flush()
    return {"schedule": body.schedule}


@router.post("/restore-request", status_code=status.HTTP_202_ACCEPTED)
async def restore_request(body: RestoreRequest, _: User = Depends(require_instance_admin)) -> dict:
    """Queue a restore; it is applied the next time the app starts."""
    try:
        backup_service.request_restore(body.filename)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Backup not found") from exc
    return {"message": RESTORE_QUEUED_MESSAGE}


@router.get("/restore-status")
async def restore_status(_: User = Depends(require_instance_admin)) -> dict:
    """The queued restore (if any) and the outcome of the last one applied."""
    return {
        "pending": backup_service.pending_restore(),
        "last_result": backup_service.last_restore_result(),
    }


@router.delete("/restore-request", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_restore_request(_: User = Depends(require_instance_admin)) -> None:
    if not backup_service.cancel_restore():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No restore is pending")
