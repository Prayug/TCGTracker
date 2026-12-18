# Moonshot build: progress

Small working log for the long autonomous build. Refreshed at each checkpoint and re-read after every context compaction. The brief is `docs/moonshot/brief.txt`: it is the spec.

## Where things stand (Fri Dec 18 2026, 08:55 PT / 16:55 UTC)

- The build moved from the owner's Mac to a cloud session at 05:00 PT (13:00 UTC). The cloud session works on the branch `moonshot/collectors-annual-3hc5kv` (covered by the `moonshot/*` Vercel rule below). The cloud machine was suspended from 13:02 to 15:00 UTC; no work was lost.
- Wave 1 foundations finished and independently reviewed: vault (solid after fixes), cost (solid after fixes), price (gaps remain, then closed by a price closer: list price equals the research headline, One Piece shared image ids answer 409 with candidates, the quarantine list is admin only), movers (gaps remain; `notifyMarketDataChanged` is now called once per committed import batch).
- Design: direction C, "the contact sheet", chosen by the build owner from screenshots of three compositions, with grafts from A and B. The kit is in `src/components/exchange`, shown at `/dev/specimen`; `docs/design/collectors-exchange.md` describes it. Compositions A and B are deleted.
- At 15:55 UTC the model the session used reached its usage limit and every running engineer stopped mid-task. The session continued on another model from 16:05 UTC. Partial work was checked (both type-checks, targeted tests, Python suites) and handed to finishers.
- Closed by an independent reviewer since then: alerts (solid after fixes), Card Show Mode (gaps remain: offline kit, camera start, pockets and declined-offer UI cut), Market Replay and Decision Journal (solid after fixes), shell and settings (gaps remain), sets UI first pass (gaps remain).
- Running at 16:55 UTC: card research (continuation, then review), Home review, vault UI stage 2 then review, Discover search then review, labels review, pack pipeline and pack design then review, deals pipeline and deals design then review, sets UI continuation then review, Market Overview then review.
- Checkpoints pushed (work in progress, formatting hook skipped while files were being edited): `aed96270` (15:42 UTC), `7e58498f` (16:30 UTC) and `04a3b95a` (16:50 UTC). None started a deployment or a CI run.
- The live site: the Mac backend was down from 03:09 to 04:41 PT and was restarted at the owner's request. Nothing in this branch is deployed, and nothing here may be deployed without the owner.
- The owner's window ends 13:00 PT (21:00 UTC). From about 20:00 UTC: integration, full verification, visual review and the handoff.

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
2. Run the full verification once (below, or `scripts/verify.sh`) and record what fails here.
3. Highest-value unfinished test: the add-to-vault finish story, `npx playwright test e2e/stories/vault-finish.spec.ts --trace off` (it is marked `test.fail()` until the card research and vault engineers land the fix: on `/card/base1-4` with Unlimited Holofoil selected, the vault must record that finish and its price, not 1st Edition).
4. Then the end-to-end suite, `npm run e2e -- --trace off`, and the route gallery against the seed (`node scripts/gallery.mjs --base <url> --out <dir> --sizes phone,desktop --themes light,dark`).

## How to verify

```
npm run build:shared && npm run type-check && npm run lint && npm run format:check && npm run test:run && npm run build
npm run lint --prefix backend && npm test --prefix backend -- --runInBand && npm run build --prefix backend
```
