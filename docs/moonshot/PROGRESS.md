# Moonshot build: progress

Small working log for the long autonomous build. Refreshed at each checkpoint and re-read after every context compaction. The brief is `docs/moonshot/brief.txt`: it is the spec.

## Where things stand (Fri Dec 18 2026, 19:57 PT / Sat Dec 19, 03:57 UTC)

- Pull request #63 is open and CI runs on it. Its first runs failed on Node 18, which this code cannot run on, and on a backend test that needed the repository-root install; both are fixed, and CI now tests Node 20 and 22. Local runs in a clean, CI-like checkout and under heavy load found more that CI never showed (a slow suite boot, three router races in tests, one race in the deal feed), the third run failed once on a race in Card Show Mode purchases, and a share-link test failed about one run in 64 by chance. A sweep for tests that depend on chance, the clock, the time zone or the locale then found 13 more, and showed that the browser stories had been testing React's development build. All of these are fixed, each product race with a test that fails without its fix, and `scripts/verify.sh` now builds for production and passed every step on the final tree (`docs/moonshot/HANDOFF.md` section 4). Rarer Card Show Mode races found by review are listed in section 6. The Trivy code-scanning check fails on dependencies already on `main` (section 7). Nothing is merged or deployed.
- The build is finished. Every area engineer and reviewer has finished, the final verification passed every step (`scripts/verify.sh`, results in `docs/moonshot/HANDOFF.md` section 4), and the final commit was made with the formatting hook enabled.
- Found and fixed during the final verification: Jest did not exit after the backend tests (a cache timer, now `unref()`ed); light-theme gain, loss and gold text below 4.5:1 (axe findings 1,707 on main, 0 after); the dashboard's alert refusal now has a test; the `/binders` route story no longer allows a guest 401.
- The build moved from the owner's Mac to a cloud session at 05:00 PT (13:00 UTC) and works on `moonshot/collectors-annual-3hc5kv` (covered by the `moonshot/*` Vercel rule below). The cloud machine was suspended from 13:02 to 15:00 UTC, and the container restarted at 17:37 UTC (every process stopped; files on disk survived; running engineers were relaunched from their transcripts).
- Design direction C, "the contact sheet", is the kit in `src/components/exchange` (specimen at `/dev/specimen`), described in `docs/design/collectors-exchange.md`.
- Every area had an independent review. The verdicts, what was fixed and what is still open are in `docs/moonshot/HANDOFF.md` (sections 4 and 6).
- Checkpoints pushed (work in progress, formatting hook skipped while engineers edited) up to `74cf3840` (18:57 UTC), then the final commit with the hook enabled (`c7525c39`), the handoff notes and the fixes for pull request #63's CI. None started a deployment. CI first ran when pull request #63 was opened (it runs only for main, develop and pull requests).
- The live site: the Mac backend was down from 03:09 to 04:41 PT and was restarted at the owner's request. Nothing in this branch is deployed, and nothing here may be deployed without the owner.
- The owner's window ended at 13:00 PT (21:00 UTC).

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

Handover notes for every area are in `docs/moonshot/handoff/areas/<key>.md` (a mechanical log; the code is the source of truth). The area briefs, file ownership and rules are in `docs/moonshot/handoff/workflows/wave1-continue.js`, `wave2.js` and `wave3.js`.

Each area was built, then reviewed by an engineer who had not built it and who tried to break the builder's claims. "Solid after fixes" means the reviewer fixed what they found and nothing serious stayed open; "gaps remain" means scope was left unbuilt (listed in the handoff), not that a known defect was left in place. Defects a reviewer could not fix in their own files were handed to the integration owner and fixed afterwards, except those listed as open in `docs/moonshot/HANDOFF.md` section 6.

| Area                                     | Review verdict                    | Defects fixed in review                                                                               |
| ---------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Cost engine (`packages/shared/src/cost`) | solid after fixes                 | 4 (2 minor left by design)                                                                            |
| Vault and sync                           | solid after fixes                 | 4, then the vault UI closer 9                                                                         |
| Price and identity contract              | gaps remain                       | 4; its open items were fixed afterwards except the plateau repair and the empty-history-on-error case |
| Movers                                   | gaps remain                       | 4; its open items were fixed afterwards except two minor ones                                         |
| Market Overview (`/money-flow`)          | solid after fixes                 | 13                                                                                                    |
| Sets                                     | solid after fixes                 | 12                                                                                                    |
| Discover search                          | gaps remain                       | 5; the shared One Piece number and the reprint headline were fixed afterwards                         |
| Card research                            | gaps remain                       | 9; scroll memory fixed afterwards                                                                     |
| Home                                     | gaps remain                       | 12 (scope left unbuilt: next binder pocket, sibling strip)                                            |
| Shell and settings                       | gaps remain                       | 6 (stages 2, 4 and 5 not reviewed)                                                                    |
| Alerts                                   | solid after fixes                 | 8; both open items fixed afterwards                                                                   |
| Card Show Mode                           | gaps remain                       | 9; the wishlist match fixed afterwards                                                                |
| Market Replay and Decision Journal       | solid after fixes                 | 9                                                                                                     |
| Packs                                    | solid after fixes                 | 12                                                                                                    |
| Deals                                    | solid after fixes                 | 14                                                                                                    |
| Binders (albums and planner)             | solid after fixes                 | 9                                                                                                     |
| Wishlist                                 | solid after fixes                 | 14                                                                                                    |
| Capture (scanner and grading)            | solid after fixes                 | 19                                                                                                    |
| Vision service (Python)                  | solid after fixes                 | 11                                                                                                    |
| Forecast labels                          | solid after fixes                 | 6 (3 minor open)                                                                                      |
| AI validation                            | solid after fixes                 | 17; both open items fixed afterwards                                                                  |
| Operations                               | gaps remain                       | 8; health check and serve-role guard fixed afterwards                                                 |
| Security pass                            | built, not independently reviewed | 7, plus 5 handed over and fixed                                                                       |

Cut for capacity: trade, slabs, insights, investments and performance passes; challenger and inventory scorecards; finish, family, pass, yearbook and overlooked features.

Known loose ends that predate this build or sit outside it:

- One Piece: 468 image ids are shared by more than one print. The catalog id is the unique key; `getCardById` throws `OnePieceAmbiguousIdError` with the candidates, and the card page, wishlist and capture ask the collector to choose.
- `backend/src/services/scrapers`: `PokemonTcgioSetScraper` and `SetCalendarScraper` still read the system clock and network directly.
- `backend/backend.log` is no longer tracked but remains in the repository's history.

## Checkpoints

1. `2ed1613d` Isolated backend mode, per-area migration modules, launcher, screenshot helper, dev composition harness.
2. Hand-over commits (work in progress, not reviewed): the wave 1 tree as it stood when the build moved, then the brief and these notes.

## Next executable task

The build is complete. If someone picks it up:

1. `git status` and `git log --oneline -5` on `moonshot/collectors-annual-3hc5kv`; `scripts/verify.sh` reruns every check (about 8 minutes on 4 cores; the frontend and backend steps can run as two streams).
2. Highest-value unfinished test: the real-data checks on the Mac snapshot, which the cloud cannot do: start `scripts/isolated-api.sh snap 4101 <snapshot path>`, then `python3 -I scripts/reconcile-prices.py http://127.0.0.1:4101 60` and time the 30 and 90-day movers (`docs/moonshot/HANDOFF.md` section 7).
3. Then the browser stories on WebKit (`npm run e2e -- --trace off` on a machine with the WebKit build installed). CI runs on pull request #63, on Node 20 and 22.

## How to verify

```
npm run build:shared && npm run type-check && npm run lint && npm run format:check && npm run test:run && npm run build
npm run lint --prefix backend && npm test --prefix backend -- --runInBand && npm run build --prefix backend
```
