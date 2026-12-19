#!/usr/bin/env bash
# Local environment for the end-to-end suite.
#
#   scripts/e2e-env.sh sample [--force]   build the database the suite runs on (see below)
#   scripts/e2e-env.sh api                start a fresh isolated API on that database
#   scripts/e2e-env.sh build              production build of the frontend into .isolated/e2e-dist
#   scripts/e2e-env.sh web                serve that build with /api forwarded to the API
#   scripts/e2e-env.sh seed               add the fixture collectors to the running instance's database
#   scripts/e2e-env.sh env                print the resolved settings
#
# The suite's database is the compact sample copied from a market snapshot when
# a snapshot is present (.isolated/sample/tcg-sample.db), and otherwise the
# synthetic seed (.isolated/seed/tcg-seed.db, invented figures), which needs
# nothing but this repository. E2E_SAMPLE_DB picks a file explicitly.
#
# Playwright starts "api" and "web" itself (see playwright.config.ts); run them
# by hand in two terminals to click through the same environment.
#
# Everything lives under .isolated/. Ports default to 4240 (API) and 4241 (web)
# and can be moved with E2E_API_PORT / E2E_WEB_PORT. The live backend's port and
# database are refused here and again by the server's own preflight.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NAME="${E2E_RUN_NAME:-e2e}"
API_PORT="${E2E_API_PORT:-4240}"
WEB_PORT="${E2E_WEB_PORT:-4241}"
SNAPSHOT="${E2E_SNAPSHOT_DB:-$ROOT/.isolated/snapshot/tcg-prices.db}"
SEED="$ROOT/.isolated/seed/tcg-seed.db"
if [ -n "${E2E_SAMPLE_DB:-}" ]; then
  SAMPLE="$E2E_SAMPLE_DB"
elif [ -f "$SNAPSHOT" ] || [ -f "$ROOT/.isolated/sample/tcg-sample.db" ]; then
  SAMPLE="$ROOT/.isolated/sample/tcg-sample.db"
else
  SAMPLE="$SEED"
fi
DIST="${E2E_DIST:-$ROOT/.isolated/e2e-dist}"
RUN="$ROOT/.isolated/run/$NAME"

die() {
  echo "e2e-env: $*" >&2
  exit 1
}

for port in "$API_PORT" "$WEB_PORT"; do
  [ "$port" != "3001" ] || die "port 3001 belongs to the live backend"
done
case "$SAMPLE" in
  */.isolated/*) ;;
  *) die "the sample database must live under .isolated/ (got $SAMPLE)" ;;
esac
case "$RUN" in
  "$ROOT"/.isolated/run/?*) ;;
  *) die "unexpected run directory $RUN" ;;
esac

build_shared() {
  # The API loads the compiled shared package; a stale build is a silent mismatch.
  # tsc still emits when a file has a type error, so a failed build with output
  # present is reported and used; the verify script's own step fails on it.
  if ! npm run build --prefix "$ROOT/packages/shared" >/dev/null 2>&1; then
    [ -f "$ROOT/packages/shared/dist/index.js" ] || die "packages/shared does not build"
    echo "e2e-env: packages/shared has type errors; using what the compiler emitted" >&2
  fi
}

build_sample() {
  if [ "$SAMPLE" = "$SEED" ]; then
    (cd "$ROOT/backend" && npx ts-node --transpile-only src/scripts/buildSeedDb.ts --out "$SEED")
    return
  fi
  [ -f "$SNAPSHOT" ] || die "no snapshot at $SNAPSHOT; the sample database is built from it"
  (cd "$ROOT/backend" && npx ts-node --transpile-only src/scripts/buildSampleDb.ts \
    --source "$SNAPSHOT" --out "$SAMPLE")
}

dist_is_stale() {
  [ -f "$DIST/index.html" ] || return 0
  local newer
  newer="$(find "$ROOT/src" "$ROOT/packages/shared/src" "$ROOT/public" "$ROOT/index.html" \
    "$ROOT/vite.config.ts" "$ROOT/tailwind.config.js" -newer "$DIST/index.html" -type f \
    -print -quit 2>/dev/null || true)"
  [ -n "$newer" ]
}

# A development bundle runs every mount effect twice (React's StrictMode), so each page
# sends its requests twice. React's production build carries this phrase; development does not.
dist_is_development() {
  ! grep -rqsF 'Minified React error' "$DIST/assets"
}

build_frontend() {
  # vite only: `npm run build` would also run tsc -b and write shared build caches.
  # Always production: vite keeps a NODE_ENV the caller set (scripts/verify.sh sets "test").
  (cd "$ROOT" && NODE_ENV=production npx vite build --outDir "$DIST" --emptyOutDir)
}

case "${1:-}" in
  sample)
    if [ "${2:-}" = "--force" ] || [ ! -f "$SAMPLE" ]; then
      build_sample
    else
      echo "sample database already built: $SAMPLE (use --force to rebuild)"
    fi
    ;;

  api)
    [ -f "$SAMPLE" ] || build_sample
    build_shared
    # Every run starts from a clean copy: no accounts, no mail.
    mkdir -p "$RUN"
    rm -f "$RUN/tcg.db" "$RUN/tcg.db-wal" "$RUN/tcg.db-shm"
    rm -rf "$RUN/storage"
    export APP_URL="${E2E_BASE_URL:-http://127.0.0.1:$WEB_PORT}"
    exec "$ROOT/scripts/isolated-api.sh" "$NAME" "$API_PORT" "$SAMPLE"
    ;;

  build)
    build_frontend
    ;;

  web)
    if [ "${E2E_SKIP_BUILD:-0}" = "1" ]; then
      [ -f "$DIST/index.html" ] || die "E2E_SKIP_BUILD=1 but there is no build at $DIST"
      ! dist_is_development || die "$DIST is a development build; the suite tests production builds"
      echo "e2e-env: reusing the existing build at $DIST (E2E_SKIP_BUILD=1)" >&2
    elif dist_is_stale || dist_is_development; then
      build_frontend
    fi
    exec node "$ROOT/e2e/support/static-server.mjs" \
      --dir "$DIST" --port "$WEB_PORT" --api "http://127.0.0.1:$API_PORT"
    ;;

  seed)
    [ -f "$RUN/tcg.db" ] || die "no database at $RUN/tcg.db; start the API first"
    build_shared
    cd "$ROOT/backend"
    exec env TCG_ISOLATED=1 DATABASE_PATH="$RUN/tcg.db" TCG_ISOLATED_STORAGE="$RUN/storage" \
      LOG_LEVEL="${LOG_LEVEL:-warn}" npx ts-node --transpile-only src/scripts/seedFixtures.ts
    ;;

  env)
    cat <<EOF
api      http://127.0.0.1:$API_PORT
web      http://127.0.0.1:$WEB_PORT
sample   $SAMPLE
database $RUN/tcg.db
mail     $RUN/storage/mail
build    $DIST
EOF
    ;;

  *)
    sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
