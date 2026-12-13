# Device sync (desktop ⇄ mobile)

Two-way merge of one household's data between paired installs (desktop
Python backend, Android Rust backend, or any mix), over the local network
or through a sync file. Both backends implement every part below; the
parity suite covers the HTTP API and a cross-backend test syncs a Python
install with a Rust one.

## What syncs

Rows of: `family_members`, `providers`, `provider_assignments`,
`health_records`, `attachments` (+ their files), `lab_results`,
`vital_measurements`, `medications`, `allergies`, `condition_episodes`,
`appointments`, `reminders`.

Not synced (device-local): users, households, household_members,
refresh_tokens, notifications, backups, sync tables. Each device keeps its
own accounts; `household_id` of incoming members/providers is rewritten to
the local household the peer was paired into.

## Change tracking (migration `a0c1d2e3f4a5`)

- Every synced table gets `sync_updated_at TEXT` (UTC
  `YYYY-MM-DD HH:MM:SS.SSS`), backfilled to the migration time.
- SQLite triggers keep it current without touching any route:
  - after INSERT with NULL `sync_updated_at` → set to now;
  - after UPDATE that did not itself change `sync_updated_at` → set to now
    (sync applies remote rows with their own timestamp, so they are not
    re-stamped);
  - after DELETE → upsert `sync_tombstones(table_name, row_id, deleted_at)`.
- `sync_meta(key, value)`: `device_id`, `device_name`, `lan_enabled`.
- `sync_peers`: one row per paired device (see below); pending pairings are
  peers with `device_id` NULL until the other side first talks to us.

## Merge rule

Last writer wins per row, by `sync_updated_at` (ties keep the local row).
A tombstone deletes the local row unless the local row is newer; an
incoming row is skipped when a local tombstone for it is at least as new.
Unique-key collisions other than `id` (two devices assigning the same
provider to the same member) keep the local row. Attachment files are
content-addressed, so they never conflict.

## Changeset

```json
{"format": 1, "from_device": "...", "from_name": "...",
 "generated_at": "<sender clock, taken before reading>",
 "ack": "<latest generated_at the sender has applied from the receiver, or null>",
 "rows": {"<table>": [{"<column>": <value>, ...}]},
 "tombstones": [{"table": "...", "row_id": "...", "deleted_at": "..."}]}
```

Values are the stored column values with encrypted columns decrypted
(each device re-encrypts with its own key). A sender includes rows and
tombstones newer than `sent_ack − 5 s` for that peer, scoped to the paired
household (tombstones are not scoped: ids are random UUIDs).

Per peer each side stores `recv_mark` (newest `generated_at` applied from
the peer — sent back as `ack`) and `sent_ack` (newest `ack` received —
where the next export starts). Lost messages only cause re-sends; applying
a changeset twice is a no-op. The 5 s overlap (commits racing the export)
means rows written just before a sync are sent again next time and skipped
by the receiver as not newer — they show up as `skipped`, never `received`.

## Pairing

`POST /api/v1/sync/pairing` (household admin) creates a pending peer with a
fresh sync key and returns a pairing code
`hmsync1:<base64url(JSON {device_id, name, key, urls})>`, shown as a QR
code and as text. `urls` lists `http://<lan-ip>:<port>` of this device's
sync listener.

`POST /api/v1/sync/peers` with `{"code": ...}` on the other device stores
the peer and, if reachable, says hello over the network
(`POST /sync/v1/hello`) so the first device learns its id. Without a
network, the first sync file from it completes the pairing (the pending
peer's key decrypts it).

Creating a code or adding a peer also turns Wi-Fi sync on, on that
device, so either side can start a sync later. Re-adding a device that is
already paired replaces its key and restarts its marks (merging is
idempotent, so the next sync just re-sends and skips).

The sync key never travels over the network. On the phone the code is
scanned with the camera (tauri-plugin-barcode-scanner; the Android config
grants the page at `http://127.0.0.1:*` only the scanner permissions) or
pasted.

## Network sync

Each device can run a sync listener on `0.0.0.0:SYNC_PORT` (default 8766),
on while Wi-Fi sync is enabled. It serves only `/sync/v1/*`; every request
and response body is a Fernet token under the pair's sync key (header
`X-Sync-Device: <sender id>` picks the key), so the listener exposes
nothing to anyone without the key. Tokens carry no TTL: Fernet's TTL check
also refuses tokens more than 60 s "in the future", which would break sync
between devices whose clocks differ by a minute, and a replayed message
gains nothing (replies are sealed to the pair key; re-applying a changeset
is a no-op). `SYNC_LISTEN=false` never opens the listener;
`SYNC_ADVERTISE_URLS` (comma-separated) replaces the detected LAN address
in pairing codes.

- `POST /sync/v1/hello` — completes a pending pairing.
- `POST /sync/v1/exchange` — body: the caller's changeset; the host
  applies it and answers with its own changeset plus `need_blobs`
  (content hashes of attachments it has rows for but no file).
- `GET /sync/v1/blob/{hash}` / `PUT /sync/v1/blob/{hash}` — one
  attachment file (plaintext inside the Fernet token).

`POST /api/v1/sync/peers/{id}/sync` runs one exchange plus blob transfers
from the app.

## Sync file

`GET /api/v1/sync/peers/{id}/file` → `<name>.hmsync`: an uncompressed tar
of `changeset.json.fernet` and `blobs/<hash>.fernet` (each Fernet under
the sync key). `POST /api/v1/sync/import` (multipart `file`) applies one;
the sender is identified by trying the paired keys.

The phone's webview can't download, so the app there calls
`POST /api/v1/sync/peers/{id}/export` instead: the backend writes the file
into the first writable folder of `SYNC_EXPORT_DIR`, Downloads
(`/storage/emulated/0/Download/HealthManager` on Android) and
`data/sync-exports`, and returns `{path, filename, sent}`.

## App API (both backends)

| Method | Path | |
|---|---|---|
| GET | `/sync/status` | device id/name, Wi-Fi sync on/off + listener urls, peers |
| PUT | `/sync/settings` | `{device_name?, lan_enabled?}` (household admin) |
| POST | `/sync/pairing` | new pending peer → `{peer, code, urls}` (household admin) |
| POST | `/sync/peers` | `{code}` → `{peer, reachable}` (household admin) |
| DELETE | `/sync/peers/{id}` | unpair (household admin) |
| POST | `/sync/peers/{id}/sync` | network sync now → summary |
| GET | `/sync/peers/{id}/file` | download a sync file |
| POST | `/sync/peers/{id}/export` | save a sync file on this device → `{path, filename, sent}` |
| POST | `/sync/import` | apply a sync file → `{peer, received, skipped}` |

Summary: `{"sent": {"rows", "tombstones", "blobs"}, "received": {"rows",
"tombstones", "blobs"}, "skipped": n, "at": "..."}`.

Errors the person can act on are `{"detail": ...}`: 400 for codes and
files, 502 when the other device can't be reached or refuses (also stored
as the peer's `last_error`), 409 when a device is paired to another
household on this install.

## Tests

- `backend/tests/test_sync.py` — API surface (also run against the Rust
  server in the parity suite) and merge rules.
- `backend/tests/test_sync_cross.py` — two real server processes with
  separate keys syncing over the network and by file, including file-only
  pairing: Python ⇄ Python, and Python ⇄ Rust in both pairing directions
  when `server/target/release/hm-server` (or `HM_PARITY_SERVER`) exists.
