"""Application settings.

Development derives ENCRYPTION_KEY from SECRET_KEY so a fresh clone works
with a single generated secret. Production hard-requires an explicit
ENCRYPTION_KEY so JWT-key rotation can never render encrypted data
unrecoverable.
"""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    APP_ENV: str = "development"  # development | desktop | production
    SECRET_KEY: str = ""
    DEBUG: bool = True
    ENCRYPTION_KEY: str = ""

    DATABASE_URL: str = "sqlite+aiosqlite:///./data/health.db"
    CORS_ORIGINS: str = "http://localhost:3000"
    # None (default) = open only until the first account exists, then
    # closed. true/false force it open/closed regardless.
    ALLOW_REGISTRATION: bool | None = None

    STORAGE_PATH: str = "./data/attachments"
    MAX_FILE_SIZE_MB: int = 25

    # ── Scheduler ────────────────────────────────────────
    RUN_SCHEDULER: bool = True
    REMINDER_POLL_SECONDS: int = 60
    BACKUP_ROTATE_HOUR: int = 6
    ANOMALY_SCAN_HOURS: int = 6
    STAGING_CLEANUP_MINUTES: int = 60
    INTEGRITY_CHECK_HOURS: int = 24
    BACKUP_TICK_MINUTES: int = 60

    # ── Ops tuning ───────────────────────────────────────
    REFILL_ALERT_DAYS: int = 5
    ANOMALY_SCAN_DAYS: int = 7
    STAGING_MAX_AGE_HOURS: int = 24
    INTEGRITY_BATCH: int = 25
    BACKUP_RETENTION_DAYS: int = 30
    # Optional second location (USB drive, NAS mount, synced folder) that
    # every new archive is copied to. Must already exist: an unmounted
    # drive is reported as a failure instead of filling the local disk.
    BACKUP_COPY_DIR: str = ""
    # Device sync listener (docs/SYNC.md): LAN port, and a switch to never
    # open it (tests, locked-down installs).
    SYNC_PORT: int = 8766
    SYNC_LISTEN: bool = True
    # Comma-separated base URLs to put in pairing codes instead of the
    # detected LAN addresses (port forwarding, several interfaces, tests).
    SYNC_ADVERTISE_URLS: str = ""
    # Where "Save sync file" writes (else ~/Downloads, else data/sync-exports).
    SYNC_EXPORT_DIR: str = ""
    # Sync with every reachable paired device this often while Wi-Fi sync is
    # on (0 = only when asked).
    SYNC_INTERVAL_SECONDS: int = 300
    # host:port list a device search queries instead of the LAN broadcast
    # addresses (tests, networks that drop broadcast).
    SYNC_DISCOVERY_TARGETS: str = ""
    # Tiered payload cap: uploads (attachments/backup) get v1's
    # 500MB, general API JSON 50MB.
    MAX_UPLOAD_SIZE_MB: int = 500
    MAX_REQUEST_SIZE_MB: int = 50
    RATE_LIMIT_WINDOW_SECONDS: int = 60
    RATE_LIMIT_GENERAL: int = 100
    RATE_LIMIT_AUTH: int = 10
    # Honour X-Forwarded-For / X-Real-IP only behind a reverse proxy you run.
    # Off by default: any client can send these headers, and trusting them
    # gives every request a fresh rate-limit bucket.
    TRUST_PROXY_HEADERS: bool = False

    # ── Single-process deploy ────────────────────────────
    # SERVE_FRONTEND=true makes the backend serve the built SPA same-origin
    # so httpOnly cookies stay first-party.
    SERVE_FRONTEND: bool = False
    FRONTEND_DIST: str = "frontend"

    ACCESS_TOKEN_MINUTES: int = 30
    REFRESH_TOKEN_DAYS: int = 7

    @property
    def is_production(self) -> bool:
        return self.APP_ENV == "production"

    def model_post_init(self, __context) -> None:  # noqa: ANN001
        if self.is_production:
            if not self.SECRET_KEY or not self.ENCRYPTION_KEY:
                raise RuntimeError("Production requires SECRET_KEY and ENCRYPTION_KEY to be set.")
            self.DEBUG = False


@lru_cache
def get_settings() -> Settings:
    return Settings()
