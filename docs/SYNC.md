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

## Pairing ("Add a device")

Like Bluetooth numeric comparison; nothing to scan or type:

1. Both devices tap **Add a device**: `POST /api/v1/sync/pairing-mode
   {"on": true}` (household admin) turns Wi-Fi sync on and, for five
   minutes, lets the device be picked (`{"on": false}` cancels).
2. Each lists the devices it finds (`GET /api/v1/sync/discover`, see
   Discovery); the person taps the other one: `POST /api/v1/sync/pair
   {"address"}` (a discovered URL, or a typed `192.168.1.20[:port]` when
   discovery is blocked).
3. The picking device sends `POST /sync/v1/pair {device_id, name, urls,
   pub}` to the other's listener (refused with 403 unless it is in pairing
   mode); it answers `{device_id, name, pub}`. Both hold an X25519
   exchange and derive, with HKDF-SHA256 over the shared secret
   (salt = SHA-256 of `"hmsync-pair-v1|<initiator id>|<responder id>|" +
   initiator pub + responder pub`, info `hmsync-pair-v1`, 36 bytes): the
   Fernet sync key (first 32 bytes) and a 6-digit number (last 4 bytes,
   big-endian, mod 10⁶). Status (`pairing.session`) shows the number on
   both screens.
4. The person checks the numbers match and taps **Numbers match** on each:
   `POST /api/v1/sync/pair/confirm` saves the peer and tries a first sync,
   which succeeds once both sides have confirmed (`synced` is null before).

A device in the middle would end up with different numbers on the two
screens. The key never travels. Sessions are in memory, one at a time,
five minutes at most. Both backends pin the derivation with the same test
vector (`test_pairing_derivation_vector`, `sync_pairing.rs`).

Without a shared network, the code flow still works: `POST
/api/v1/sync/pairing` returns `hmsync1:<base64url(JSON {device_id, name,
key, urls})>` to copy to the other device, which pastes it into `POST
/api/v1/sync/peers {"code"}`; the first sync file from it completes the
pairing (the pending peer's key decrypts it). Re-pairing a device replaces
its key and restarts its marks (merging is idempotent).

## Discovery

With Wi-Fi sync on, a device answers UDP datagrams `hmsync-discover-v1` on
`SYNC_PORT` with `{"hmsync": 1, device_id, name, port, pairing}`. A search
sends the query to 255.255.255.255 and each LAN address's /24 broadcast
(or to `SYNC_DISCOVERY_TARGETS`, `host:port,…`), collects answers for
1.2 s, and builds each URL from the answer's source address and `port`.
Network sync uses it too: when a peer's stored addresses all fail (DHCP
moved it), it searches for the peer's device id and remembers the new
address.

## Automatic sync

While Wi-Fi sync is on, each device syncs with every paired device every
`SYNC_INTERVAL_SECONDS` (default 300; 0 = only when asked). One sync runs
at a time per device: the timer, **Sync now** and the first sync after
pairing share a lock. Unreachable devices just get `last_error` set.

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
| GET | `/sync/status` | device id/name, Wi-Fi sync on/off + listener urls, peers, `auto_sync_seconds`, `pairing {active, seconds_left, session}` |
| PUT | `/sync/settings` | `{device_name?, lan_enabled?}` (household admin) |
| POST | `/sync/pairing-mode` | `{on}` → status ("Add a device" for 5 min) |
| GET | `/sync/discover` | `{devices: [{device_id, name, url, pairing, paired}]}` |
| POST | `/sync/pair` | `{address}` → status with `pairing.session` (6-digit `code`) |
| POST | `/sync/pair/confirm` | numbers match → `{peer, synced}` |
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
