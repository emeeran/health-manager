"""Middleware stack — wired with a single ``configure_middleware(app)``.

Ports the v1 parity set: GZip, request-id echo, defensive security headers
(CSP / nosniff / referrer-policy / frame-options; HSTS only in production),
a tiered request-size limiter, and sliding-window rate limits (general +
stricter auth tier).

Deviations from v1, deliberate:
- Rate limiting is in-memory only (single-process app).
- Limits and size caps come from the environment with v1's numbers as
  defaults (config.py is frozen this phase): RATE_LIMIT_GENERAL=100,
  RATE_LIMIT_AUTH=10, RATE_LIMIT_WINDOW_SECONDS=60, MAX_REQUEST_SIZE_MB=50,
  MAX_UPLOAD_SIZE_MB=500. Tests keep the limits effectively off by setting
  high values in tests/conftest.py; rate-limit behaviour itself is covered
  by test_ops_jobs.py against a mini app.
"""

import logging
import time
import uuid
from collections import defaultdict
from collections.abc import Callable, Awaitable

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import Response

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class TTLWindow:
    """One sliding-window hit counter per key, pruned lazily on read.

    In-memory by design (single process, no Redis). ``count`` drops
    timestamps older than the window before counting; ``record`` appends.
    """

    def __init__(self, window_seconds: float = 60.0) -> None:
        self.window_seconds = window_seconds
        self._hits: dict[str, list[float]] = defaultdict(list)

    def count(self, key: str, now: float | None = None) -> int:
        now = time.monotonic() if now is None else now
        window_start = now - self.window_seconds
        hits = self._hits[key]
        hits[:] = [ts for ts in hits if ts > window_start]
        return len(hits)

    def record(self, key: str, now: float | None = None) -> None:
        self._hits[key].append(time.monotonic() if now is None else now)
        self._prune_stale_keys()

    def retry_after(self, key: str, now: float | None = None) -> int:
        now = time.monotonic() if now is None else now
        hits = self._hits.get(key) or []
        if not hits:
            return 1
        oldest = min(hits)
        return max(1, int(oldest + self.window_seconds - now) + 1)

    def _prune_stale_keys(self) -> None:
        # Bound memory: drop fully-drained keys when the map grows large.
        if len(self._hits) > 10_000:
            now = time.monotonic()
            stale = [
                k
                for k, hits in self._hits.items()
                if not hits or max(hits) <= now - self.window_seconds
            ]
            for k in stale:
                self._hits.pop(k, None)


class SlidingWindowRateLimiter:
    """Sliding-window limiter over a :class:`TTLWindow`.

    ``limit`` is a plain attribute so tests (or runtime tuning) can lower or
    raise it without rebuilding the middleware.
    """

    def __init__(self, limit: int, window_seconds: float = 60.0) -> None:
        self.limit = limit
        self.window = TTLWindow(window_seconds)

    async def check(self, key: str) -> tuple[bool, int]:
        """(allowed, retry_after_seconds). Records the hit when allowed."""
        if self.window.count(key) >= self.limit:
            return False, self.window.retry_after(key)
        self.window.record(key)
        return True, 0


class RequestIdMiddleware(BaseHTTPMiddleware):
    """Echo a unique X-Request-ID on every response, honoring an incoming one."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = request.headers.get("x-request-id") or str(uuid.uuid4())
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        return response


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Defensive headers on every response.

    CSP allows 'self' plus what the SPA needs: 'unsafe-inline' styles
    (Tailwind/React inline styles), data:/blob: images (thumbnails), and
    same-origin-only framing so the in-app document viewer keeps working
    while foreign sites can't embed us. HSTS only when ``hsts`` is set
    (production) — dev runs plain http://localhost.
    """

    def __init__(self, app, *, hsts: bool = False):  # noqa: ANN001
        super().__init__(app)
        self._hsts = hsts

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; "
            # wasm-unsafe-eval: on-device OCR (tesseract.js) compiles WASM;
            # it allows WebAssembly only, not eval() of JavaScript.
            "script-src 'self' 'wasm-unsafe-eval'; "
            "style-src 'self' 'unsafe-inline'; "
            "font-src 'self' data:; "
            "img-src 'self' data: blob:; "
            "connect-src 'self'; "
            "frame-ancestors 'self'; "
            "base-uri 'self'; "
            "form-action 'self'",
        )
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        if self._hsts:
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        return response


# Health endpoints never rate-limit (load balancer probes are frequent).
_RATE_LIMIT_SKIP_PREFIXES = ("/api/v1/health", "/health", "/docs", "/openapi.json")


def _client_ip(request: Request) -> str:
    """Rate-limit key for the caller.

    Forwarding headers are client-controlled unless a trusted proxy sets
    them, so they count only with TRUST_PROXY_HEADERS. Then the *last*
    X-Forwarded-For hop is used — the one our proxy appended; earlier hops
    are whatever the client claimed.
    """
    if get_settings().TRUST_PROXY_HEADERS:
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            return forwarded.split(",")[-1].strip()
        real = request.headers.get("x-real-ip")
        if real:
            return real.strip()
    return request.client.host if request.client else "unknown"


# Credential-guessing entrypoints get the strict tier. Refresh/logout/me are
# called routinely by a signed-in app and use the general tier.
_AUTH_STRICT_PATHS = ("/api/v1/auth/login", "/api/v1/auth/register")


def _size_limit_bytes(path: str) -> int:
    """Tiered payload cap: uploads (extract/attachments/backup) get v1's 500MB,
    general API JSON 50MB."""
    if "/records/extract" in path or path.startswith("/api/v1/backup"):
        return get_settings().MAX_UPLOAD_SIZE_MB * 1024 * 1024
    return get_settings().MAX_REQUEST_SIZE_MB * 1024 * 1024


def configure_middleware(app: FastAPI, *, hsts: bool | None = None) -> None:
    """Install the full middleware stack on *app*.

    Order (add_middleware prepends, so the last-added runs first on the way
    out): gzip → size-limit+rate-limit → request-id → security headers,
    giving every response — including 429/413 — a request id and the
    defensive headers.
    """
    settings = get_settings()
    if hsts is None:
        hsts = settings.APP_ENV == "production"

    app.add_middleware(GZipMiddleware, minimum_size=1000)

    # Rate limiters live on app.state so tests can retune limits in place.
    window = get_settings().RATE_LIMIT_WINDOW_SECONDS
    app.state.general_rate_limiter = SlidingWindowRateLimiter(
        get_settings().RATE_LIMIT_GENERAL, window
    )
    app.state.auth_rate_limiter = SlidingWindowRateLimiter(get_settings().RATE_LIMIT_AUTH, window)
    # Per-username login attempts, across all IPs (see routers/auth.login).
    app.state.login_user_rate_limiter = SlidingWindowRateLimiter(
        get_settings().RATE_LIMIT_AUTH, window
    )
    app.state.rate_limit_backend = "memory"

    @app.middleware("http")
    async def size_limit_and_rate_limit(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        path = request.url.path
        if path.startswith(_RATE_LIMIT_SKIP_PREFIXES):
            return await call_next(request)

        content_length = request.headers.get("content-length")
        if content_length:
            try:
                limit = _size_limit_bytes(path)
                if int(content_length) > limit:
                    return JSONResponse(
                        status_code=413,
                        content={
                            "status_code": 413,
                            "error": "payload_too_large",
                            "message": (f"Request body exceeds {limit // (1024 * 1024)}MB limit"),
                        },
                    )
            except (ValueError, TypeError):
                pass

        ip = _client_ip(request)
        limiter: SlidingWindowRateLimiter
        key: str
        if path in _AUTH_STRICT_PATHS:
            limiter = request.app.state.auth_rate_limiter
            key = f"auth:{ip}"
        else:
            limiter = request.app.state.general_rate_limiter
            key = f"ip:{ip}"
        allowed, retry_after = await limiter.check(key)
        if not allowed:
            return JSONResponse(
                status_code=429,
                content={
                    "status_code": 429,
                    "error": "rate_limit_exceeded",
                    "message": "Rate limit exceeded. Please try again later.",
                    "retry_after": retry_after,
                },
                headers={"Retry-After": str(retry_after)},
            )
        return await call_next(request)

    app.add_middleware(RequestIdMiddleware)
    app.add_middleware(SecurityHeadersMiddleware, hsts=hsts)
