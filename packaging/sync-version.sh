#!/usr/bin/env bash
# sync-version.sh — propagate the version from the source of truth
# (backend/pyproject.toml [project] version) to every consumer:
#
#   frontend/package.json     "version"          (+ npm lockfile refresh)
#   desktop/Cargo.toml        [package] version  (desktop shell crate)
#   server/Cargo.toml         [package] version  (Rust backend, Android)
#   desktop/tauri.conf.json   "version"          (Tauri bundle / updater version)
#
# …plus the project's own entry in frontend/package-lock.json,
# backend/uv.lock, desktop/Cargo.lock and server/Cargo.lock.
#
# Usage: packaging/sync-version.sh [--dry-run]
#   --dry-run  print what would change without writing anything; exits 1
#              when something is out of sync (CI uses this as the check)
# Works from any working directory.
set -euo pipefail

DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

VERSION="$(sed -nE 's/^version[[:space:]]*=[[:space:]]*"([^"]+)".*/\1/p' \
    "$ROOT/backend/pyproject.toml" | head -n1)"
if [ -z "$VERSION" ]; then
    echo "ERROR: could not read version from backend/pyproject.toml" >&2
    exit 1
fi
echo "Source of truth: backend/pyproject.toml -> $VERSION"

changed=0
sync_file() { # sync_file <path> <sed-expr>
    local file="$1" expr="$2"
    if [ ! -f "$file" ]; then
        echo "ERROR: missing $file" >&2
        exit 1
    fi
    if [ "$DRY" = 1 ]; then
        if sed "$expr" "$file" | cmp -s - "$file"; then
            echo "  ok (already $VERSION): ${file#$ROOT/}"
        else
            echo "  would update: ${file#$ROOT/}"
            changed=1
        fi
    else
        sed -i "$expr" "$file"
        echo "  updated: ${file#$ROOT/}"
    fi
}

echo "── frontend/package.json ──"
sync_file "$ROOT/frontend/package.json" \
    "s/\"version\": \".*\"/\"version\": \"$VERSION\"/"

echo "── desktop/Cargo.toml ──"
sync_file "$ROOT/desktop/Cargo.toml" \
    "0,/^version = \".*\"/s//version = \"$VERSION\"/"

echo "── server/Cargo.toml ──"
sync_file "$ROOT/server/Cargo.toml" \
    "0,/^version = \".*\"/s//version = \"$VERSION\"/"

echo "── desktop/tauri.conf.json ──"
if [ "$DRY" = 1 ]; then
    CURRENT="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' \
        "$ROOT/desktop/tauri.conf.json")"
    if [ "$CURRENT" = "$VERSION" ]; then
        echo "  ok (already $VERSION): desktop/tauri.conf.json"
    else
        echo "  would update: desktop/tauri.conf.json ($CURRENT -> $VERSION)"
        changed=1
    fi
else
    python3 - "$VERSION" "$ROOT/desktop/tauri.conf.json" <<'PY'
import json, pathlib, sys
version, path = sys.argv[1], pathlib.Path(sys.argv[2])
conf = json.loads(path.read_text())
conf["version"] = version
path.write_text(json.dumps(conf, indent=2) + "\n")
print(f"  updated: desktop/tauri.conf.json")
PY
fi

echo "── lockfiles ──"
# Patched in place, never via the package managers: `npm --package-lock-only`
# resolves every platform variant (incl. tailwindcss-oxide-wasm32-wasi, which
# npm refuses to fetch), and a stale uv.lock / Cargo.lock gets rewritten
# mid-build, leaving the tree dirty for the .deb build's clean-tree check.
if ! python3 - "$VERSION" "$ROOT" "$DRY" <<'PYEOF'
import json, re, sys
from pathlib import Path

version, root, dry = sys.argv[1], Path(sys.argv[2]), sys.argv[3] == "1"
pending = False

def report(rel: str, old: str, new: str) -> None:
    global pending
    if old == new:
        print(f"  ok (already {version}): {rel}")
        return
    pending = True
    if dry:
        print(f"  would update: {rel}")
    else:
        (root / rel).write_text(new)
        print(f"  updated: {rel}")

rel = "frontend/package-lock.json"
old = (root / rel).read_text()
lock = json.loads(old)
lock["version"] = version
lock["packages"][""]["version"] = version
report(rel, old, json.dumps(lock, indent=2) + "\n")

# The project's own entry: the version line right after its name.
for rel, name in (("backend/uv.lock", "health-manager"),
                  ("desktop/Cargo.lock", "health-manager-desktop"),
                  ("desktop/Cargo.lock", "hm-server"),
                  ("server/Cargo.lock", "hm-server")):
    old = (root / rel).read_text()
    new = re.sub(rf'(name = "{name}"\nversion = ")[^"]+(")',
                 rf"\g<1>{version}\g<2>", old, count=1)
    report(rel, old, new)

sys.exit(1 if dry and pending else 0)
PYEOF
then
    changed=1
fi

if [ "$DRY" = 0 ]; then
    echo "✔ Version synced to $VERSION"
elif [ "$changed" = 0 ]; then
    echo "✔ Dry run: everything already at $VERSION"
else
    echo "✘ Dry run: out of sync (run packaging/sync-version.sh to apply)" >&2
    exit 1
fi
