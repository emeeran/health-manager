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
