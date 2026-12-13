# hm-server — Rust port of the backend (for Android)

Python can't run inside an Android app, so the Android build of the Tauri
shell (`desktop/`, `src/mobile.rs`) runs this crate in-process instead of the
PyInstaller sidecar. It serves the same `/api/v1` contract (docs/PLAN.md)
over a SQLite database in the **same on-disk format** as `backend/`:

- schema = alembic head `fe5f6a7b8c9d` (`schema/head.sql`, generated from
  `alembic upgrade head`); other revisions are refused, never guessed at;
- UUIDs CHAR(32) hex, naive-UTC datetimes, Fernet-encrypted columns,
  passlib-compatible argon2 hashes, PyJWT-compatible HS256 tokens;
- data dir layout `config.env` + `data/health.db` + `data/attachments/`.

So a data directory (or a backup) moves between desktop and phone unchanged.
The frontend is untouched: it is compiled into the binary
(`--features embed-frontend`) and served same-origin.

## Run

```bash
cargo run                       # same env vars as backend/ (SECRET_KEY, DATABASE_URL, …)
HM_PORT=8001 cargo run          # HM_PORT / HM_HOST pick the listen address
cargo test                      # unit tests
```

## Parity suite

`backend/tests` doubles as the conformance suite. With `HM_PARITY_SERVER`
set, the `client` fixture talks HTTP to this binary (started on the same
DATABASE_URL, keys and STORAGE_PATH as the test process) instead of the
Python app; tests marked `python_only` are skipped.

```bash
cargo build --release --manifest-path server/Cargo.toml
cd backend && HM_PARITY_SERVER=../server/target/release/hm-server \
  uv run pytest tests/test_auth.py tests/test_members.py tests/test_health.py
```

## Port status

| Python router | Status |
|---|---|
| health, auth (incl. per-username login throttle), household, members | ported, parity tests pass |
| providers, member_emergency, member_history | ported, parity tests pass |
| records, attachments (+ thumbnails, dedup) | ported, parity tests pass |
| vitals, labs (+ trends, reference ranges), conditions, allergies, appointments | ported, parity tests pass |
| medications, adherence, reminders, notifications | ported, parity tests pass |
| dashboard, database (maintenance), backup/restore | ported, parity tests pass |
| scheduler jobs | ported; covered by Rust unit tests (the Python job tests call Python directly) |

Backup archives are interchangeable: an archive made by either backend
restores in the other (checked by hand: Rust archive → Python
`validate_archive`/`extract_archive`, Python archive → Rust startup restore).
Tests marked `python_only` patch Python internals (paths, settings, the
storage root) that a separate server process cannot see.

`assets/reference_ranges.json` is `app.core.reference_ranges.all_ranges()`
dumped as JSON; re-export it when the Python table changes.

Not ported on purpose: per-IP rate limits and the request-size tiers
(the server listens on 127.0.0.1 inside the app only).
