# Moonshot build: progress

Small working log for the long autonomous build. Refreshed at each checkpoint and re-read after every context compaction. The brief is `docs/moonshot/brief.txt`: it is the spec.

## Where things stand (Fri Dec 18 2026, 10:15 PT / 18:15 UTC)

- The build moved from the owner's Mac to a cloud session at 05:00 PT (13:00 UTC) and works on `moonshot/collectors-annual-3hc5kv` (covered by the `moonshot/*` Vercel rule below). The cloud machine was suspended from 13:02 to 15:00 UTC, and the container restarted at 17:37 UTC (every process stopped; files on disk survived, nothing was lost, running engineers were relaunched from their last result).
- Design direction C, "the contact sheet", is the kit in `src/components/exchange` (specimen at `/dev/specimen`), described in `docs/design/collectors-exchange.md`.
- Reviewed and closed: vault, cost, price, movers (wave 1); alerts; Card Show Mode; Market Replay and Decision Journal; shell and settings; card research (its open items were then fixed by the integration owner: scroll memory restores Back, the receipt names the finish, chart gaps use the 7-day contract); vault UI; vision service (solid after fixes); labels; Discover search (build).
- Running at 18:15 UTC, each followed by an independent review: Discover search, packs, deals, sets, Market Overview, capture, binders (albums and planner), wishlist, a vault closer, an operations closer (writes `docs/moonshot/OPERATIONS.md`), a security pass and an AI closer.
- Integration fixes since the move (all with tests): the add-to-vault dialog keeps a typed price on phones; Browse hands the dialog the finish and reference price; the Pokémon PSA 10 movers feed no longer reads One Piece slabs; the buy thesis analyses the finish on the page (`?finish=`); light-theme warning text meets contrast; the dialog close button is 44 px on phones; card research sections clear the phone nav when jumped to; the backtest panel no longer shows Sharpe and drawdown cards the engine never computes.
- Checkpoints pushed (work in progress, formatting hook skipped while engineers edit files): latest `80535b1c` (17:59 UTC). None started a deployment or a CI run (CI only runs for main, develop and pull requests).
- The live site: the Mac backend was down from 03:09 to 04:41 PT and was restarted at the owner's request. Nothing in this branch is deployed, and nothing here may be deployed without the owner.
- The owner's window ends 13:00 PT (21:00 UTC). Engineers stop by about 19:30 UTC; then integration, full verification, the after gallery and the handoff.

## Rules that still bind (from the brief, lines 15-24 and 221-233)

No deploys, no live migration, no paid provider calls, no notifications, no real deal watcher, no writes to an external account. Never rewrite Git history. Keep scans, logs, real user data, database copies and model caches out of Git. Fixtures in the repository are small and synthetic. Keep CI honest: no disabled checks, no skipped tests, no blanket suppressions. Do not open a pull request, merge, or push to any branch other than `moonshot/collectors-annual` unless the owner asks.

## Pushing without publishing

The repository is public and Vercel builds a public preview for every pushed branch, with `/api` pointed at the live backend. `vercel.json` therefore turns deployments off for `moonshot/collectors-annual` and `moonshot/*` (`git.deploymentEnabled`). Keep working on `moonshot/collectors-annual`. If the environment forces a different branch name, add that name to the same rule before the first push. The owner can delete the rule when the work is ready to preview.

## What the cloud session does not have

- The sanitized snapshot of the live market database (22 GB, personal tables emptied) stays on the Mac and is never uploaded. Real-data measurements taken before the move are in `docs/moonshot/evidence/`. Anything else must be verified on synthetic fixtures and reported as "not verified on real data". To rerun a real-data check later on the Mac: `scripts/isolated-api.sh shared 4101 <path to the snapshot>`.
- The "before" screenshot gallery of the untouched app (116 captures) stays on the Mac. For a before and after comparison in the cloud, build `origin/main` (`dbfabf3e`) and this branch against the same seed and capture both with `node scripts/gallery.mjs --base <url> --out <dir>`.
- Card art comes from public image hosts; if the cloud environment blocks them, screenshots show the fallback art and the visual review must say so.

## Baseline

- Branch `moonshot/collectors-annual`, based on `origin/main` at `dbfabf3e`.
- Baseline checks on the untouched branch (all passed, on the Mac): `tsc -b`, eslint (0 errors, 62 warnings), prettier, vitest 277 tests in 48 files, `vite build` (index chunk 700 kB, 221 kB gzip; charts 534 kB; pack scene 906 kB), backend eslint, jest 443 tests in 60 suites, backend `tsc`.
- Live site as a guest before the build: `docs/moonshot/evidence/live/guest-observations.md`.

## Running things without touching anything live

- `scripts/isolated-api.sh NAME PORT [empty|/path/to/db]` starts the API with `TCG_ISOLATED=1`: a temporary SQLite file, scheduled jobs off, outbound network blocked, email written to a local folder. It refuses port 3001 and a live database path.
- Dev frontend against it: `VITE_API_URL=http://127.0.0.1:PORT npx vite --port 5183 --strictPort`. Give a second dev server its own `VITE_CACHE_DIR`.
- Screenshots: `node scripts/shot.mjs <url> <out.png> [--w 390 --h 844] [--theme dark] [--game onepiece] [--full] [--console]`. Loopback URLs only.
- One Piece catalog routes answer from the local catalog table when the provider cannot be reached, and say so in `catalog` and `source`.
- Upgrade safety: `backend/src/scripts/upgradeCheck.ts` runs the schema and migrations against a database file. It has not been re-run since its last fix.

## State of each area

Handover notes for every area are in `docs/moonshot/handoff/areas/<key>.md` (a mechanical log of what each stopped engineer did; the code is the source of truth). The area briefs, file ownership and rules are in `docs/moonshot/handoff/workflows/wave1-continue.js` (wave 1), `wave2.js` and `wave3.js`. Their rules about a machine limiter, shared servers on ports 4101 and 5183 and a snapshot path describe the Mac and must be rewritten for the cloud environment before relaunching.

| Key                | Area                                                                   | State at the move                                                                                                                                                      | Next                                                                                       |
| ------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| cost               | One cost engine (`packages/shared/src/cost`)                           | Builder finished and reported: golden case exact, 89 frontend and engine tests and 49 backend tests passing. Report: `docs/moonshot/handoff/cost-report.json`          | Independent review; then the changes it needs in other areas' files (listed in the report) |
| vault              | Vault preservation and sync                                            | Stage 1 (shared contract and server) was at lint and format; stage 2 (client) not started                                                                              | Finish stage 1, run stage 2, review                                                        |
| price              | Price and identity contract                                            | Stage 1 in progress (resolver, history handler, freshness policy)                                                                                                      | Finish stage 1, run stage 2, review                                                        |
| movers             | Movers and Money Flow emptiness                                        | In progress. Measured on real data: before, 7 day movers took 64 s cold and returned none; after, an immediate 202 then real movers (`docs/moonshot/evidence/movers/`) | Finish, bound the rebuild time, review                                                     |
| sets               | Set scope and completion figures                                       | In progress, at screenshots                                                                                                                                            | Finish, review                                                                             |
| browse             | Browse filters and counts                                              | In progress; three page tests were failing                                                                                                                             | Fix, finish, review                                                                        |
| compose a, b, c    | Three compositions for Home and card research (`src/dev/compositions`) | a and b rendering and being iterated; c rendered blank for the card page and was barely restarted                                                                      | Finish, judge, owner of the build picks one by looking at screenshots, then the kit        |
| e2e                | Fixtures, end-to-end harness, `scripts/verify.sh`                      | Interrupted in the first run, not restarted                                                                                                                            | Continue, review                                                                           |
| packs, deals       | Pack opening; deals pipeline                                           | Interrupted in the first run, not restarted                                                                                                                            | Continue, review                                                                           |
| labels, inventory  | Forecast evaluation; research inventory                                | Interrupted in the first run, not restarted                                                                                                                            | Continue, review                                                                           |
| visionpy, visionts | Vision service; scanner and grading client                             | Interrupted in the first run, not restarted                                                                                                                            | Continue, review                                                                           |
| ai, ops            | AI validation; operations                                              | Interrupted in the first run, not restarted                                                                                                                            | Continue, review                                                                           |

Integration-owner work in the tree: local preferences and the privacy switch (`src/features/settings`, 18 tests passing), One Piece offline catalog fallback and exact print lookup (9 tests passing), database housekeeping timers no longer keep tests alive, route gallery and screenshot tools, migration id ranges for search, ops, security, yearbook and signals.

Known loose ends:

- One Piece: 468 image ids are shared by more than one print (for example the base print and an anniversary reprint), so an image id is not a unique print. `GET /api/cards/onepiece/card/:id` picks the dearer of the two for such an id; the unique key is the catalog id. This belongs to the price and identity contract.
- `backend/src/services/scrapers`: `PokemonTcgioSetScraper` and `SetCalendarScraper` still read the system clock and network directly; the other scrapers take injected dependencies.
- Deleted with their modules and not yet confirmed as replaced by new tests: `src/features/grading/__tests__/scanProtocol.test.ts`.
- `src/features/settings/__tests__/privacy.test.tsx` prints a React `act` warning.
- `backend/backend.log` is no longer tracked but remains in the repository's history.

## Checkpoints

1. `2ed1613d` Isolated backend mode, per-area migration modules, launcher, screenshot helper, dev composition harness.
2. Hand-over commits (work in progress, not reviewed): the wave 1 tree as it stood when the build moved, then the brief and these notes.

## Next executable task

If this session is interrupted, the next person or session should:

1. `git status` and `git log --oneline -5` on `moonshot/collectors-annual-3hc5kv`; work after the last checkpoint is uncommitted in the cloud tree.
2. Run the full verification once: `scripts/verify.sh` (steps: shared, typecheck, lint, format, vitest, build, backend-lint, backend-test, backend-build, python, e2e; logs in `.isolated/verify`). The Python step passed at 17:55 UTC.
3. Highest-value unfinished test: the end-to-end suite against servers that do not reload mid-test. Start an API with its own copy of the seed (`CORS_ORIGIN=http://127.0.0.1:5190 scripts/isolated-api.sh e2efinal 4190 $PWD/.isolated/seed/tcg-seed.db`), a Vite without a file watcher on 5190 (`VITE_API_URL=http://127.0.0.1:4190 npx vite --config <config with server.hmr false and server.watch null> --port 5190`), then `E2E_BASE_URL=http://127.0.0.1:5190 npx playwright test --trace off`. Against the shared dev server, which reloads on every edit, stories fail at random. The add-to-vault finish story passed on desktop and phone this way at 18:10 UTC.
4. Then the route gallery against the seed (`node scripts/gallery.mjs --base <url> --out <dir> --sizes phone,desktop --themes light,dark`) and the comparison with the before captures.

## How to verify

```
npm run build:shared && npm run type-check && npm run lint && npm run format:check && npm run test:run && npm run build
npm run lint --prefix backend && npm test --prefix backend -- --runInBand && npm run build --prefix backend
```
