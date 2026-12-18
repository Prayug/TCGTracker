# Owner handoff: the collectors' annual build

Status: draft written at 18:20 UTC on Fri Dec 18 2026, refreshed at the end of the build. Sections marked "final run" are filled in from the last full verification. Nothing in this branch is deployed, merged or opened as a pull request.

## 1. Branch, commits and how to run it

- Branch: `moonshot/collectors-annual-3hc5kv`, pushed to GitHub. It starts from `origin/main` at `dbfabf3e`; the first commit of the build is `2ed1613d` (isolated backend mode and tooling).
- Commits: work-in-progress checkpoints (pushed while engineers were still editing, formatting hook skipped) and a final commit with the hook enabled. `git log --oneline dbfabf3e..` lists them.
- `vercel.json` turns Vercel deployments off for `moonshot/*`, so pushing this branch builds no public preview. A preview would call the live API: delete that rule only when you want one.

Run it locally, with nothing live involved:

```sh
npm ci && npm ci --prefix backend
npm run build:shared
# A small synthetic database (real card numbering, invented prices):
(cd backend && npx ts-node --transpile-only src/scripts/buildSeedDb.ts)   # writes .isolated/seed/tcg-seed.db
# An API with scheduled jobs off, outbound network blocked and mail written to a folder:
scripts/isolated-api.sh demo 4101 "$PWD/.isolated/seed/tcg-seed.db"
# The app against it:
VITE_API_URL=http://127.0.0.1:4101 npx vite --port 5183 --strictPort
```

To use the sanitized market snapshot on the Mac instead of the seed, pass its path as the third argument of `isolated-api.sh`. The launcher refuses port 3001 and the live database path.

Checks:

```sh
scripts/verify.sh                 # every check with a summary table; --list, --only, --skip
npm run e2e -- --trace off        # browser stories (Chromium; WebKit where installed)
node scripts/gallery.mjs --base http://127.0.0.1:5183 --out .isolated/shots/after --sizes phone,desktop --themes light,dark
python3 -I scripts/reconcile-prices.py http://127.0.0.1:4101 60   # list price vs research headline, per print
```

## 2. Five things for a ten-minute demo

Final list chosen after the last visual review. Candidates, each verified locally on the seed:

1. Card research (`/card/base1-4`): one headline price with a receipt ("where this comes from"); choosing a finish swaps the price, receipt, history and buy thesis together; "the sheet" lays out every raw finish and graded holder at their prices.
2. Market Replay and the Decision Journal (`/replay/swsh7-215`, `/journal`): what was knowable on a past day, and decisions recorded against it.
3. Card Show Mode (`/show`): build an offer at a show and share a link the seller opens without signing in (`/show/offer/:token`).
4. The vault: each purchase is its own lot, an unknown cost stays unknown instead of becoming today's price, the chosen finish is recorded and valued, and devices sync with replay-safe writes.
5. Movers and the Market Overview: an immediate answer instead of a 64 second wait that showed no movers.

## 3. Verified improvements, before and after

| Area                            | Before                                                                                                                                  | After                                                                                                                                                                         | Where measured                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 7-day movers                    | 64.2 s cold, then 0 gainers and 0 losers                                                                                                | an answer in 4.4 s that says it is computing (202); real movers once the background build finished, 811 s later on the 22 GB snapshot; warm 2 to 6 ms                         | sanitized snapshot on the Mac (`evidence/movers/`)        |
| 1-day movers                    | 16.1 s cold, then 0 movers                                                                                                              | 202 in 3.0 s, real movers 44 s later; warm 2 to 23 ms                                                                                                                         | same                                                      |
| 30 and 90-day movers            | 30-day: 115.8 s cold, 7 movers                                                                                                          | not verified: the after run stopped answering at that step                                                                                                                    | same                                                      |
| Evolving Skies totals           | set value $8,028.98 against cost to complete $7,984.99, an unexplained $43.99 gap                                                       | numbered set 237 of 237 priced, $7,984.99; master set 369 slots (237 cards and 132 reverse holos), $8,028.98: the $43.99 is the reverse holos, now named by the scope control | sanitized snapshot (`evidence/sets/`)                     |
| Search                          | Umbreon 215 and Charizard 4/102 not found; warm p95 223 ms                                                                              | both found; warm p95 7.9 ms                                                                                                                                                   | seed                                                      |
| Pack opening                    | one rip downloaded the whole pool (643,516 bytes for the seed's 254 cards) with no timeout; the "Rolling the odds" stall had no way out | one draw request of about 3 KB (server median 1.8 ms); a server that never answers gives up at 10.5 s and Try again replays the same draw                                     | seed (`evidence/packs/timings.md`)                        |
| List price vs research headline | prices disagreed between search, checklist, detail and analysis (live, from the brief)                                                  | 60 of 60 Pokémon and 14 of 14 One Piece prints match, trace reference included                                                                                                | seed (`evidence/price/reconciliation-seed.md`)            |
| Grading cost                    | the buy-thesis signal used a $20 fee and reported a 567% return where the leaderboard used $79.99 and 233% for the same copy            | one cost engine; the same copy gives the same fee and return everywhere                                                                                                       | tests (`costParity.before.test.ts`, frontend and backend) |
| Forecast labels                 | five evaluation bugs (a start-only history scored as 0%, a quote one day after the cutoff used as a 90-day outcome, …)                  | fixed; a leakage test fails when any fix is reverted                                                                                                                          | tests (`evidence/research/`)                              |
| Deal matching                   | not measured                                                                                                                            | 130 labelled listings: 36 accepted, all correct; exact recall 85.7%; review rate 5.4%                                                                                         | synthetic labelled set (`evidence/deals/`)                |
| Light-theme warning text        | 4.22:1 on paper, 3.52:1 on a selected row                                                                                               | at least 4.87:1 on every light surface                                                                                                                                        | computed from the theme colours                           |
| Accessibility (axe)             | final run                                                                                                                               | final run                                                                                                                                                                     | seed                                                      |
| Main bundle                     | index chunk 700 kB (221 kB gzip)                                                                                                        | final run                                                                                                                                                                     | `vite build`                                              |

## 4. Tests: passed, failed, skipped

Final run. Rule kept throughout: no disabled checks, no skipped tests, no blanket suppressions.

## 5. Experimental

- Card Show Mode: works end to end on the seed; the offline kit, camera start, pockets and the declined-offer screen were cut.
- Buy thesis and strategy backtests: deterministic, labelled as analysis. The model scorecards with challengers were cut for machine capacity, so there is no claim of a demonstrated edge.
- Deal matching: rules with a review lane, scored on a small synthetic labelled set only. Non-English listings are hidden from the feed (a product decision).
- AI features: validated against stored data; no paid provider was called during the build.
- Grading from photos: sub-scores the model cannot support are withheld.

## 6. Needs your access, data or consent

- A preview: remove the `moonshot/*` rule from `vercel.json` (a preview calls the live API).
- CI: it runs only for main, develop and pull requests, so it never ran on this branch; equivalent checks were run locally. A pull request would run it. `package.json` asks for Node 20 or later while CI tests 18.x.
- Migrations on the live database: new migration modules exist (search, operations, security, yearbook, signals). Run `backend/src/scripts/upgradeCheck.ts` against the snapshot first; nothing was migrated live.
- Real-data checks on the Mac snapshot: 30 and 90-day movers, sets totals beyond Evolving Skies, search timings, and `scripts/reconcile-prices.py`.
- The real deal watcher (`runDealWatch`) and any provider calls were never run. They need keys and your consent.
- Email: only the local mail sink was used.
- `backend/backend.log` is no longer tracked but is still in the history. Removing it means rewriting history, which this build did not do.
- Your uncommitted deal-watcher edits in the Mac checkout are not in this branch.
- The live Mac backend was down from 03:09 to 04:41 PT and was restarted at your request (detached, logging to `~/Library/Logs/TCGTracker/backend-dev.log`); one scheduled price update was interrupted and marked failed.
- There is no account deletion route, so the journal's `deleteEntriesForUser` has nothing to call it yet.

## 7. Verified locally, not live

Every result above comes from an isolated API (`TCG_ISOLATED=1`) on the synthetic seed or, before the build moved to the cloud, on the sanitized snapshot. The live site was only observed as a guest (`evidence/live/guest-observations.md`) and is unchanged by this branch. In the cloud, card art hosts are blocked, so screenshots show placeholder art.

## 8. Cut for machine capacity

Trade, slabs, insights, investments and performance passes; challenger and inventory scorecards; finish, family, pass, yearbook and overlooked features.

## 9. If this is picked up mid-way

`docs/moonshot/PROGRESS.md` holds the next command and the highest-value unfinished test.
