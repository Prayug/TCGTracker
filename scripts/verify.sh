#!/usr/bin/env bash
# One local verification command. Runs every check in order, keeps going after a
# failure so the summary is complete, and exits non-zero if anything failed.
#
#   scripts/verify.sh                      everything
#   scripts/verify.sh --only lint,vitest   just these steps
#   scripts/verify.sh --skip e2e,python    everything except these
#   scripts/verify.sh --fail-fast          stop at the first failure
#   scripts/verify.sh --list               print the step names
#
# Steps: shared, typecheck, lint, format, vitest, build, backend-lint,
#        backend-test, backend-build, python, e2e
#
# Non-destructive: build output and logs go under .isolated/verify/, never to
# dist/ or a build cache. Backend tests are pinned to an in-memory database and
# provider credentials are blanked, so nothing here can reach the live
# database, the live port or a keyed service. The end-to-end suite runs against
# the build this script made, on an isolated API with outbound network blocked.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/.isolated/verify"
LOGS="$OUT/logs"
STEPS=(shared typecheck lint format vitest build backend-lint backend-test backend-build python e2e)

ONLY=""
SKIP=""
FAIL_FAST=0
while [ $# -gt 0 ]; do
  case "$1" in
    --only) ONLY="${2:?--only needs a comma-separated list}"; shift 2 ;;
    --skip) SKIP="${2:?--skip needs a comma-separated list}"; shift 2 ;;
    --fail-fast) FAIL_FAST=1; shift ;;
    --list) printf '%s\n' "${STEPS[@]}"; exit 0 ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "verify: unknown option $1 (try --help)" >&2; exit 2 ;;
  esac
done

known() {
  local step
  for step in "${STEPS[@]}"; do [ "$step" = "$1" ] && return 0; done
  return 1
}
for name in ${ONLY//,/ } ${SKIP//,/ }; do
  known "$name" || { echo "verify: unknown step '$name' (try --list)" >&2; exit 2; }
done

selected() {
  case ",$SKIP," in *",$1,"*) return 1 ;; esac
  [ -z "$ONLY" ] && return 0
  case ",$ONLY," in *",$1,"*) return 0 ;; esac
  return 1
}

mkdir -p "$LOGS"
cd "$ROOT"
# The machine is shared: run every step at low priority.
renice -n 10 $$ >/dev/null 2>&1 || true

# Guard rails for everything below. A value set here wins over any .env file,
# because dotenv never overrides a variable that is already defined.
export DATABASE_PATH=':memory:'
export NODE_ENV=test
export CI=1
for key in POKEMON_TCG_API_KEY TCGCSV_API_KEY APIFY_API_TOKEN PKMNPRICES_API_KEY YOUTUBE_API_KEY \
  GROQ_API_KEY EBAY_CLIENT_ID EBAY_CLIENT_SECRET SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD \
  DEAL_ALERT_EMAIL SENTRY_DSN SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY; do
  export "$key="
done
export CLOUD_SYNC_ENABLED=false
export DEAL_WATCH_ENABLED=false

NAMES=()
RESULTS=()
TIMES=()
NOTES=()
FAILED=0
STOPPED=0

record() {
  NAMES+=("$1"); RESULTS+=("$2"); TIMES+=("$3"); NOTES+=("$4")
}

# run <step> <description> <command...>
run() {
  local step="$1" label="$2"
  shift 2
  if ! selected "$step"; then
    record "$step" "skipped" "-" "not selected"
    return 0
  fi
  if [ "$STOPPED" = "1" ]; then
    record "$step" "not run" "-" "stopped after an earlier failure"
    return 0
  fi
  local log="$LOGS/$step.log" start end
  printf '\n== %s: %s\n' "$step" "$label"
  start=$(date +%s)
  if "$@" >"$log" 2>&1; then
    end=$(date +%s)
    record "$step" "pass" "$((end - start))s" "$(summarise "$step" "$log")"
    echo "   pass ($((end - start))s)"
  else
    end=$(date +%s)
    FAILED=1
    record "$step" "FAIL" "$((end - start))s" "see ${log#"$ROOT"/}"
    echo "   FAIL ($((end - start))s). Last lines of ${log#"$ROOT"/}:"
    tail -n 25 "$log" | sed 's/^/   | /'
    [ "$FAIL_FAST" = "1" ] && STOPPED=1
  fi
  return 0
}

# One line of evidence for the summary table, taken from the step's own output.
summarise() {
  local log="$2" line=""
  case "$1" in
    vitest) line="$(grep -E '^ *Tests +' "$log" | tail -n 1)" ;;
    backend-test) line="$(grep -E '^Tests: ' "$log" | tail -n 1)" ;;
    python) line="$(grep -E '(passed|failed|error)' "$log" | grep -E ' in [0-9.]+s' | tr '\n' ';')" ;;
    e2e) line="$(grep -E '^ +[0-9]+ (passed|failed|flaky|skipped)' "$log" | tr '\n' ' ')" ;;
  esac
  # Strip colour codes and squeeze whitespace.
  printf '%s' "$line" | sed -E 's/\x1b\[[0-9;]*m//g' | tr -s ' ' | sed 's/^ //' | cut -c1-70
}

typecheck() {
  npx tsc -p tsconfig.app.json --noEmit --composite false --incremental false --declaration false &&
    npx tsc -p e2e/tsconfig.json
}

format_check() {
  npm run format:check &&
    npx prettier --check "e2e/**/*.{ts,mjs,json}" playwright.config.ts
}

frontend_build() {
  # vite only: the type-check step already ran, and `tsc -b` would write build caches.
  # vite keeps a NODE_ENV that is already set, and NODE_ENV=test (above) gives development
  # React, where StrictMode runs every mount effect twice. The e2e step tests this build.
  NODE_ENV=production npx vite build --outDir "$OUT/dist" --emptyOutDir
}

backend_build() {
  rm -rf "$OUT/backend-dist"
  (cd backend && npx tsc -p tsconfig.json --outDir "$OUT/backend-dist")
}

python_bin() {
  local name
  for name in "$@"; do
    if [ -x "$ROOT/.isolated/venvs/$name/bin/python" ]; then
      echo "$ROOT/.isolated/venvs/$name/bin/python"
      return 0
    fi
  done
  return 1
}

python_tests() {
  local scanner dataset status=0
  scanner="$(python_bin scanner card-scanner-backend)" || scanner=""
  dataset="$(python_bin dataset grading-dataset)" || dataset=""
  if [ -n "$scanner" ]; then
    echo "-- card-scanner-backend ($scanner)"
    (cd card-scanner-backend && "$scanner" -m pytest -q) || status=1
  else
    echo "-- card-scanner-backend: SKIPPED, no venv at .isolated/venvs/scanner"
  fi
  if [ -n "$dataset" ]; then
    echo "-- grading-dataset ($dataset)"
    (cd grading-dataset && "$dataset" -m pytest -q) || status=1
  else
    echo "-- grading-dataset: SKIPPED, no venv at .isolated/venvs/dataset"
  fi
  return "$status"
}

e2e() {
  # Test the build this run produced when there is one; otherwise let the
  # harness build (or rebuild a stale) one itself.
  if [ -f "$OUT/dist/index.html" ] && selected build; then
    E2E_DIST="$OUT/dist" E2E_SKIP_BUILD=1 npx playwright test
  else
    npx playwright test
  fi
}

run shared "build packages/shared" npm run build --prefix packages/shared
run typecheck "type-check the frontend and the e2e suite" typecheck
run lint "eslint src" npm run lint
run format "prettier --check" format_check
run vitest "frontend and shared unit tests" npm run test:run
run build "production build into .isolated/verify/dist" frontend_build
run backend-lint "eslint backend/src" npm run lint --prefix backend
run backend-test "backend tests, in band" npm test --prefix backend -- --runInBand
run backend-build "compile the backend into .isolated/verify/backend-dist" backend_build

if selected python && [ "$STOPPED" = "0" ] &&
  ! python_bin scanner card-scanner-backend >/dev/null &&
  ! python_bin dataset grading-dataset >/dev/null; then
  printf '\n== python: SKIPPED, no Python venv under .isolated/venvs (expected scanner/ and dataset/)\n'
  record python "SKIPPED" "-" "no venv under .isolated/venvs (scanner/, dataset/)"
else
  run python "pytest for the vision service and the dataset tools" python_tests
  # One project without a venv must stay visible in the table.
  if selected python && grep -q 'SKIPPED' "$LOGS/python.log" 2>/dev/null; then
    last=$((${#NOTES[@]} - 1))
    NOTES[$last]="${NOTES[$last]} (one project SKIPPED: no venv)"
  fi
fi

run e2e "browser stories against the production build" e2e

printf '\n%-14s %-8s %7s  %s\n' "step" "result" "time" "detail"
printf '%-14s %-8s %7s  %s\n' "--------------" "--------" "-------" "------------------------------"
for i in "${!NAMES[@]}"; do
  printf '%-14s %-8s %7s  %s\n' "${NAMES[$i]}" "${RESULTS[$i]}" "${TIMES[$i]}" "${NOTES[$i]}"
done
echo
if [ "$FAILED" = "1" ]; then
  echo "verify: FAILED. Logs are in ${LOGS#"$ROOT"/}/."
  exit 1
fi
echo "verify: all selected steps passed. Logs are in ${LOGS#"$ROOT"/}/."
