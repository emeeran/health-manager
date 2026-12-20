"""FastAPI application entry point."""

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

from app.core.config import get_settings
from app.core.database import SessionLocal, create_tables
from app.routers import (
    adherence,
    appointments,
    allergies,
    attachments,
    auth,
    backup,
    conditions,
    dashboard,
    database,
    health,
    household,
    labs,
    medications,
    members,
    member_emergency,
    member_history,
    notifications,
    providers,
    records,
    reference_ranges,
    reminders,
    scan_ai,
    sync,
    vitals,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    data_dir = Path("data")
    data_dir.mkdir(exist_ok=True)
    # Before anything opens the DB: swap in a queued backup, if any.
    from app.services.backup_service import apply_pending_restore

    apply_pending_restore()
    await create_tables()
    from app.core.key_check import verify_encryption_key

    await verify_encryption_key()

    from app.core.scheduler import start_scheduler, stop_scheduler

    start_scheduler()
    from app.services import sync_listener
    from app.services.sync_service import lan_enabled

    from app.services.sync_service import device_id, device_name

    async with SessionLocal() as db:
        sync_listener.set_identity(await device_id(db), await device_name(db))
        await db.commit()
        if await lan_enabled(db):
            await sync_listener.start()
    logger.info("Startup complete (env=%s)", settings.APP_ENV)
    yield
    await sync_listener.stop()
    stop_scheduler()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="Family Health Manager",
        version="0.1.0",
        debug=settings.DEBUG,
        lifespan=lifespan,
        docs_url="/docs" if settings.DEBUG else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.DEBUG else None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[o.strip() for o in settings.CORS_ORIGINS.split(",") if o.strip()],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    # Ops middleware parity: GZip, request-size tiers + rate limits,
    # request-id echo, security headers.
    from app.core.middleware import configure_middleware

    configure_middleware(app)
    app.include_router(health.router, prefix="/api/v1")
    app.include_router(auth.router, prefix="/api/v1")
    app.include_router(household.router, prefix="/api/v1")
    app.include_router(notifications.router, prefix="/api/v1")
    app.include_router(members.router, prefix="/api/v1")
    app.include_router(providers.router, prefix="/api/v1")
    app.include_router(providers.assignments, prefix="/api/v1")
    app.include_router(member_emergency.router, prefix="/api/v1")
    app.include_router(member_history.router, prefix="/api/v1")
    app.include_router(records.router, prefix="/api/v1")
    app.include_router(attachments.router, prefix="/api/v1")
    app.include_router(vitals.router, prefix="/api/v1")
    app.include_router(labs.router, prefix="/api/v1")
    app.include_router(conditions.router, prefix="/api/v1")
    app.include_router(allergies.router, prefix="/api/v1")
    app.include_router(allergies.conflicts_router, prefix="/api/v1")
    app.include_router(dashboard.router, prefix="/api/v1")
    app.include_router(database.router, prefix="/api/v1")
    app.include_router(medications.router, prefix="/api/v1")
    app.include_router(adherence.router, prefix="/api/v1")
    app.include_router(reminders.router, prefix="/api/v1")
    app.include_router(appointments.router, prefix="/api/v1")
    app.include_router(appointments.upcoming_router, prefix="/api/v1")
    app.include_router(scan_ai.router, prefix="/api/v1")
    app.include_router(reference_ranges.router, prefix="/api/v1")
    app.include_router(backup.router, prefix="/api/v1")
    app.include_router(sync.router, prefix="/api/v1")

    if settings.SERVE_FRONTEND:
        _mount_spa(app, Path(settings.FRONTEND_DIST))
    return app


def _mount_spa(app: FastAPI, dist: Path) -> None:
    """Serve the built SPA same-origin (SERVE_FRONTEND=true).

    Registered LAST so API/health routes win; assets come from disk with
    long caching, everything else falls through to index.html for SPA
    deep links (traversal-guarded).
    """
    assets = dist / "assets"
    if assets.is_dir():
        app.mount("/assets", StaticFiles(directory=assets), name="assets")

    index_html = dist / "index.html"

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        if full_path.startswith(("api/", "health", "docs", "openapi.json")):
            raise HTTPException(status_code=404)
        candidate = (dist / full_path).resolve()
        if full_path and candidate.is_file() and candidate.is_relative_to(dist.resolve()):
            return FileResponse(
                candidate, headers={"Cache-Control": "public, max-age=31536000, immutable"}
            )
        if index_html.is_file():
            return FileResponse(index_html, headers={"Cache-Control": "no-cache"})
        raise HTTPException(status_code=404, detail="Frontend not built")


app = create_app()
