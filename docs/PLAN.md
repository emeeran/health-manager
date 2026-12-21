# health-manager — Clean-Room Build Plan

Rebuild of the Family Health Manager (backend + frontend) from the
replication blueprint in the original repo's `docs/REPLICATION.md`.
No source is copied — contracts below are the single source of truth for both
ends until superseded.

## Contracts (pinned)

- **API**: FastAPI, all routers under `/api/v1`. Errors: FastAPI default
  `{"detail": ...}`.
- **Auth**: httpOnly cookies. `access_token` (30 min, path=/) + `refresh_token`
  (7 days, path=/api/v1/auth). Argon2 password hashes. HS256 JWTs with `jti`.
  Refresh rotation with family revocation on replay (`refresh_tokens.family_id`,
  30 s grace for concurrent tabs).
  Bearer header fallback accepted. No 2FA.
- **Env**: `APP_ENV` (development|production), `SECRET_KEY`,
  `ENCRYPTION_KEY` (dev: derived from SECRET_KEY), `DATABASE_URL`
  (sqlite+aiosqlite), `CORS_ORIGINS`, `ALLOW_REGISTRATION` (unset = first account only), `BACKUP_COPY_DIR`,
  `TRUST_PROXY_HEADERS` (default off: X-Forwarded-For ignored).
  Production hard-requires SECRET_KEY + ENCRYPTION_KEY.
- **DB**: async SQLAlchemy 2.0, SQLite WAL default. Alembic from Phase 2
  (Phase 1 uses metadata.create_all).
- **Frontend**: React 19 + Vite + TS strict + Tailwind v4 (CSS-first) +
  react-router v7 + SWR. API client: cookie credentials, single-flight
  refresh on 401, 30 s timeout.
- **Version source of truth**: `backend/pyproject.toml`.
- **Device sync** (`/api/v1/sync/*`, LAN listener `/sync/v1/*` on
  `SYNC_PORT`, `.hmsync` files, changeset format 1): pinned in
  `docs/SYNC.md`. Env: `SYNC_PORT` (8766), `SYNC_LISTEN`,
  `SYNC_ADVERTISE_URLS`, `SYNC_EXPORT_DIR`, `SYNC_INTERVAL_SECONDS` (300),
  `SYNC_DISCOVERY_TARGETS`. Both backends implement host
  and client.

## Scope (2026-12-07 debloat)

Kept: members, records/visits + attachments, providers, conditions,
allergies, medications + dosing/adherence, labs, vitals, reminders (as
in-app notifications), notifications, dashboard, backup/restore
(instance admin = first registered account), scheduler. Added:
appointments (`/members/{id}/appointments`, `/appointments/upcoming`,
day-before notification job); lab trends
(`/members/{id}/labs/trends`, grouping in `services/lab_trends.py`) and the
condition page (`/members/{id}/conditions/{cid}/overview`,
`condition_episodes.tracked_labs`); record scanning (on-device OCR +
rule parsing in `frontend/src/lib/scan/`) with an optional, off-by-default AI
step (`/scan-ai/settings|models|extract`; Ollama, OpenAI-compatible or
Anthropic; config + encrypted key in `households.settings_json["scan_ai"]`;
`/extract` takes `{text, images?}`, images = up to 6 base64 JPEG pages so a
vision model can read handwriting).
Removed: other AI (extraction, chat, RAG, reports, audit, crawlers),
cross-member search (plaintext `search_mirror` + FTS5 index; migration `fe5f6a7b8c9d`),
2FA, share links, web push, Redis rate limiting, security audit log,
household invitations/roles, insurance, growth, immunizations/vaccinations,
preventive care, symptoms, voice memos, FHIR/Apple Health import, Jan
Aushadhi, server packaging (systemd/Caddy .deb) and the desktop auto-updater.
Migration `fa1b2c3d4e5f` drops their tables/columns; earlier migrations are
unchanged. The desktop .deb itself was restored in 2.0.0.

Android (2026-12-13, offline app): Python can't run in an APK, so the
backend is being ported to Rust (`server/`, crate hm-server) and runs
in-process in the Android build of the Tauri shell (`desktop/src/mobile.rs`).
Same API contract, same SQLite format (alembic head schema, Fernet columns,
argon2/JWT compatible), unchanged frontend compiled in. `backend/tests`
is the parity suite (`HM_PARITY_SERVER`); status in `server/README.md`.

## Phases

| # | Phase | Contents | Gate |
|---|---|---|---|
| 0 | Scaffold ✅ | repo layout, dev.sh, lefthook, Makefile, .env.example, README/CLAUDE.md | `dev.sh` boots both ends |
| 1 | Foundations ✅ | config/db/encryption/security core, auth (register/login/refresh/logout/me), members CRUD, health endpoints, frontend shell + auth pages + members page, tests green | pytest + vitest + tsc clean |
| 2 | Data model ✅ | full model set (records, medications, labs, vitals, conditions, allergies, adherence), alembic baseline + migration discipline, attachments (content-addressed, Fernet at rest), records CRUD + upload | coverage ≥ 70% new code (achieved 92%) |
| 3 | Files & views ✅ | thumbnails, PDF handling, record detail UI, timeline, dedup | e2e upload flow (Playwright, passing) |
| 4 | AI (removed 2026-12) | provider abstraction (Ollama first, then cloud), extraction SSE, verification, prompts | golden-doc eval harness (F1 ≥ 0.70/doc, deterministic fake provider; `--real-ai` mode) |
| 5 | Health tracking | vitals time-series + charts, labs, pillbox/adherence, PRN/taper/cycle dosing, reminders | — |
| 6 | Desktop & packaging (server .deb + updater removed 2026-12; desktop .deb restored in 2.0.0) | Tauri 2 shell + PyInstaller onedir sidecar; server .deb, systemd units, Caddyfile | both .debs build (server deb's staged venv runs; frozen sidecar serves SPA + passes auth; desktop deb embeds the sidecar resource) |
| 7 | Breadth ✅ | 2FA, share links, backup/restore + root restore pipeline, chat, web push, reports/insights (smart report + pre-consultation), RAG grounding (local FTS5 index, seeded from your own PDF), scheduler jobs (missed-dose sweep, reminder dispatch + push, token prune) | 107 backend tests; RAG + reports verified live against Ollama |

## Non-negotiables carried over

- Never pip directly; `uv` only. Never commit `.env`. Feature branches only.
- SSE only for streaming (no WebSockets). Cookie auth end-to-end.
- SQLite `foreign_keys` deliberately OFF (replicating original behaviour).
- Encryption: `ENCRYPTION_KEY` independent of `SECRET_KEY`.
- lefthook strips AI trailers; conventional commits.
