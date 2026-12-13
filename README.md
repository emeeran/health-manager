# Family Health Manager

Self-hosted, privacy-first health record manager for you and your family:
chronic conditions, doctor visits, lab results, prescriptions with a dosing
engine, vitals and lab trends, appointments (with a day-before notification),
and reminders.

Each condition has its own page (Conditions → Open): trends for the tests it
is tracked by (suggested from its name / ICD-10 code, or chosen by you), its
linked medications and visits, and the next appointments. Lab trends group
results across name variants ("TLC" / "Total WBC Count"), convert count units
(cells/cu.mm vs ×10³/µL) and drop duplicate imports; rows holding several
values (panels) are listed but not charted.

## Stack

| Layer    | Technology                                                    |
|----------|---------------------------------------------------------------|
| Backend  | Python 3.11+, FastAPI, SQLAlchemy 2, Alembic, SQLite          |
| Frontend | React 19, Vite, TypeScript strict, Tailwind v4, SWR, React Router 7, PWA |
| Packages | uv (Python — never pip), npm (Node)                           |

## Run (development)

```bash
./dev.sh          # backend :8000 + frontend :3000 (auto port-pick)
```

First time:

```bash
cp backend/.env.example backend/.env
# set SECRET_KEY: python3 -c "import secrets; print(secrets.token_urlsafe(32))"
# set ENCRYPTION_KEY: python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
cd backend && uv sync && cd ../frontend && npm ci
```

`SECRET_KEY` signs sessions; `ENCRYPTION_KEY` encrypts PHI at rest — they
are independent on purpose and both must be set.

## Accounts

The first account registered on an instance is its admin: only the admin
can create, download or restore backups (archives hold every household's
data). Registration then closes; set `ALLOW_REGISTRATION=true` in
`backend/.env` to let someone else sign up, and remove it afterwards. Family members are profiles under an account, not separate logins.

## Backup & restore

Settings → Data creates encrypted archives in `backend/data/backups/`
(daily by default). Set `BACKUP_COPY_DIR` in `backend/.env` to a folder on
another disk (USB drive, NAS mount, synced folder) and every new archive is
also copied there, with the same 30-day pruning. The folder must already
exist; if it is missing (e.g. the drive is unplugged) the local backup is
still made, the admin gets a notification, and Settings → Data shows the
failure. Restoring from Settings queues the archive; it is applied the next
time the backend starts (restart `./dev.sh`, or quit and reopen the desktop
app), before migrations run. The archive is decrypted and its database
integrity-checked before live data is touched; a failed restore leaves the
current data as it was and Settings → Data shows why. The previous database
is kept as `data/backups/backup_prerestore_*.db`.

Archives and the database are encrypted with `ENCRYPTION_KEY`: keep a copy
of it (desktop: `config.env`) somewhere other than the data folder — without
it no backup can be read. The backend refuses to start if the configured key
cannot decrypt the existing data.

## Desktop app (.deb)

```bash
packaging/build-desktop-deb.sh             # needs a committed (clean) tree
HM_CLEAN_CARGO=1 packaging/build-desktop-deb.sh   # also rebuild Rust from scratch
sudo apt install ./desktop/target/release/bundle/deb/*_2.0.0_amd64.deb
```

The app window starts a bundled backend on 127.0.0.1 and keeps its data in
`~/.local/share/com.healthmanager.v2/` (`data/health.db`, attachments,
backups; secrets in `config.env`, where settings such as `BACKUP_COPY_DIR`
can be added). There is no auto-updater: install a newer .deb to upgrade.
Restores requested from Settings are applied when the app is next opened.

## Test & lint

```bash
make test          # backend suite + frontend suite
make coverage      # both suites with the coverage ratchets enforced
make e2e           # Playwright suite (spins up both servers)
make lint          # ruff + mypy + eslint + tsc
```

## Layout

- `backend/` — FastAPI app (`app/core`, `app/models`, `app/routers`,
  `app/schemas`, `app/services`); Alembic migrations run on every boot
- `frontend/` — React SPA (`src/lib/api-client.ts` is the only fetch
  caller) + Playwright e2e in `frontend/e2e`
- `docs/PLAN.md` — pinned contracts
