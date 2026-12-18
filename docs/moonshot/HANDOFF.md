# Owner handoff: the collectors' annual build

Status: written at the end of the build on Fri Dec 18 2026 (cloud session, 19:00 to 20:00 UTC), from the final verification and the reviewers' reports, and updated at 22:50 UTC after pull request #63 was opened and the failures its CI found were fixed. Nothing in this branch is deployed or merged. `origin/main` has not moved since the branch started (`dbfabf3e`).

## 1. Branch, commits and how to run it

- Branch: `moonshot/collectors-annual-3hc5kv`, pushed to GitHub. It starts from `origin/main` at `dbfabf3e`; the first commit of the build is `2ed1613d` (isolated backend mode and tooling).
- Commits: work-in-progress checkpoints (pushed while engineers were still editing, formatting hook skipped), the final commit with the hook enabled (`c7525c39`), then the handoff notes and the fixes for the pull request's CI, all with the hook enabled. `git log --oneline dbfabf3e..` lists them.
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

Chosen after the final visual review. Each was verified locally on the seed (movers also on the Mac snapshot); card art is a placeholder wherever the art hosts are unreachable.

1. Card research (`/card/base1-4`): one headline price with a receipt ("where this comes from"); choosing a finish swaps the price, receipt, history and buy thesis together; "the sheet" lays out every raw finish and graded holder at their prices.
2. Market Replay and the Decision Journal (`/replay/swsh7-215`, `/journal`): what was knowable on a past day, and decisions recorded against it.
3. Card Show Mode (`/show`): build an offer at a show and share a link the seller opens without signing in (`/show/offer/:token`).
4. The vault: each purchase is its own lot, an unknown cost stays unknown instead of becoming today's price, the chosen finish is recorded and valued, and devices sync with replay-safe writes.
5. Movers and the Market Overview: an immediate answer instead of a 64 second wait that showed no movers.

## 3. Verified improvements, before and after

| Area                             | Before                                                                                                                                                               | After                                                                                                                                                                                                                    | Where measured                                                                                                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7-day movers                     | 64.2 s cold, then 0 gainers and 0 losers                                                                                                                             | an answer in 4.4 s that says it is computing (202); real movers once the background build finished, 811 s later on the 22 GB snapshot; warm 2 to 6 ms                                                                    | sanitized snapshot on the Mac (`evidence/movers/`)                                                                                                                     |
| 1-day movers                     | 16.1 s cold, then 0 movers                                                                                                                                           | 202 in 3.0 s, real movers 44 s later; warm 2 to 23 ms                                                                                                                                                                    | same                                                                                                                                                                   |
| 30 and 90-day movers             | 30-day: 115.8 s cold, 7 movers                                                                                                                                       | not verified: the after run stopped answering at that step                                                                                                                                                               | same                                                                                                                                                                   |
| Evolving Skies totals            | set value $8,028.98 against cost to complete $7,984.99, an unexplained $43.99 gap                                                                                    | numbered set 237 of 237 priced, $7,984.99; master set 369 slots (237 cards and 132 reverse holos), $8,028.98: the $43.99 is the reverse holos, now named by the scope control                                            | sanitized snapshot (`evidence/sets/`)                                                                                                                                  |
| Search                           | Umbreon 215 and Charizard 4/102 not found; warm p95 223 ms                                                                                                           | both found; warm p95 7.9 ms                                                                                                                                                                                              | seed                                                                                                                                                                   |
| Pack opening                     | one rip downloaded the whole pool (643,516 bytes for the seed's 254 cards) with no timeout; the "Rolling the odds" stall had no way out                              | one draw request of about 3 KB (server median 1.8 ms); a server that never answers gives up at 10.5 s and Try again replays the same draw                                                                                | seed (`evidence/packs/timings.md`)                                                                                                                                     |
| List price vs research headline  | prices disagreed between search, checklist, detail and analysis (live, from the brief)                                                                               | 60 of 60 Pokémon and 14 of 14 One Piece prints match, trace reference included                                                                                                                                           | seed (`evidence/price/reconciliation-seed.md`)                                                                                                                         |
| Grading cost                     | the buy-thesis signal used a $20 fee and reported a 567% return where the leaderboard used $79.99 and 233% for the same copy                                         | one cost engine; the same copy gives the same fee and return everywhere                                                                                                                                                  | tests (`costParity.before.test.ts`, frontend and backend)                                                                                                              |
| Forecast labels                  | five evaluation bugs (a start-only history scored as 0%, a quote one day after the cutoff used as a 90-day outcome, …)                                               | fixed; a leakage test fails when any fix is reverted                                                                                                                                                                     | tests (`evidence/research/`)                                                                                                                                           |
| Deal matching                    | not measured                                                                                                                                                         | 130 labelled listings: 36 accepted, all correct; exact recall 85.7%; review rate 5.4%                                                                                                                                    | synthetic labelled set (`evidence/deals/`)                                                                                                                             |
| Light-theme warning text         | 4.22:1 on paper, 3.52:1 on a selected row                                                                                                                            | at least 4.87:1 on every light surface                                                                                                                                                                                   | computed from the theme colours                                                                                                                                        |
| Email verification               | a verification link could reach someone other than the account owner                                                                                                 | the link is shown only to a developer on their own machine, never in production                                                                                                                                          | tests (`backend/src/security/__tests__`)                                                                                                                               |
| Sessions after a password change | every 7-day token kept working                                                                                                                                       | older tokens get 401; this device gets a fresh cookie                                                                                                                                                                    | tests                                                                                                                                                                  |
| Admin access                     | the check relied on the token alone                                                                                                                                  | checks the stored, verified account; production needs `ADMIN_USERNAME` set                                                                                                                                               | tests                                                                                                                                                                  |
| Other people's objects           | not tested                                                                                                                                                           | two-user tests on every personal resource through the real route tree: collector B gets nothing of collector A's, a guest gets 401 on 75 personal routes                                                                 | tests (91 in the two-user suite)                                                                                                                                       |
| Spreadsheet exports              | price history, vault, sets and wishlist CSVs could carry a formula such as `=HYPERLINK(...)`                                                                         | one formula-safe writer; hostile cells open as text                                                                                                                                                                      | tests                                                                                                                                                                  |
| Accessibility (axe)              | 1,707 findings (1,705 colour contrast, 2 scroll areas the keyboard cannot reach); 6 of 36 views clean                                                                | 0 findings; 36 of 36 views clean. axe catches only part of what a keyboard and screen-reader review would, and no such full review was done                                                                              | axe on 9 routes, phone and desktop, light and dark (36 views), seed                                                                                                    |
| Route gallery                    | 36 of 116 captures had a failed API call: One Piece cards and sets answering 500, Pokémon cards 502, a health check sent to a closed port, a guest 401 on `/binders` | 12 of 136, all expected: the two invalid-link pages answer their declared 404, and Replay asks the local image proxy for art it cannot fetch in the cloud. No horizontal overflow at either size                         | `scripts/gallery.mjs` at phone and desktop size in both themes (this branch has more routes); `main` on its dev server, this branch on its production build, same seed |
| First-page JavaScript            | 1,339 kB (409 kB gzip): index chunk 701 kB, plus the charts (534 kB) and motion chunks that `index.html` preloads                                                    | 1,342 kB (400 kB gzip): flat, not an improvement. The index chunk shrank to 511 kB (154 kB gzip), but the preloaded charts chunk grew to 724 kB. The pack scene, loaded only on the pack page, grew from 906 to 1,018 kB | `vite build` of `origin/main` and of this branch, same machine                                                                                                         |

## 4. Tests: passed, failed, skipped

Final run on `16d17a7f` (the later commit changes only CI settings and documentation) in the cloud on Fri Dec 18 2026, 22:43 to 22:49 UTC (`scripts/verify.sh`, every step, as two parallel streams); the same steps had passed on `c7525c39` (19:31 to 19:38 UTC), before the pull request. Rule kept throughout: no disabled checks, no skipped tests, no blanket suppressions. A search for `.skip`, `.only`, `fixme` and expected-failure markers in every suite finds none.

| Step                                           | Result                                                                   | On `main` (Mac baseline) |
| ---------------------------------------------- | ------------------------------------------------------------------------ | ------------------------ |
| Shared package build                           | pass                                                                     | pass                     |
| Frontend and e2e type-check                    | pass                                                                     | pass                     |
| Frontend eslint                                | pass: 0 errors, 61 warnings                                              | 0 errors, 62 warnings    |
| Prettier                                       | pass                                                                     | pass                     |
| Frontend and shared unit tests (vitest)        | 1,750 passed in 209 files; 0 failed, 0 skipped                           | 277 in 48 files          |
| Production build                               | pass (bundle sizes in section 3)                                         | pass                     |
| Browser stories (Playwright, production build) | 74 passed (37 desktop, 37 phone, Chromium); 0 failed, 0 skipped, 0 flaky | not present              |
| Backend eslint                                 | pass: 0 errors, 51 warnings                                              | pass                     |
| Backend tests (jest, in band)                  | 1,786 passed in 187 suites; 0 failed, 0 skipped                          | 443 in 60 suites         |
| Backend compile                                | pass                                                                     | pass                     |
| Python (vision service; dataset tools)         | 222 passed; 41 passed                                                    | not recorded             |

- The first final run of the backend tests passed every test but Jest never exited: a 15-minute cache-eviction timer in `backend/src/services/cardCache.ts` (older than this build) kept the process alive once this branch's catalog tests imported it. The timer is now `unref()`ed; the rerun passed and exited in 69 s. CI runs Jest with parallel workers, which Jest force-stops in this situation, so CI would probably not have hung; CI first ran on this branch after the fix, so that is not verified.
- CI on pull request #63 failed where the local runs had passed, for two reasons. Node 18 cannot run this code: the API's `cheerio` 1.2 (already on `main`, where the API cannot start on Node 18 either) needs Node 20.18.1 or later, and the new snapshot reader uses the global `crypto.subtle`, which Node 18 does not provide (it has Web Crypto only through `node:crypto`). CI now tests Node 20 and 22; the root `package.json` asks for Node 20 or later. And on every version, the vault-client test needed the repository-root install, which CI's backend job does not do; ts-jest now resolves the shared package from source. In the second run both Node 20 test steps passed (1,786 backend and 1,750 frontend tests) before the Node 18 failures cancelled the rest of the run. The backend format check, which CI runs and `scripts/verify.sh` does not, passed there and locally.
- Running CI's own commands in a clean checkout and the frontend suite under heavy CPU load found more that CI never showed. Of two suites that booted the whole route tree under Jest's 5-second default hook timeout, one timed out on a cold cache; both now allow 600 s, as the security suites do. Three frontend checks read the address before the router had moved; under load at least one of them failed in each of 5 runs, and none failed in 8 runs after the change. One race was in the product: a crawl that finished while the deal feed was being read made a fresh first feed answer "stale", and the deals page dropped from polling every 5 seconds to every 5 minutes. The feed now reads the crawl's flags (running, done, error, last update) once per answer, with a test that fails without the fix.
- WebKit was not run: its browser build is not installed in the cloud machine (`playwright.config.ts` adds the WebKit projects wherever it is).
- Fixes made without a test of their own: the serving-only guard on the stale-price catch-up (`maybeRecoverStalePrices`), the Docker health-check URL, the cache timer above, and the light-theme contrast fixes (gain, loss and gold colours, faded labels, underlined links), which were measured with axe instead (section 3).

## 5. Experimental

- Card Show Mode: works end to end on the seed, including the seller's link (`/show/offer/:token`). Cut: the offline kit, camera start, binder pockets per card, recent comparable sales, the cash versus cash-plus-trade comparison and a list of declined offers.
- Buy thesis and strategy backtests: deterministic and labelled as analysis. The model scorecards with challengers were cut for machine capacity, so there is no claim of a demonstrated edge.
- Deal matching: rules with a review lane, scored on a small synthetic labelled set only. Non-English listings are hidden from the feed (a product decision for you).
- AI explanations: every model claim is checked against the evidence it was given, numbers against the calculators, and unsupported claims are withheld or replaced by deterministic copy. Tested against a fake provider only; no provider was called. There is no route yet for "why did this move".
- Grading from photos: sub-scores the model cannot support are shown as not measured. The outcome chart ("what you keep at each grade") uses the shared cost engine and your own chances; it never implies a certification.
- Market Overview covers Pokémon only; for One Piece the page says so and links to movers and sets.

## 6. Open defects and known gaps

Each area except the security pass was reviewed by an engineer who had not built it (stages 2, 4 and 5 of shell and settings were not reviewed either). Defects they could not fix in their own files were handed back and fixed afterwards, each with a test that fails without the fix: a bare One Piece number shared by two printings now lists both printings instead of "not found"; the card headline shows no price when the shared resolver has none, as every list does; Card Show Mode finds wishlist wants that name a finish and restores them whole on undo; a saved deal with a `javascript:` link is refused and never rendered; grading results can be read only by their owner; unknown prediction values are no longer explained as 0%; signing out clears device-only data tied to the account; and more listed in the commit messages. These are still open:

Correctness and data

- Price history: `repairStalePlateauCliffs` (`src/utils/priceHistory.ts`) still rewrites older chart values to a later value instead of marking them. A server error on price history reads as "not enough price history".
- Vault: the legacy `vaultService.getVaultStats` counts unknown-cost copies at market in `totalValue` (the server's `/vault/stats` and the shared summaries are right). Vault writes carry no idempotency key across devices; saving a grading result to the vault is guarded only in the browser.
- Wishlist: the heart on card, catalog and scan screens removes every finish's want for the card in one tap, with no undo, and the alert bell compares targets with the price saved when the want was added. Both predate the build. No screen outside the wishlist reads wish targets yet.
- Card Show Mode: a seller link is not revoked when the pile or offer changes or after an undo (it expires after 2 hours); the seller page renders inside the signed-in app shell; two open tabs can overwrite each other's queued actions in storage (the server stays idempotent).
- Movers: in a week with only falling movers, Discover's "Rising this week" says nothing qualified; the "hidden by your floor" count can undercount on a large market.
- Sets: "rarest gaps" ranks groups by fewest slots, a stand-in for pull rarity. One Piece set prices do not yet come from the shared resolver, so they have no receipts.
- Search: a cold broad One Piece query takes about 1.8 s (0.24 s warm).
- Forecast labels: the strategy backtest reports 0 for a strategy with no trades (the screen hides those).

Security and operations

- Grading: identify and analyze replay a stored result to any caller who sends the same operation id with byte-identical photos (low risk). There is no dedicated rate limit for model runs or exports, no endpoint that deletes grading photos, and no account deletion.
- Trade links do not expire; deleting the trade revokes the link. Resending a verification email reveals that an unverified account exists.
- Operations: in a single-process deployment (today's), a health probe can still start a price catch-up, as before this build; a serving-only process (`TCG_JOBS_ROLE=serve`) no longer does, but it still runs the start-up tasks. No screen reads the last-known-good snapshots yet. The Docker and nginx proposal in `docs/moonshot/OPERATIONS.md` was never built or run.

Interface

- Accessibility was scanned with axe on 9 routes; the other routes were not scanned. Making two wide tables scrollable from the keyboard puts `tabIndex` on a region, which jsx-a11y reports (2 of the 61 frontend lint warnings).
- About 33 class uses on legacy, mostly cut screens (`border-neon-*`, `border-border-*`, the shadcn button) still produce no CSS.
- Icon buttons stay 36 px on touch screens (other buttons are at least 44 px). The segmented switches (game, overview window) have no arrow-key movement: every option is a tab stop.
- Shell: the sign-in, session-expiry and password-change flows were tested in the browser test runner only; the cost settings (fees, shipping, tax, currency) do not yet reach other screens; the in-app reduce-motion setting does not reach the kit's animations (the system setting does).
- Home: the "next binder pocket" line and a resume action were not built, nor the strip of sibling prints on the featured card.

## 7. Needs your access, data or consent

- Merging and the API go together: on a push to `main`, `deploy.yml` and Vercel publish only the frontend, and the new frontend calls API routes the live API does not have yet (`/api/quotes`, `/api/show`, `/api/journal`, `/api/replay`, the tiered pack draw). Update the API on its host, with the migrations below, when you merge.
- A preview: remove the `moonshot/*` rule from `vercel.json` (a preview calls the live API).
- Pull request #63 is open for your review; CI runs there, on Node 20 and 22. Nothing was merged or deployed.
- Production settings: set `ADMIN_USERNAME` explicitly wherever the API runs. With `NODE_ENV=production` admin endpoints answer 403 without it; otherwise the default `admin` applies. Set `CARD_SCANNER_URL` only if the vision service runs on another machine; without it the API uses `127.0.0.1:5001`, as before (`docs/live-site.md`). A stable origin for the API (a named tunnel or a persistent host) needs your Cloudflare and Vercel access; `vercel.json` still points at the rotating quick tunnel.
- Migrations on the live database: new modules exist, including `users.sessions_valid_after` (migration 460, which ends sessions on password change) and saved deal basis (263). Run `backend/src/scripts/upgradeCheck.ts` against a copy first; nothing was migrated live. The rollback steps are in `docs/moonshot/OPERATIONS.md`.
- Real-data checks on the Mac snapshot: 30 and 90-day movers, sets totals beyond Evolving Skies, search timings, and `scripts/reconcile-prices.py`.
- The real deal watcher (`runDealWatch`) and any provider calls were never run. They need keys and your consent. Email used only the local mail sink.
- Product decisions: whether Japanese deals should show; whether "rarest gaps" should use pull rates.
- `backend/backend.log` is no longer tracked but is still in the history; removing it means rewriting history, which this build did not do.
- Your uncommitted deal-watcher edits in the Mac checkout are not in this branch.
- The live Mac backend was down from 03:09 to 04:41 PT and was restarted at your request (detached, with its log in your user log folder); one scheduled price update was interrupted and marked failed.

## 8. Verified locally, not live

Every result above comes from an isolated API (`TCG_ISOLATED=1`) on the synthetic seed or, before the build moved to the cloud, on the sanitized snapshot. The live site was only observed as a guest (`evidence/live/guest-observations.md`) and is unchanged by this branch. In the cloud, card art hosts are blocked, so screenshots show placeholder art.

## 9. Cut for machine capacity

Trade, slabs, insights, investments and performance passes; challenger and inventory scorecards; finish, family, pass, yearbook and overlooked features.

## 10. If this is picked up mid-way

`docs/moonshot/PROGRESS.md` holds the next command, the highest-value unfinished test and every area's review verdict.
