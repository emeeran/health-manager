# Agent guide

A Go app built on groot-go: the Go twin of groot (same `/api/v1`, same UI).

## Layout

- **`app/`, `cmd/`, `web/src/`: the app.** Yours to change.
- **`groot/`: groot's packages in Go**, laid out like groot's workspace: `groot/core/*` is `@groot/core/*`, `groot/jobs` is `@groot/jobs`, `groot/ai` is `@groot/ai`. Synced from groot-go (`docs/groot/sync.md`).
  - Fix bugs here, then send the fix back with `make groot-upstream`.
  - Never import `app/` from `groot/`.
- **`web/vendor/groot/`: groot's React UI.** Vendored and synced.
  - Don't edit it. Change behaviour from `web/src` and the shell's config.
- **`.groot/`: the sync tool.**

## Commands

- `make test`: go vet, go test (the sync tool's included), web typecheck.
- `make build`: the UI, then the binary, into `bin/`.
- `make dev`: the Go server on :3000 and Vite on :5173.
- `make groot-check` / `groot-sync` / `groot-resolve` / `groot-upstream`.

## Rules

- **API contract:** match groot's `/api/v1` (paths, JSON fields, status codes, error codes and messages).
  - The vendored UI depends on it.
  - groot's source is the reference.
- **Errors and validation:**
  - Handlers return errors (`api.NotFound("Todo not found")`).
  - Bodies are parsed with `api.Parse` and validated with `api.Fields` (groot's `{field: [messages]}` shape).
- **Timestamps:** stored as Unix milliseconds; sent as `api.Time` (JavaScript ISO strings).
- **Migrations:** never edit one that has shipped; add the next number.
  - App tables live in `app/migrations` (table `migrations`).
  - Kit tables live in `groot/core/schema/migrations` (table `groot_migrations`).
- **Tests:**
  - Call the real handler or function with a real SQLite file in `t.TempDir()`, and assert what a caller sees.
  - Expected values are literals.
  - Mock only what the process doesn't own: the clock and remote HTTP.
- **Dependencies:** standard library first. A new Go dependency needs a reason in the PR.

## This app: Health Manager

- **Server:** `app/` holds the health domain; its terms are in `GLOSSARY.md`. `resource.go` is a spec-driven CRUD
  (one `resource` per table in `resources.go`; references are member-scoped, rules speak column names); routes
  are mounted in `health.go`. The dose schedule (`scheduleFor`) is in `dosing.go`, lab history and the dashboard
  in `insights.go`, attachments and their file cleanup in `attachments.go`, jobs in `jobs.go`, backups in
  `backup.go`. Schema: `app/migrations/001-health.sql`.
- **Wire fixtures:** `app/testdata/wire/*.json` are the real responses Android parses, written by
  `TestWireGolden` (`go test ./app -run WireGolden -update-wire`) and read by the Android `HealthApiTest`.
- **Web:** pages in `web/src/pages`, shared form/list/chart components in `web/src/components`, API hooks and
  field specs in `web/src/lib/health.ts`. `web/src/app.css` adds `@source "."` so Tailwind scans `web/src`.
- **Android:** `mobile/` is a groot-mobile-app child with its own `AGENTS.md`; follow it there. It talks to the
  server's `/api/v1` with a bearer token, so API changes that drop or rename fields break it: check
  `mobile/android/app/src/main/kotlin/groot/mobile/data/Parsers.kt`.
- Two boilerplates sync into this repo; see the README's sync table.
