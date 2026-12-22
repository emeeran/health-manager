# Health Manager

A self-hosted health record keeper for a family: members, visits and their reports, conditions,
allergies, medicines with dosing schedules, lab results with trends, vitals, appointments, reminders
and notifications, and nightly backups.

| Part | Where | Built on |
| --- | --- | --- |
| Server (Go, SQLite) and web UI (React) | `app/`, `cmd/`, `web/src/` | [groot-go](https://github.com/AshikNesin/groot-go) v0.3.0 |
| Android app (Kotlin, Compose) | `mobile/` | [groot-mobile-app](https://github.com/AshikNesin/groot-mobile-app) (55125ff) |

## Server and web

```bash
make dev      # Go server + Vite with live reload: http://localhost:5173
make test     # go vet, go test, web typecheck
make build    # the UI, then one binary in bin/health-manager
```

The first visit asks for the first (admin) account. More accounts: `POST /api/v1/auth/users` with the
`X-Admin-Auth-Key` header set to `ADMIN_AUTH_KEY`. Every account sees the same family data;
only admins see Backups and Jobs.

| Variable | What it does |
| --- | --- |
| `PORT`, `ORIGIN` | Listen port (3000) and the public URL |
| `DATABASE_URL` | SQLite file (default `data/dev.db`) |
| `UPLOADS_DIR` | Where record attachments and backups are stored |
| `JWT_SECRET_KEY`, `ADMIN_AUTH_KEY` | Session signing key; key for creating accounts |
| `TZ` | Time zone for reminders and the daily backup (defaults to the server's) |
| `PUSHOVER_USER_KEY`, `PUSHOVER_API_TOKEN` | Optional: push reminders and appointments to a phone |

Background jobs: reminders every 5 minutes, appointment alerts (next 24 h) every 15 minutes, and a
database backup at 02:30 (`VACUUM INTO`, keeps the last 14, under `backups/` in storage; admins can
also run and download one from the Backups page). To restore: stop the server, put the snapshot at
`DATABASE_URL`'s path, keep `UPLOADS_DIR/records/`, start it again.

## Android app

A client of the server: sign in with the server's address and your web account. It shows today's
medicines across the family, due reminders, upcoming appointments, each member's emergency card
(allergies, conditions, medicines, care team) and history, and notifications. Editing stays on the web.

```bash
cd mobile
pnpm install
pnpm check                                  # repo checks + Android lint and tests
cd android && ./gradlew assembleDebug       # app/build/outputs/apk/debug/app-debug.apk
```

Needs JDK 21 and the Android SDK (platform 37). Use `https://` for a server on the internet; plain
`http://` works for a server on your home network.

### Releasing the Android app

`.github/workflows/android-release.yml` builds the APK, signs it and publishes a GitHub release.

1. One time: add the repository secrets `ANDROID_KEYSTORE_BASE64` (`base64 -w0 health-manager-release.jks`),
   `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` (the values in `signing.env`).
2. Bump `VERSION_NAME` and `VERSION_CODE` in `mobile/android/version.properties` and merge.
3. Push a matching tag (`git tag v2.4.1 && git push origin v2.4.1`), or run the workflow from the Actions tab
   with the version.

Keep the signing key safe: every update must be signed with it.

## Keeping up with the boilerplates

Both boilerplates sync into this repo; only their own files change, app code is never touched.

| | Check | Apply | Conflicts | Send a fix back |
| --- | --- | --- | --- | --- |
| groot-go (repo root) | `make groot-check` | `make groot-sync` | `make groot-resolve` | `make groot-upstream` |
| groot-mobile-app (`mobile/`) | `pnpm groot:check` | `pnpm groot:sync` | `pnpm groot:resolve` | `pnpm groot:upstream` |

GitHub Actions open a sync PR for each on a schedule (`groot-sync.yml`, `mobile-sync.yml`).
groot-mobile-app is private: the mobile sync needs a token that can read it (set `GROOT_APP_ID` and
`GROOT_APP_PRIVATE_KEY` for a GitHub App installed on both repos). See `docs/groot/sync.md` and
`mobile/docs/`.
