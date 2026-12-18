#!/usr/bin/env bash
# Read-only smoke check for a running TCGTracker API, or a site that proxies
# /api to one.
#
#   scripts/smoke.sh BASE_URL [--site]
#
#   scripts/smoke.sh http://127.0.0.1:4101                 an API origin
#   scripts/smoke.sh https://tcgtracker-pearl.vercel.app --site
#
# Every request is a GET that changes nothing: the probes never start a job
# (see backend/src/ops/router.ts). Exits 0 when every required check passes,
# 1 when any fails, 2 on bad usage. --site also checks that the page itself
# is served (the single-page app shell), for a frontend origin.
# SMOKE_TIMEOUT (seconds, default 15) bounds each request.
set -uo pipefail

BASE="${1:-}"
SITE=0
[ "${2:-}" = "--site" ] && SITE=1
if [ -z "$BASE" ] || [ "${BASE#http}" = "$BASE" ]; then
  echo "usage: scripts/smoke.sh BASE_URL [--site]   (BASE_URL starts with http:// or https://)" >&2
  exit 2
fi
BASE="${BASE%/}"
TIMEOUT="${SMOKE_TIMEOUT:-15}"
FAILURES=0
BODY="$(mktemp)"
trap 'rm -f "$BODY"' EXIT

# check NAME PATH EXPECTED_STATUS PATTERN [optional]
check() {
  local name="$1" path="$2" want="$3" pattern="$4" optional="${5:-}"
  local result status seconds
  result="$(curl -sS -m "$TIMEOUT" -o "$BODY" -w '%{http_code} %{time_total}' \
    -H 'Accept: application/json' "$BASE$path" 2>/dev/null)" || result="000 0"
  status="${result%% *}"
  seconds="${result##* }"
  if [ "$status" = "$want" ] && grep -Eq "$pattern" "$BODY"; then
    printf 'ok    %-22s %s  %ss\n' "$name" "$status" "$seconds"
  elif [ -n "$optional" ]; then
    printf 'note  %-22s %s  %s\n' "$name" "$status" "$optional"
  else
    printf 'FAIL  %-22s %s  wanted %s matching %s\n' "$name" "$status" "$want" "$pattern"
    head -c 300 "$BODY" | tr '\n' ' ' | sed 's/^/      /'
    echo
    FAILURES=$((FAILURES + 1))
  fi
}

echo "Smoke check against $BASE"
# Liveness: the process answers, no database access.
check liveness /api/ops/livez 200 '"status":"alive"'
# Readiness: the database answers and every migration is applied.
check readiness /api/ops/readyz 200 '"status":"ready"'
# The older health route, which also reports price freshness.
check health /api/health 200 '"status":"healthy"'
# Public data a guest sees first.
check sets /api/cards/sets 200 '"data":\['
check search '/api/cards/search?query=pikachu' 200 '^[[:space:]]*[\[{]'
check price-freshness /api/prices/freshness 200 '^[[:space:]]*[\[{]'
# Last-known-good public snapshot: only served when TCG_PUBLIC_SNAPSHOT_DIR is set.
check snapshot-manifest /api/ops/snapshot/manifest.json 200 '"version"' \
  'no snapshot directory configured on this API (optional)'
if [ "$SITE" = 1 ]; then
  check site-shell / 200 '<div id="root"'
fi

if [ "$FAILURES" -gt 0 ]; then
  echo "$FAILURES check(s) failed."
  exit 1
fi
echo "All required checks passed."
