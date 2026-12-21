"""Optional AI reading of scanned records — settings and extraction.

See app/services/scan_ai.py. Off until a household admin turns it on.
"""

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.deps import get_current_user, get_household_membership, require_household_admin
from app.models import User
from app.services import scan_ai

router = APIRouter(prefix="/scan-ai", tags=["scan-ai"])

Provider = Literal["ollama", "openai", "anthropic"]


class SettingsUpdate(BaseModel):
    enabled: bool
    provider: Provider
    base_url: str = Field(min_length=1, max_length=500)
    model: str = Field(default="", max_length=200)
    # None keeps the stored key, "" clears it.
    api_key: str | None = Field(default=None, max_length=500)


class ModelsRequest(BaseModel):
    provider: Provider
    base_url: str = Field(min_length=1, max_length=500)
    # None uses the stored key (when it was saved for this provider).
    api_key: str | None = Field(default=None, max_length=500)


class ExtractRequest(BaseModel):
    # Empty text is fine with page images (handwriting OCR often reads nothing).
    text: str = Field(default="", max_length=scan_ai.MAX_TEXT)
    images: list[Annotated[str, Field(max_length=scan_ai.MAX_IMAGE_B64)]] = Field(
        default_factory=list, max_length=scan_ai.MAX_IMAGES
    )


def _bad_url(url: str) -> None:
    error = scan_ai.validate_base_url(url)
    if error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, error)


@router.get("/settings")
async def get_settings(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    household, _ = await get_household_membership(user, db)
    return scan_ai.public_config(scan_ai.read_config(household.settings_json))


@router.put("/settings")
async def put_settings(
    body: SettingsUpdate,
    result: tuple = Depends(require_household_admin),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    household, _ = result
    base_url = body.base_url.strip()
    model = body.model.strip()
    _bad_url(base_url)
    if body.enabled and not model:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Pick a model before turning AI reading on"
        )
    current = scan_ai.read_config(household.settings_json)
    if body.api_key is not None:
        key = body.api_key.strip()
        api_key = scan_ai.encrypt_key(key) if key else None
    elif current["provider"] != body.provider:
        # A key belongs to one provider; never send it to another.
        api_key = None
    else:
        api_key = current["api_key"]
    config = {
        "enabled": body.enabled,
        "provider": body.provider,
        "base_url": base_url,
        "model": model,
        "api_key": api_key,
    }
    household.settings_json = scan_ai.write_config(household.settings_json, config)
    await db.flush()
    return scan_ai.public_config(config)


@router.post("/models")
async def list_models(
    body: ModelsRequest,
    result: tuple = Depends(require_household_admin),
) -> dict:
    """Connect with the given (unsaved) settings and list the models."""
    household, _ = result
    base_url = body.base_url.strip()
    _bad_url(base_url)
    if body.api_key is not None:
        api_key = body.api_key.strip() or None
    else:
        current = scan_ai.read_config(household.settings_json)
        api_key = (
            scan_ai.decrypt_key(current["api_key"])
            if current["provider"] == body.provider
            else None
        )
    try:
        models = await scan_ai.list_models(body.provider, base_url, api_key)
    except scan_ai.ScanAiError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    return {"models": models}


@router.post("/extract")
async def extract(
    body: ExtractRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db, scope="function"),
) -> dict:
    household, _ = await get_household_membership(user, db)
    config = scan_ai.read_config(household.settings_json)
    if not config["enabled"] or not config["model"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "AI reading is turned off")
    if not body.text.strip() and not body.images:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Send the document text or page images")
    image_error = scan_ai.image_error(body.images)
    if image_error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, image_error)
    try:
        record = await scan_ai.extract(config, body.text, body.images)
    except scan_ai.ScanAiError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, str(exc)) from exc
    return {"provider": config["provider"], "model": config["model"], "record": record}
