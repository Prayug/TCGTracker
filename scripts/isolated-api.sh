#!/usr/bin/env bash
# Start an isolated API instance for local development and tests.
#
#   scripts/isolated-api.sh <name> <port> [snapshot|empty|/abs/path/to.db]
#
# Each instance gets its own directory under .isolated/run/<name>/ with a
# private database, mail sink and log. "snapshot" clones
# .isolated/snapshot/tcg-prices.db (copy-on-write on APFS), "empty" starts from
# a fresh schema, and a path clones that file. The live backend, its database
# and port 3001 are never touched: the server refuses to boot on them.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NAME="${1:?usage: isolated-api.sh <name> <port> [snapshot|empty|/path/to.db]}"
PORT="${2:?port required (not 3001)}"
SOURCE="${3:-snapshot}"
RUN="$ROOT/.isolated/run/$NAME"
DB="$RUN/tcg.db"
mkdir -p "$RUN/storage"

clone() {
  # APFS clone when available, plain copy otherwise.
  cp -c "$1" "$2" 2>/dev/null || cp "$1" "$2"
  chmod u+w "$2"
}

CREATE=0
case "$SOURCE" in
  snapshot)
    SNAP="$ROOT/.isolated/snapshot/tcg-prices.db"
    if [ ! -f "$DB" ]; then
      [ -f "$SNAP" ] || { echo "No snapshot at $SNAP. See docs/moonshot/OPERATIONS.md." >&2; exit 1; }
      clone "$SNAP" "$DB"
    fi
    ;;
  empty)
    CREATE=1
    ;;
  *)
    if [ ! -f "$DB" ]; then
      [ -f "$SOURCE" ] || { echo "No database at $SOURCE" >&2; exit 1; }
      clone "$SOURCE" "$DB"
    fi
    ;;
esac

[ -f "$ROOT/packages/shared/dist/index.js" ] || npm run build --prefix "$ROOT/packages/shared" >/dev/null

cd "$ROOT/backend"
exec env \
  TCG_ISOLATED=1 \
  TCG_ISOLATED_CREATE_DB="$CREATE" \
  TCG_ISOLATED_STORAGE="$RUN/storage" \
  DATABASE_PATH="$DB" \
  PORT="$PORT" \
  HOST=127.0.0.1 \
  CORS_ORIGIN="${CORS_ORIGIN:-http://localhost:5183,http://127.0.0.1:5183,http://localhost:4173,http://127.0.0.1:4173}" \
  RATE_LIMIT_MAX_REQUESTS="${RATE_LIMIT_MAX_REQUESTS:-1000000}" \
  LOG_LEVEL="${LOG_LEVEL:-warn}" \
  npx ts-node --transpile-only src/index.ts
