export const meta = {
  name: 'moonshot-wave1-continue',
  description: 'Continuation of wave 1 after the forced stop: a successor finishes each interrupted area from its handover, then an independent reviewer closes it',
  whenToUse: 'args.keys lists the areas to continue; args.design is compose or kit',
  phases: [
    { title: 'Build', detail: 'one owner per area, disjoint files' },
    { title: 'Extend', detail: 'second owner continues areas that have two stages' },
    { title: 'Review', detail: 'independent reviewer attacks the claims and fixes defects' },
    { title: 'Compose', detail: 'three materially different Home and card research compositions' },
    { title: 'Judge', detail: 'three lenses score the compositions from screenshots' },
    { title: 'Build kit', detail: 'production components for the chosen direction' },
  ],
}

const ROOT = '.'
const NOTES = (args && args.notes) || {}
function note(key) {
  return NOTES[key] ? `\nNOTE FROM THE INTEGRATION OWNER (current facts; act on them)\n${NOTES[key]}\n` : ''
}

const RULES = `
WORKTREE: ${ROOT} (git branch moonshot/collectors-annual). Every path below is relative to it. cd there first and stay there.

You are one engineer on a team working IN PARALLEL in this same working tree on a long autonomous build of TCGTracker, a Pokemon (English and Japanese) and One Piece collector app: React/Vite/TypeScript frontend in src/, Express/SQLite/TypeScript backend in backend/, shared TypeScript in packages/shared, a Python vision service in card-scanner-backend/, dataset tooling in grading-dataset/. An integration owner coordinates, runs the full suites, and commits.

The owner's full brief is at .isolated/brief/brief.txt (318 lines). Lines 1-24 describe the product and how the job is run; the sections for your area are listed in your task. Read them first: they are the spec. Treat observations in it as reproduction leads, never as constants to hardcode. Also read docs/design/collectors-exchange.md if you touch UI.

HARD RULES (breaking one damages a live production system or another engineer's work)
1. Stay inside the worktree. The parent checkout <main checkout> (everything outside .claude/worktrees/moonshot) is the owner's LIVE checkout: a production backend runs there on port 3001 under nodemon (it restarts when files change) with the live 22 GB SQLite database and two Cloudflare tunnels. Never read, write, run or cd there. Never use port 3001. Never kill a process you did not start (kill by the PID you recorded; never pkill or killall by name).
2. Git is read-only for you: no add, commit, stash, reset, checkout, restore, clean, rebase, merge, push or worktree commands. git diff, status, log and show are fine.
3. No external side effects: no network writes, no paid or keyed provider calls, no emails, no deploys, no publishing. Read-only fetches of public documentation are fine when essential. Never run scripts/api-tunnel.sh, anything in backend/scripts/, the real deal watcher, a live migration or any upload.
4. Edit only files in YOUR OWNERSHIP. Other engineers are editing other files at this moment. If you need a change in a file you do not own: for a registry file named in your task you may make one minimal additive edit with the Edit tool (never rewrite or reformat the file); otherwise do not touch it and list the request in needsFromOthers.
5. No dependency changes: do not edit package.json, lockfiles or requirements files and do not npm or pip install into the project. A Python venv under .isolated/venvs/ is fine. If something seems to need a new dependency, build it without one and say so.
6. Data. A sanitized read-only snapshot of production market data is at .isolated/snapshot/tcg-prices.db (22 GB, personal tables emptied). Query it read-only only: sqlite3 "file:.isolated/snapshot/tcg-prices.db?mode=ro&immutable=1". For a private writable copy: mkdir -p .isolated/run/NAME && cp -c .isolated/snapshot/tcg-prices.db .isolated/run/NAME/tcg.db && chmod u+w .isolated/run/NAME/tcg.db (an instant copy-on-write clone). Fixtures committed to the repo must be small and synthetic or hand-written frozen values with invented people. Never print or copy personal data. Scratch output, logs, screenshots and evidence go under .isolated/ (git-ignored), never into tracked folders.
7. Running things, under a hard machine limit. At 04:10 PT today every agent on this build was stopped because the machine ran out of memory. This item is the condition for running again; follow it exactly.
 (a) Heavy commands are queued machine-wide by shims already installed in node_modules/.bin: tsc, eslint, jest, vitest, vite build, ts-node scripts and Playwright run at most two at a time across all engineers, jest and vitest with at most 2 workers. A line starting "[heavy] waiting to start" is the queue, not an error: wait for it, never start a second copy, never call the real binaries directly or otherwise bypass the shims. A command that uses no CPU for four minutes is stopped as hung.
 (b) Run only targeted tests for the files you changed (npx vitest run PATHS; cd backend && npx jest PATHS). Never a whole suite: the integration owner runs those. Run the type-check for your side once near the end, not after every edit.
 (c) Shared and read-mostly, run by the integration owner: isolated API http://127.0.0.1:4101 (snapshot data, this tree's backend code as of its last restart, jobs off, outbound network blocked; do not write through it) and dev frontend http://127.0.0.1:5183 (hot-reloads this tree, proxies /api to 4101). Prefer in-process tests (supertest with in-memory SQLite, see backend/src/test/jest.setupEnv.ts; vitest with mocked fetch) over any private server.
 (d) Only when your work cannot be verified otherwise: a private API with scripts/isolated-api.sh NAME PORT [snapshot|empty] in the background on a port from YOUR PORTS (it refuses the live database and port 3001, sends email to .isolated/run/NAME/storage/mail and keeps scheduled jobs off), and a private dev server only as VITE_API_URL=http://127.0.0.1:YOUR_API_PORT npx vite --port PORT --strictPort (it refuses to start without VITE_API_URL, because the default would proxy to the live port). Each private server takes one of three machine-wide server slots, is stopped automatically after 30 minutes, and must be stopped by you (kill the PID you recorded) the moment you are done with it. If no slot is free the command says so and exits: use the shared servers or in-process tests.
 (e) Browsers: one at a time machine-wide. Screenshots: node scripts/shot.mjs URL OUT.png [--w 390 --h 844] [--theme dark] [--game onepiece] [--full] [--console] (it queues by itself), then view the PNG with the Read tool. Any other script that launches a browser: .isolated/bin/heavy run --pool browser -- node YOUR_SCRIPT.
 (f) Anything else heavy (pytest, model code, sqlite3 scans of the 22 GB snapshot, long node scripts): .isolated/bin/heavy run -- COMMAND.
8. The machine has 10 cores and 16 GB and is shared with the owner's own live processes, which must not be starved again. Type errors in files you do not own can appear while others are mid-edit; ignore those and fix only what you caused.
9. Quality bar. Reproduce a bug with a failing test before fixing it, and keep the test. Unknown is never 0. Money math in integer cents or exact decimals. Deterministic logic: inject clocks and seeds; no Date.now() or Math.random() inside pure logic. No Coming soon, fake metrics, placeholder UI, dead alternate UI or TODO stubs in shipped code. No disabled or skipped tests and no blanket lint suppressions. UI uses the semantic tokens and the exchange kit in src/components/exchange, works in both themes and on a 390 px phone, has no hex colours in class strings, no rounded-2xl, no uppercase eyebrow labels, and plain collector-literate copy. Match the surrounding code; comment only where the why is not obvious.
10. New database tables or columns go in YOUR migration module only (backend/src/db/migrationModules/AREA.ts, ids in its reserved range, idempotent, never dropping user data). backend/src/db/migrations.ts is frozen.
11. Before you finish: your area's tests pass; eslint and prettier --check pass on the files you touched (frontend: npx eslint FILES && npx prettier --check FILES from the root; backend: the same from backend/); type-check is clean for your files (frontend: nice -n 10 npx tsc -p tsconfig.app.json --noEmit --composite false --incremental false --declaration false; backend: cd backend && nice -n 10 npx tsc --noEmit -p tsconfig.json). Do NOT run tsc -b or npm run build: they write shared build caches.
Do not write planning or design documents. Report honestly what you verified and how, what you could not verify, and what remains. Your final message is read by a program: return only the requested structured report.
`

const REPORT = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'What now works, in plain language, 5-12 sentences' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    testsAdded: { type: 'array', items: { type: 'string' } },
    testCommands: { type: 'array', items: { type: 'string' }, description: 'Exact commands that run the tests for this area' },
    testResults: { type: 'string', description: 'Counts passed/failed from your last run' },
    verified: { type: 'array', items: { type: 'string' }, description: 'Each behaviour you verified and how' },
    notVerified: { type: 'array', items: { type: 'string' } },
    contracts: { type: 'string', description: 'Public types, functions, endpoints other areas should use, with file paths' },
    needsFromOthers: { type: 'array', items: { type: 'string' }, description: 'Changes needed in files you do not own' },
    risks: { type: 'array', items: { type: 'string' } },
  },
  required: ['summary', 'filesChanged', 'testCommands', 'testResults', 'verified', 'notVerified', 'contracts', 'needsFromOthers', 'risks'],
}

const REVIEW = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['solid', 'solid-after-fixes', 'gaps-remain'] },
    summary: { type: 'string' },
    defects: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: { type: 'string' },
          severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          fixed: { type: 'boolean' },
        },
        required: ['description', 'severity', 'fixed'],
      },
    },
    testsAdded: { type: 'array', items: { type: 'string' } },
    testCommands: { type: 'array', items: { type: 'string' } },
    testResults: { type: 'string' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    remainingGaps: { type: 'array', items: { type: 'string' } },
    contracts: { type: 'string', description: 'Final public contract of this area for other areas, with file paths' },
    needsFromOthers: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'summary', 'defects', 'testCommands', 'testResults', 'filesChanged', 'remainingGaps', 'contracts', 'needsFromOthers'],
}

const AREAS = {
  // ------------------------------------------------------------------ core
  vault: {
    title: 'Vault preservation and account sync',
    brief: 'lines 28-36 (first reproduction 1), plus lines 97-98 for where the vault is going',
    ports: '4210-4219',
    ownership: `packages/shared/src/vault/** (new), src/services/{vaultService,vaultSyncService,portfolioApiService,userDataSyncService}.ts, src/hooks/useVault.ts, src/utils/{vaultCost,vaultOwnership,portfolio}.ts, src/features/vault/{ledger.ts,portfolioTimeline.ts}, src/features/vault/sync/** (new), backend/src/routes/portfolio.ts, backend/src/services/portfolioService.ts, backend/src/db/migrationModules/vault.ts (ids 100-119), and tests beside them. Registry: packages/shared/src/index.ts (one export line). Not yours: src/features/vault/components/** (a later wave redesigns them; only the smallest wiring edit if the app would otherwise not compile).`,
    stages: [
      `STAGE 1 of 2 (server and shared contract). A second engineer will build the client on top of what you publish, so finish the contract and the server completely.
1. Reproduce first. Trace src/services/vaultService.ts -> vaultSyncService.ts -> portfolioApiService.ts -> backend/src/routes/portfolio.ts -> services/portfolioService.ts. Write failing backend integration tests (supertest, in-memory DB) that show: a sync carrying only one game's cards deletes the other game's open lots and collection rows; two purchases of the same printing at different costs and dates collapse; purchase_price || 0 turns unknown cost into a $0 basis in getPortfolioStats. Keep these as permanent regression tests.
2. Design and implement in packages/shared/src/vault a contract with: stable lot/copy ids separate from catalog identity; explicit game scope on every lot; cost basis as three distinct states (known amount in integer cents including an explicit confirmed zero such as a gift, unknown, legacy-unverified) that survive every round trip; versioned mutations (mutationId for idempotency, baseVersion for optimistic concurrency, a per-account monotonically increasing version, ordered application, deletion tombstones, explicit scoped deletions, recoverable conflicts returned to the client rather than silently resolved); a transaction group so several lot changes can be applied as ONE atomic, idempotent, undoable unit (a bundle bought at a card show, an accepted trade); partial sales with realized P/L and sold-lot foreign keys that survive; links from a lot to images, grading reports and binder pockets that are never dropped by a sync.
3. Implement the server: migration(s) in your module that add what is needed without dropping or rewriting existing rows (existing user_collections / portfolio_lots data must be migrated in place or lazily, verified by a migration-upgrade test that starts from the old schema with rows in it and a restore test); account-scoped storage with object-level authorization (user B can never read or mutate user A's lots; test it); new endpoints for listing lots (by game, since a version) and applying a mutation batch; safe handling of old clients: the legacy replace-all sync endpoint must never again delete anything outside what the request explicitly scopes. Either make a legacy snapshot a game-scoped, additive, validated upsert with no implicit deletions, or reject ambiguous snapshots with an actionable upgrade error. Validate the parsed payload that is actually used. A legacy row that cannot be decoded must remain recoverable, not dropped.
4. Fix getPortfolioStats and row decoding: explicit zero, unknown and legacy-unverified stay distinct; a missing quote is never a $0 holding or a loss. The brief's fixture (one $40 purchase, one confirmed $0 gift, one unknown, all marked at $60 -> $180 market value, $120 comparable market value, $40 known basis, $80 unrealized gain on two known copies) must be a passing test.
5. Tests for: two users; two games; reversed request arrival order; a lost ACK followed by a replay of the same mutation (exactly one effect); accidental double tap; partial sale then edit; deletion tombstone vs concurrent edit; conflict response shape; after-migration and after-restore invariants.
Publish in your report the exact contract (types, endpoints, request/response examples, error codes) for the client engineer.`,
      `STAGE 2 of 2 (client). The server and shared contract were just built by another engineer; their report is below. Read the code they wrote before relying on the report.
1. Reproduce the client-side loss paths with failing vitest tests first: syncVaultToServer(vaultCards) called with only the active game's array; syncVaultOnLogin replacing local data when the remote has any rows; lots of the same card and condition merging on the client.
2. Rebuild the client vault storage and sync on the new contract: local lots with stable ids and explicit game scope; an ordered, persisted outbox of versioned mutations with idempotent retry, optimistic concurrency and conflict surfacing; offline add then reconnect; two tabs (storage events or BroadcastChannel) converging without loss; a partial payload can never mean replace all; deletions explicit and scoped. Migrate the old localStorage arrays only after validation, keep a recoverable pre-migration snapshot, and never destroy an entry that cannot be decoded.
3. Separate guest import from account sync: on sign-in with guest data present show a preview with counts per game (new, matching, conflicting), keep a recoverable pre-merge snapshot, allow export before any repair or merge, and never replace local data just because the remote has rows. Build the small UI for this (preview, conflict recovery, export, sync status) under src/features/vault/sync/ using the exchange kit; a later wave restyles the vault pages, so keep it compact and self-contained.
4. Audit src/utils/vaultCost.ts and src/features/vault/ledger.ts against the server stats: the three cost states survive client -> server -> client; different acquisitions of the same card are preserved and combined only for display.
5. Tests (vitest, with a fake server implementing the contract or the real router where practical): the brief's scenario with two users, a guest snapshot, two games, two local tabs and an offline device: user A has two purchases of the same printing at different costs and dates, a reverse copy, a slab and a One Piece holding; sell part of one lot; edit only a Pokemon note; sign out and back in; reverse request arrival order; lose an ACK; replay the write; add a card offline and reconnect. Assert all unrelated quantities, exact variants, cost flags, notes, dates, linked images, grading reports, pocket references, realized P/L and the second game survive, and user B never sees A's data.
Keep the existing public hooks and functions that other features call (useVault and friends) working, or adapt their callers minimally and list them. Publish the client API other features should use to add, edit, sell and remove lots and to apply a multi-lot transaction with undo.`,
    ],
  },
  price: {
    title: 'Price and identity contract; one card reconciles everywhere',
    brief: 'lines 38-42 (first reproduction 2) and 122-134 (price and identity system, items 1-5). Items 6 (movers) and 7 (alerts) belong to other engineers.',
    ports: '4220-4229',
    ownership: `packages/shared/src/pricing/** (new), backend/src/pricing/** (new), backend/src/routes/quotes.ts (new), backend/src/services/{canonicalPriceService,usdRawPrice,onePiecePriceResolver,priceChartingResolver,gradedPriceService,soldGuideHistory,soldGuideHistoryParse}.ts, backend/src/services/buyThesis/service.ts, backend/src/routes/priceHistory.ts EXCEPT the /money-flow, /top-movers and /top-slab-movers handlers (another engineer is editing those three handlers; do not move or reformat them), backend/src/db/migrationModules/pricing.ts (ids 120-139), src/utils/{cardPrice,priceHistory,resolveListingPrice}.ts, src/features/card-research/{useCardResearch.ts,quote.ts}, src/services/{gradedPricesApi,buyThesisApi}.ts and the history/chart functions of src/services/priceHistoryApi.ts (another engineer is moving the mover functions out of that file; leave those alone), plus tests. Registries: packages/shared/src/index.ts (one export line), backend/src/routes.ts (one app.use line for the quotes router). Minimal logic-only wiring edits are allowed in src/features/card-research/{CardResearchPage,InvestmentResearch,SlabPriceHistory}.tsx and src/features/home/CardLookup.tsx; a later wave redesigns those screens, so do not restyle them. Not yours: src/components/exchange/** (design engineers).`,
    stages: [
      `STAGE 1 of 2 (shared contract, resolver, backend). A second engineer adopts it in the client next.
1. Trace a real card end to end on the snapshot (read-only) and through the shared API on 4101: Umbreon VMAX, Evolving Skies 215, card id swsh7-215. Record for each number the app can show (search result price, set checklist price, detail headline per finish, lowest listing, PriceCharting ungraded, buy-analysis reference, range, graded guides) which table, source, variant, condition, observation date and code path produced it. Find the same-basis disagreements and their causes. Check specifically: marketPrice overriding an explicitly requested finish; most-expensive-finish selection; cardId LIMIT 1 in buyThesis/service.ts; dropped source fields; default variant vs selected variant; stale rows; date-only strings and timezone rendering; misleading source labels; a carried-forward mark presented as a fresh observation. Repeat the trace for one Japanese card and one One Piece card with a parallel art.
2. Build packages/shared/src/pricing: (a) identity types that keep separate game -> localized set/release -> catalog card -> exact printing/art and edition -> variant/finish -> raw condition or slab company, grade and special designation -> provider product/variant ids, with number normalization that preserves leading zeros, suffixes, promo punctuation and parallel distinctions and keeps the original value; (b) an observation type with native amount and currency in minor units or exact decimals, scale, source marketplace, feed, observation kind (market mark, ask, listing low, sold guide, sale, graded guide, forecast input...), exact scope, observed/trade time, first-available time, ingestion run, as-of market day, sample window/count when real, eligibility flags; unknown distinct from zero; (c) a deterministic quote resolver: inputs are requested identity, purpose, cutoff time, currency and the eligible observations; output is the selected quote with basis, freshness, a stable reproducible trace reference, and reason codes for every rejected candidate; with distinct documented policies for market mark, executable ask, comparable sold guide, sale, grading, alerts, simulated packs and modeling. No blind averages; same-date feed disagreement preserves the spread; the last reliable observation stays visibly dated; a euro Cardmarket price is never read as USD, a last sale never as a guide, a mixed-condition average never as NM, an ask never as an executed price; refresh date, last changed price and last actual sale are separate fields; (d) a receipt model that a UI can render in one line at rest (finish, condition, date) and expand to source, kind, matching print, observation time, excluded data, coverage, why the selected quote won, native and normalized amount; plus a comparison model that reconciles two different dollar amounts for the same card by naming the basis difference. Same print + condition + currency + purpose + snapshot + time must give the same cents everywhere. Never special-case a card id.
3. Golden tests: a frozen regression fixture using the historic Umbreon values from the brief (fixture only); Pokemon reverse vs normal; first edition vs unlimited; Japanese vs English; a promotional reprint; a shared name and number; One Piece parallels; signed or stamped art; two grading labels with the same numeric grade (for example BGS 10 Black Label vs BGS 10, CGC Pristine vs CGC 10); unknown vs zero; currency handling and rounding at the boundary; determinism (same inputs -> same trace reference).
4. Backend: route the existing price readers you own through the resolver where they pick a headline (canonicalPriceService, usdRawPrice, onePiecePriceResolver, PriceCharting resolution, the chart/history endpoints, buyThesis/service.ts) while preserving old API response fields so current clients keep working; add GET endpoints under /api/quotes that return a resolved quote with its receipt for an identity and purpose, and a batch form for lists. Fix the bugs you found in step 1 at the source with tests. Document columns and source mappings briefly in a README inside backend/src/pricing.
5. If time remains: a read-only ingestion audit script in backend/src/pricing that runs against a database path (never the live one) and reports silent truncation, stale catalog overwrites, partial provider coverage, duplicated backfills, source-switch cliffs, currency errors, suspicious price/low ratios, carried-forward sold guides and repeated plateaus, with a dry-run mode that proves an identical second run. Write its output under .isolated/evidence/pricing/.
Publish the contract precisely (type names, resolver signature, policies, endpoint shapes, example receipt JSON) for the client engineer and for the design engineers who render the receipt.`,
      `STAGE 2 of 2 (client adoption and reconciliation). The shared pricing contract, resolver and /api/quotes endpoints were just built; the report is below. Read the code before relying on the report.
1. Reproduce in vitest first: the client paths that make one card show different same-basis numbers (CardLookup -> src/utils/cardPrice.ts -> card-research/useCardResearch.ts and quote.ts -> price history, mappings, graded guides, buy thesis, ledgers). Include marketPrice overriding an explicitly requested finish and most-expensive-finish selection. A numerical tolerance such as figuresDisagree's 25% cannot decide whether two numbers measure the same thing: replace it with a basis comparison from the contract.
2. Make every client price reader you own use the shared resolver/receipt (or the /api/quotes endpoint) so that for the same print, condition, currency, purpose, snapshot and time, search results, the set checklist, card detail, comparison and research agree to the cent; where bases legitimately differ, expose the receipt and comparison data so the UI can show the difference before the user acts. No chart range switch may change today's headline. Export small pure helpers other features can call (vault, wishlist, trade, deals, binders, sets) to get a quote plus receipt for a card and finish, and list in needsFromOthers which callers elsewhere still extract prices their own way (file and line).
3. Fix races: switch finish and switch game mid-request, delayed old responses, and fast navigation between cards. The old chart, analysis, fees and photo estimate must never appear under the new identity. Use request cancellation and identity-keyed state; prove it with tests that resolve requests out of order.
4. Dates: observation date, sale date and carried-forward marks are rendered from the contract's fields with correct timezone handling for date-only strings (a market day is not shifted by the viewer's timezone); a stale guide says its own date. Test with a fixed clock in at least two timezones.
5. Verify on the running app (dev frontend 5183, both games): search Umbreon VMAX, open /card/swsh7-215, compare with /sets/swsh7 and the Home lookup. Capture before/after numbers in .isolated/evidence/pricing/reconciliation.md and screenshots under .isolated/shots/pricing/. State plainly which differences remain and why they are different bases.`,
    ],
  },
  cost: {
    title: 'One cost engine for every decision',
    brief: 'lines 140-154 (one cost engine) and line 217 (ownerDistribution and expectedFromMass audit)',
    ports: '4230-4239',
    ownership: `packages/shared/src/cost/** (new), src/features/card-research/{gradingEconomics.ts,GradingCalculator.tsx}, src/features/grading/{psaFees.ts,gradingDecision.ts}, backend/src/services/{gradeWorthinessService,gradedSpreadService}.ts, backend/src/services/buyThesis/signals.ts, and tests. Registry: packages/shared/src/index.ts (one export line). Not yours (other engineers; report what they must adopt, with exact function names): strategyBacktest, Deals, Trade, investment rankings, the rest of src/features/grading and buyThesis.`,
    stages: [
      `1. Inventory the money math in gradingEconomics.ts, grading/psaFees.ts, gradingDecision.ts, gradeWorthinessService.ts, buyThesis/signals.ts, backend/src/services/strategyBacktest, Deals (backend/src/utils/dealScoring.ts, gradedDealQuote.ts), Trade (src/features/trade/fairness.ts) and investment rankings. Record duplicated tier logic, differing fee defaults, fallback percentage fees, raw acquisition vs declared slab value, and a PSA default applied when another grader is selected. Write failing tests that show two screens giving different answers for the same copy and assumptions.
2. Build packages/shared/src/cost: integer-cent arithmetic with explicit rounding at the boundary; explicit, named terms (netSale(s) = s x (1 - variableFee) - fixedFee - sellerShipping; cashCost = paidPrice + buyerShipping + purchaseTax; sellRawProfit; gradeProfit(g); gradingAdvantage(g)); marketplace and payment fees, fixed fees, optional taxes, shipping both directions, grading fee tiers with tier changes and upcharges by declared value, insurance counted once, combined shipping allocated across a batch (a batch must not pay the shared freight on every card; deterministic remainder distribution), turnaround and an optional time-cost assumption. Fee schedules are data with a source and an as-of date: do not present any grader's fee schedule as current unless you verified it against the provider's official, dated terms during this task; otherwise label it an editable estimate with source and date, and make every assumption user-editable. Per-grader schedules: never apply a PSA default when another grader is selected.
3. Decisions: for an owned card compare incremental grading proceeds with selling raw now even when purchase cost is unknown (never subtract a sunk cost twice); for a prospective purchase compare buying raw and submitting against buying the selected slab directly or passing. Outputs name gross spread, net dollars, the return denominator and which costs are missing. Solvers for break-even sale price, maximum offer and minimum required gem probability only for explicitly defined scenarios, correct under nonlinear (tiered) fees, returning impossible when a threshold cannot be met. Scenario P/L and unconditional expected value are different outputs; refuse an unconditional EV when material probability mass is unpriced, and say how much.
4. Golden test from the brief, exact to the cent: 10% variable fee, $2 fixed fee, $3 seller shipping, $100 paid, $5 buyer shipping, $25 incremental grading expense, raw/9/10 sale prices $130/$140/$220 -> raw net proceeds $112, raw profit $7, grade 9 profit -$9, grade 10 profit $63, the 10 beats raw by $56; hypothetical two-outcome break-even probability of a 10 versus selling raw is 16/72; at a user-specified 25% chance expected grade profit is $9, $2 better than raw. Also test a missing 9 price, a no-grade outcome, a price drop during turnaround, exact tier boundaries, batch freight allocation and nonlinear break-evens.
5. Audit ownerDistribution and expectedFromMass in src/features/grading/gradingDecision.ts. Fixed outputs such as 48% PSA 10 for a score of at least 9.5 are hypotheses: replace unsupported odds with explicit user scenarios (or clearly labelled, editable assumptions with no claim of calibration); pricing only some outcomes and renormalizing must not erase the downside; never equate the share of past submissions graded 10 with this copy's chance of a 10.
6. Migrate the files you own onto the engine so the same copy with the same assumptions gives the same answer in the card research calculator, the grading decision, the worth-grading service and buy-thesis signals. Keep existing exports working for callers you do not own, or list the exact call sites to change. Publish the engine API with a short example for the other areas.`,
    ],
  },
  e2e: {
    title: 'Fixtures, end-to-end harness and one verification command',
    brief: 'lines 20, 24, 59 and 273-310 (quality bar and endgame). You build the harness and the first stories; later waves add the rest.',
    ports: '4240-4249',
    ownership: `e2e/** (new), playwright.config.ts (new), scripts/verify.sh (new), scripts/e2e-env.sh (new), backend/src/scripts/{buildSampleDb,seedFixtures}.ts (new), backend/src/testSupport/** (new), docs/moonshot/ACCEPTANCE.md (new). You alone may add entries to the "scripts" block of the root package.json (scripts only, no dependencies; @playwright/test 1.66 with Chromium and WebKit is already installed).`,
    stages: [
      `1. Sample database. Write backend/src/scripts/buildSampleDb.ts: given a source database path (use the read-only snapshot; never the live database, refuse any path outside .isolated or the temp directory) and an output path under .isolated/, build a compact, deterministic SQLite file with the full schema and the complete rows (catalog, mappings, price history, graded prices and history, population, predictions, set data) for a curated list of prints: all of Evolving Skies (swsh7, including swsh7-215 Umbreon VMAX), Base Set Charizard 4/102 and its edition variants, several Japanese cards that exist in the index, One Piece OP05-119 and a number with multiple parallel arts, cards with sparse history, one-observation cards, cards with no price, a slab-heavy card, plus enough of the latest dates across the catalog for the mover and market summary endpoints to return rows. No personal tables. Print row counts and a content fingerprint; a second run must produce an identical fingerprint. Target well under 300 MB. Output to .isolated/sample/tcg-sample.db.
2. Synthetic actors. backend/src/scripts/seedFixtures.ts (or a test-support module) that creates disposable local users through the real services with invented identities (collector A, collector B) and fixture holdings, for use against an isolated instance only (it must refuse to run unless TCG_ISOLATED=1).
3. Playwright. playwright.config.ts with Chromium and WebKit projects, phone (390x844) and desktop (1440x900) variants, base URL from an env var, and a webServer setup that starts an isolated API on the sample database (scripts/isolated-api.sh, your ports) and serves the local PRODUCTION build of the frontend with /api proxied to it. Build the frontend with npx vite build --outDir .isolated/e2e-dist (do not write to dist/ and do not run tsc -b). Tests must be resilient to visual redesign: select by role, label and stable data-testid hooks you add sparingly, never by layout.
4. First stories: (a) route smoke for every public route in src/App.tsx at phone and desktop size, both games where relevant: renders its main heading or primary content, no uncaught page errors, no unhandled rejections, no failed same-origin API calls other than documented unavailable-provider states; (b) guest Home -> search an exact print -> card research -> change finish -> add a lot to the vault -> reload -> it is still there; (c) register, read the verification link from the local mail sink (.isolated/run/NAME/storage/mail), verify, sign in, sign out; a second user cannot see the first user's vault (through the UI and by calling the API with the other session). Mark tests that depend on features other engineers are building right now (new vault sync, receipts) as separate spec files so they can be extended later; do not skip anything that should pass today.
5. scripts/verify.sh: one non-destructive local verification command that runs, in order and with a clear summary table at the end: shared build, frontend type-check, lint, format check, vitest, production build, backend lint, backend tests in band, backend build to a temp outDir, Python tests when a venv exists under .isolated/venvs (skipped with a visible reason otherwise), then the end-to-end suite. Flags to run a subset. It must never touch port 3001, the live database or the network, and must exit non-zero on any failure. Add npm scripts verify and e2e.
6. docs/moonshot/ACCEPTANCE.md: one compact acceptance matrix: every public route and critical subview x (live observation from the brief, local reproduction, test that covers it, outcome). Fill in what you actually verified; mark the rest unverified. Keep it short enough to maintain.
Run the suite and report real pass/fail counts per browser. If WebKit cannot run something, say exactly what.`,
    ],
  },
  // ---------------------------------------------------------------- market
  movers: {
    title: 'Market emptiness fixed at the source (movers and Money Flow)',
    brief: 'lines 44-48 (first reproduction 3) and line 136 (price system item 6: movers)',
    ports: '4250-4259',
    ownership: `backend/src/services/{rawTopMovers,slabTopMovers,topMoversQuality,moneyFlowService,moneyFlowAggregate,moneyFlowImages}.ts, ONLY the /money-flow, /top-movers and /top-slab-movers handlers inside backend/src/routes/priceHistory.ts (another engineer owns the rest of that file: keep your edits inside those three handler blocks and do not reformat the file), backend/src/db/migrationModules/market.ts (ids 140-159), src/features/home/MarketMovers.tsx, src/features/catalog/DiscoverShowcase.tsx, src/services/moneyFlowApi.ts, src/services/moversApi.ts (new: move the mover fetchers out of src/services/priceHistoryApi.ts into it and leave re-exports behind in one small edit; another engineer owns the rest of that file), src/features/money-flow/hooks/useMoneyFlow.ts, src/utils/topMovers.ts, scripts/money-flow-*.cjs, and tests. Not yours: the layout of src/features/money-flow/components/** and HomePage.tsx (a later wave); state handling fixes inside MoneyFlowPage.tsx are allowed if minimal.`,
    stages: [
      `Known local reproduction: against the snapshot (prices through 2026-12-18) the Home page at http://127.0.0.1:5183/ shows "No market movement data right now" for 7d movers. So this is not only a tunnel outage.
1. Reproduce and find root causes with the shared API on 4101 and read-only SQL on the snapshot: Home 7d movers in both games, the One Piece 30d view, Discover "no movement", /money-flow taking up to a minute or timing out, Slabs ranking zero. Time each endpoint cold and warm. Inspect MarketMovers.tsx, DiscoverShowcase.tsx, priceHistoryApi.ts, moneyFlowApi.ts, useMoneyFlow.ts, routes/priceHistory.ts, rawTopMovers.ts, slabTopMovers.ts, topMoversQuality.ts and moneyFlowService.ts. Known leads: the Home label reads game state but the effect depends on days and the fetch/cache key lacks game; Money Flow requests pass days alone; a failure can become an empty array or cached data without freshness context; one global MAX(date) from a partially loaded feed; the raw feed list may not fit One Piece sources; a missing image disqualifying a valid mover. Do not conclude the market was flat.
2. Fix query, route, SQL, cache and UI together. Derive movers from eligible comparable endpoints with a documented window tolerance in calendar days; keep the same-source protection in topMoversQuality; report actual elapsed time; distinguish raw, graded, market, sale and active listing; use the latest sufficiently complete snapshot per game, source and cohort; track the unfiltered universe, excluded count by reason and the denominator; never label a market unchanged when today's rows were copied forward; disclose the effect of the price floor. Share one selection module for Home, catalog and overview even if display filters differ. Cache keys include every dimension that changes the result (game, window, basis, data version) and a corrected same-day import must invalidate them. Bound the work: if a full-universe computation is the reason a user waits a minute, precompute or maintain a summary after ingest (migration in your module) and serve the previous complete version during a refresh. Do not just raise timeouts.
3. API and UI states: healthy, partial, slow, stale, rate-limited, offline, unsupported game, real zero and no qualifying rows are distinct in the response and on screen, each dated, with a way to keep searching or exploring a recent set while market data is late.
4. Tests: an immediate game switch mid-flight; a delayed old response arriving after a new one; day rollover; refreshing the same date after an ingestion repair; 24h, 7d, 30d, 90d windows; holidays; partial midnight loads; reversed order; duplicate points; sparse histories; a real spike confirmed by independent observations; a spurious 99% source-switch crash; a feed with zero qualifying cards; thresholds at both endpoints.
5. Verify on the running app with screenshots under .isolated/shots/movers/ (Home both games, Discover, /money-flow) and record before/after endpoint timings (cold, warm, sample counts) in .isolated/evidence/movers/timings.md.`,
    ],
  },
  sets: {
    title: 'Sets: explicit scope and reconciled completion figures',
    brief: 'lines 50-52 (first reproduction 4); read lines 94-95 for where the Sets area is going',
    ports: '4260-4269',
    ownership: `src/services/{setTrackerService,setWishlistService}.ts, src/utils/{setValueHistory,setCardSort}.ts, src/hooks/{useSets,useSetReleaseDates}.ts, src/features/sets/**, backend/src/services/{setTrackerService,setListService}.ts, backend/src/routes/setTracker.ts, and tests. Not yours: price extraction helpers in src/utils/cardPrice.ts (another engineer is rebuilding them on a shared quote contract in packages/shared/src/pricing; call what exists and note where you still read a price yourself).`,
    stages: [
      `1. Reproduce with a failing test and on the running app (http://127.0.0.1:5183/sets/swsh7): Evolving Skies showed 0/237 owned with a set value of $8,028.98 including 132 reverse holos and a cost to complete of $7,984.99. Find where the $43.99 difference comes from in src/services/setTrackerService.ts, backend setTrackerService.ts and SetDetail.tsx (the client can compare a master-set total with missing primary cards).
2. Add explicit scope: numbered checklist, master set, and custom. Required slots come from the catalog, not from which variants happen to have a price today. Every panel, chart, export, binder hand-off and wishlist hand-off shows owned and missing count, cost and price coverage under the same scope. With zero owned and full price coverage, same-scope cost to complete equals same-scope value before fees. Missing prices stay unknown and are counted as unpriced, never as zero. A reverse-only owner never completes two pockets unintentionally. One Piece sets and parallels are first-class wherever the catalog supports them. No priced-only denominators.
3. Put the scope maths in a pure, tested module shared by client and server paths (or one side calling the other), with fixtures: zero owned full coverage; partial coverage; reverse-only owner; duplicate lots; a variant with no price; a One Piece set with parallels; the frozen Evolving Skies numbers as a regression fixture only.
4. UI: a compact scope control on the set page whose choice lives in the URL; the same scope label on the value, cost-to-complete, progress and export. Keep the existing strong set hero. Add the stable-basket completion cost history with a coverage rule if the data supports it, separating the history of today's missing basket from progress as holdings changed; otherwise say what is missing.
5. Verify with screenshots under .isolated/shots/sets/ at 1440 and 390 wide, both themes, and state the reconciled figures.`,
    ],
  },
  browse: {
    title: 'Browse filters, pending counts and full-universe filtering',
    brief: 'line 56 (first bullet of reproduction 5) and line 90 (Discover search behaviour you must not break; a later wave builds multilingual search on top)',
    ports: '4270-4279',
    ownership: `src/pages/BrowsePage.tsx, src/features/catalog/{FilterRail.tsx,EraExplorer.tsx,catalogFilters.ts,CatalogItems.tsx,useIncrementalReveal.ts,QuickPreviewFacts.tsx}, src/utils/{browseInvestmentFilters,sorting}.ts, src/hooks/{useCards,usePokemonCards}.ts, backend/src/routes/cardSearch/{searchRoutes,catalogRoutes}.ts, and tests. Not yours: src/features/catalog/DiscoverShowcase.tsx (another engineer).`,
    stages: [
      `1. Reproduce with failing tests (React Testing Library and, for the real browser path, a small Playwright script run with node against http://127.0.0.1:5183/browse; @playwright/test is installed): on empty /browse the Filters button focuses the search box instead of opening the filters (inspect BrowsePage's onAdvanced handler); set-era counts read 0/0/0 before loading to real totals.
2. Fix: the Filters control opens the actual filters before any search, on desktop and in the mobile drawer; clear, Enter, Escape, URL round trip, browser back and focus restoration all work and are tested; pending state instead of false totals for counts that are still loading (never render a zero that is not a measured zero).
3. Audit filtering and pagination: filters and sorts must apply to the full matching universe before paginating, never only to the first loaded page; missing values sort last in both directions. Where the client filters a partial page, move the predicate to the query (searchRoutes/catalogRoutes) with tests on an in-memory fixture, and keep exact id matches first. Restore query, filters, scroll and focus after visiting a card, reloading and going back.
4. Keyboard and screen-reader pass on the filter rail and drawer: focus trap in the drawer, Escape returns focus to the trigger, live count announcements, labelled controls, 44 px touch targets on phone.
5. Verify with screenshots under .isolated/shots/browse/ (empty state with filters open, a filtered result, the phone drawer) in both themes and both games.`,
    ],
  },
  packs: {
    title: 'Pack opening stall, pool size and game labelling',
    brief: 'line 58 (third bullet of reproduction 5) and line 119 (packs and the One Piece simulator)',
    ports: '4280-4289',
    ownership: `src/features/packs/**, src/features/open/**, src/services/tieredPackService.ts, src/utils/{packCardIdentity,packEraBand}.ts, backend/src/services/enhancedPackService.ts, backend/src/routes/{enhancedPacks.ts,cardSearch/poolRoutes.ts}, backend/src/utils/{packPoolDedupe,packEraBand}.ts, backend/src/db/migrationModules/packs.ts (ids 360-379), the pack and booster entries of src/components/common/CommandPalette.tsx (only their game gating and labels), and tests.`,
    stages: [
      `1. Reproduce with tests and on the running app: a simulated Starter Pack sits at "Rolling the odds..." even after Skip animation. Inspect PackOpeningModal's await packPromise, tieredPackService's per-rip no-store request for up to 10,000 cards plus slabs, and the One Piece pool fan-out. Measure request count, payload size and time per rip against the shared API on 4101. /open is reachable from the command palette with Pokemon selected and can show a One Piece simulator while the header still says Pokemon.
2. Fix the stall properly: warm a compact versioned pool or sample an eligible result server-side so a rip never fetches the whole catalog; bound every fetch with a timeout; show loading, cancel and retry; reuse the same draw on retry (a retry must not reroll); never silently substitute an out-of-range pull; stop rendering (animation frames, WebGL, timers) when the modal is closed; keep a practical non-WebGL path; skip always works.
3. Game labelling: distinguish the play-money bracket packs and the One Piece set simulator in visible navigation and the command palette; a page never shows one game's simulator under the other game's header. Preserve normal and boosted odds, rarity reveal, accessibility, skip, history, case/box collation and bulk results.
4. Odds honesty: make the source of estimated rates visible; verify displayed odds against seeded simulations and the exact configuration, including empty tiers, bracket endpoints, dedupe and session exhaustion (statistical tests with fixed seeds and stated tolerances); show true chance of beating cost, net distribution and simulated EV only when derivable from the disclosed odds.
5. Simulated pulls are saved in a separate collection that is excluded from real ownership, market stats and P/L; prove it with a test that opens packs and asserts the real vault totals do not change.
6. Tests for: a slow starter rip that can be skipped and cancelled; a seeded One Piece box and a bulk simulation whose contents and odds reconcile; cancellation on unmount; retry reusing the draw. Record before/after per-rip request count, bytes and time in .isolated/evidence/packs/timings.md and screenshots under .isolated/shots/packs/.`,
    ],
  },
  deals: {
    title: 'Deals pipeline: honest states, shared bounded crawl, exact matching',
    brief: 'lines 113-114 (Deals)',
    ports: '4290-4299',
    ownership: `backend/src/services/{ebayBrowseClient,ebayListingParser,ebayDealMatcher,gradedDealQuote,ebayDealService,dealWatcher,dealWatchRules}.ts, backend/src/utils/dealScoring.ts, backend/src/routes/deals.ts, backend/src/scripts/runDealWatch.ts (never run it), backend/src/db/migrationModules/deals.ts (ids 260-279), src/features/deals/**, src/services/dealsApi.ts, src/pages/DealsPage.tsx, and tests. There are no eBay or SMTP credentials in this environment and outbound network is blocked: work entirely against a mocked provider boundary with synthetic listing fixtures you write by hand. Never start the real watcher. Important: the owner has uncommitted work in progress in their own checkout for dealWatchRules.ts, its test and ebayDealService.ts that is NOT in this branch. Keep edits to those three files small and additive and put new logic in new modules, to limit merge conflicts later.`,
    stages: [
      `1. Audit useDeals, deal scan progress, ebayBrowseClient, ebayListingParser, ebayDealMatcher, gradedDealQuote, ebayDealService and dealWatcher together. Write failing tests for what you find. The UI was seen alternating between connecting, reconnecting and zero listings.
2. States: distinguish upstream quota, stale crawl, expired listing, reconnecting, offline, zero matches, all rejected and no active filters in the API and on screen. Let users browse the last successful snapshot while revalidating, with its age shown. One bounded crawl is shared across readers; respect Retry-After; pause hidden tabs; opening the page can never start an unbounded scan.
3. Matching: deduplicate by listing, actual item and relist evidence. Match language, exact artwork, set, number, print, finish, grading company and label, condition, quantity, lot, proxy/custom, sealed and accessory exclusions. A low-confidence result belongs in a review queue. Build a precision benchmark from hand-labelled synthetic listings (include hard negatives: proxies, lots, wrong language, wrong parallel, sealed, accessories, same-number different-set) and report precision and recall per class.
4. Money: show delivered total including known shipping, currency, optional tax and uncertainty; genuinely comparable market evidence; conservative exit proceeds. Auction bids are not final purchases. A shared cost engine is being written in parallel at packages/shared/src/cost: use it if it exists when you get there, otherwise keep the fee maths in one small module of yours and name it in the report for later adoption.
5. Review: a one-tap reason for rejecting an incorrect match, stored (migration in your module) and used by the precision benchmark. Outbound actions stay user-initiated; never auto-buy or contact a seller.
6. Tests for raw, graded, fixed price, auction, saved and review queues; Retry-After and cooldown handling with a fake clock; the shared crawl under concurrent readers; hidden-tab pause. Screenshots of each state under .isolated/shots/deals/ at 1440 and 390 wide.`,
    ],
  },
  // -------------------------------------------------------------- research
  labels: {
    title: 'Forecast evaluation: one label policy, no look-ahead, time-travel tests',
    brief: 'lines 156-168 (research system: everything under "Fix the evaluation before optimizing it")',
    ports: '4300-4309',
    ownership: `backend/src/services/{backtestEngine,slabBacktestEngine,statisticalForecaster,forecastBlend,returnCalibration,predictionSources,horizonSupport,validationMetrics,predictionEngine,slabPredictionEngine,forwardTestTracker,slabForwardTest}.ts, backend/src/services/strategyBacktest/**, backend/src/scripts/{evaluatePredictionOverhaul,rebuildCalibration}.ts, backend/src/research/labels/** (new), backend/src/research/timeTravel/** (new), backend/src/db/migrationModules/research.ts ids 160-169 ONLY (another engineer uses 170-179 in the same file: add your entries with small Edit insertions and keep the array sorted), and tests. Not yours: backend/src/services/buyThesis/** and the investment services (another engineer).`,
    stages: [
      `1. Write failing tests first for the known evaluation bugs: raw backtestEngine.fetchFuturePrice selects the last mark anywhere from the start through the target, so a start-only history looks like a successful 0% outcome; statistical walkForwardApproach can pick an arbitrarily late next quote; slab backtests use a different date tolerance.
2. Build backend/src/research/labels: one common label policy with an explicit horizon-relative tolerance, minimum elapsed time, same-basis target, realized lag, and missing and immature statuses. Test T only, T+1 with a 90 day horizon, the exact target, just inside and just outside tolerance, and an old copied price. Forward outcomes must mature before scoring or fitting. Route the raw, statistical, slab and strategy backtests and the forward-test trackers through it.
3. Look-ahead audit: present-day card quality filters, current population, slab universe, latest calibrated models, current metadata, revised data, price-cleaning filters and feature construction. Inspect slabBacktestEngine's default getCalibrationModels and fetchSlabUniverse, returnCalibration's horizon keys, raw sampling via ORDER BY RANDOM(), target-source selection and any backtest that stores calibration samples. Partition by asset and horizon where indicated. Replace random sampling with a seeded deterministic sample. A research run must never change live predictions silently or train on its own test. Keep versioned calibration artifacts with a training cutoff and an eligible-label cutoff (migration in your id range).
4. Time-travel test harness in backend/src/research/timeTravel: freeze a cutoff and the outputs on a small synthetic database, then append a massive future spike, a late-arriving old sale, a future population jump and a future-only winner. The old features, eligible universe, predictions, ranks, calibration, weights and stated confidence must remain identical; only matured labels and later training runs may change. Where first-seen time is unavailable, distinguish retrospective from true as-known results in the output. The leakage test must fail on the current code before your fix and pass after.
5. Run the repaired raw and slab backtests on a private clone of the snapshot (or read-only where possible) for a bounded, seeded sample and record how the headline numbers changed versus the old label policy (old vs new, sample sizes, date coverage) in .isolated/evidence/research/label-policy.md. Preserve negative results.
Publish the label policy API (function names, statuses, parameters) so the experiment harness being built in parallel under backend/src/research/experiments can use it.`,
    ],
  },
  inventory: {
    title: 'Research inventory, historical clock for buy analysis, experiment harness and baselines',
    brief: 'lines 156-160, line 165 (buyThesis historical clock), lines 168-184 (challengers A-G; you build the harness and baselines, the next wave builds challengers)',
    ports: '4310-4319',
    ownership: `backend/src/services/buyThesis/** EXCEPT service.ts and signals.ts (other engineers), backend/src/services/{investmentOpportunitiesService,opportunityBulkScoring,liquidityScore,dataQualityService,investmentSignalEnrichment,marketAnalyzer}.ts, backend/src/research/inventory/** (new), backend/src/research/experiments/** (new), backend/src/db/migrationModules/research.ts ids 170-179 ONLY (another engineer uses 160-169 in the same file: small Edit insertions, keep the array sorted), docs/moonshot/research/** (new, small markdown and json only), and tests. Not yours: backend/src/research/labels and timeTravel and the prediction/backtest engines (another engineer is building the label policy there in parallel).`,
    stages: [
      `STAGE 1 of 2 (inventory and historical clock).
1. Data inventory on the snapshot (read-only, immutable; write queries that finish in reasonable time on 22 GB: use indexed columns, sample where a full scan is not needed, and say when you sampled). By game, language, source, grade, date, liquidity proxy, price tier and coverage, report first and last usable dates, independent price changes, non-stale observations, missingness, effective sample size, and how much is genuinely point-in-time (is there a first-seen / ingestion time, or only an observation date?). Cover price_history, canonical_price_history, onepiece_price_history, graded_prices, graded_price_history, population_history, card_predictions, prediction_results, slab_predictions and results, backtest runs, calibration tables, external_market_signals, buy_thesis_backtests. Write a reusable script under backend/src/research/inventory that takes a database path (refusing the live one) and emits JSON plus a short markdown report to docs/moonshot/research/data-inventory.md (aggregates only, no bulky dumps).
2. Production output inventory: for each prediction, score or ranking the product serves (predictionEngine, slabPredictionEngine, statisticalForecaster, forecastBlend, returnCalibration, buyThesis, investmentOpportunitiesService, opportunityBulkScoring, liquidityScore, dataQualityService, investmentSignalEnrichment, strategy panels) record inputs, default fallbacks, target, refresh cadence, caller and whether it is actually invoked today. Put it in docs/moonshot/research/output-inventory.md as one table.
3. buyThesis historical clock. In buyThesis/features.ts "90d" uses up to 90 rows and staleness references the current date. Write failing tests, then carry the historical clock through every function (release age, news, invalidation, confidence, provider freshness), compute true date windows, and only count observations with known availability at the cutoff. The analysis must be invariant to running the same cutoff next year (test it by moving the wall clock). Replace accidental internal method labels with human explanations. When a percentile band collapses to a point, say that evidence is concentrated or repeated and give dispersion and the number of independent observations where possible.`,
      `STAGE 2 of 2 (experiment harness and baselines). Stage 1's report is below. A label policy module should now exist at backend/src/research/labels (built by another engineer in parallel); read it and use it for every outcome label. If it is not there yet, define the smallest interface you need, use it behind an adapter, and name the adapter in your report.
1. Build backend/src/research/experiments: a point-in-time dataset builder with a dataset fingerprint and deterministic seed; chronological rolling origins with purged overlapping label windows and a final untouched time period; grouping of near-duplicate printings where a task needs unseen-card generalization; date-block uncertainty estimates for cross-sectional dependence and overlapping weeks; survivorship, censoring, missing outcomes and coverage by cohort reported with every result. A model is a pure function from as-of features to a forecast so challengers can be dropped in later; training happens offline and is never triggered by a request.
2. Baselines on real data from a private clone of the snapshot, bounded and seeded: flat/random walk, trailing median, the existing statistical forecast and feature blend where they can be reproduced as-of, cohort return, the current ranking, a simple discounted-ask/fair-entry rule where asks exist, matched random picks and doing nothing. Reproduce the existing strategy comments about poor after-fee results on the available window before assuming any edge. Preserve negative results.
3. Scorecard per horizon and cohort (7/30/90/180/365 days and the weekly 4/8/12 week strategy views, each gated on density and resolved samples): sample size and date coverage, MAE and median absolute error, signed bias, rank IC by date, precision and lift at K, net return versus comparators under an explicit cost assumption, Brier/reliability for probabilities, quantile loss and realized interval coverage and width where relevant, with uncertainty and the number of independent periods; errors on tiny illiquid cards separated from high-dollar failures. Emit JSON plus docs/moonshot/research/baseline-scorecard.md. If the data cannot support a horizon or cohort, say insufficient evidence. Never present fixture numbers as real-world performance; label every table with its data provenance and fingerprint.
4. A reproducible command (documented in your report) that rebuilds the dataset and scorecard from a database path, and unit tests for the splitter, purge, fingerprint and each metric on tiny hand-checkable cases.`,
    ],
  },
  visionpy: {
    title: 'Vision service: readiness, honest evaluation, measured geometry (Python)',
    brief: 'lines 192-219 (photo identification and grading). You own the Python side; a TypeScript/Node engineer is building the other side in parallel against the contract below.',
    ports: '4320-4329 (Flask)',
    ownership: `card-scanner-backend/** and grading-dataset/** and nothing else. Python environment: create an isolated venv at .isolated/venvs/scanner (python3 -m venv, then pip install -r card-scanner-backend/requirements.txt plus pytest) and one at .isolated/venvs/dataset for grading-dataset; installing from PyPI into these venvs is allowed. If a package will not install (for example pokemon-card-recognizer or ollama), continue without it, make the code degrade explicitly, and report it. Do not download datasets or model weights. Do not train on any personal image. Run pytest with the venv's python from inside each package directory.`,
    stages: [
      `CONTRACT with the Node/TypeScript engineer (you are the source of truth for field names: write the final shapes to card-scanner-backend/CONTRACT.md early, in your first 15 minutes, and keep it current):
- GET /health -> liveness only. GET /readiness -> { api: true, version, vision: { ready, reason }, referenceIndex: { pokemon: { ready, cards, version, builtAt } | null, onepiece: ... | null }, inference: { providers: [ { id, kind: classical | onnx | llm, ready, version, reason } ] }, limits: { maxBytes, maxPixels } }.
- Every identify and grade request accepts an X-Operation-Id header (UUID). A repeat of the same operation id returns the stored result instead of recomputing, so a retry never becomes a silent second upload.
- An axis the service cannot measure is returned as { score: null, status: "withheld", reason } and never as 0 or a perfect score; measured axes carry status "measured" plus an uncertainty where you can estimate one. The overall estimate states which axes it used.
- Errors are JSON with a stable code (for example image_too_large, image_undecodable, quality_rejected with a specific correction and an overlay region, not_ready with what is missing).
TASKS
1. Map app.py, build_reference.py, preprocessing, quality_gate, extraction, measurement, centering_v2, defect_grouping, grading_service, model_inference, grade_math and ml/. Record payload limits, CORS, localhost assumptions and startup dependencies. Startup must not depend on a full external download.
2. Implement the contract above with tests: readiness with separate statuses; operation-id idempotency; byte and decoded-pixel caps; EXIF and GPS stripping before anything is stored or logged; temporary photos deleted predictably.
3. Capture quality: framing, corner visibility, blur, resolution at card scale, reflection, perspective, darkness, shadow, sleeves, top loaders, slab obstruction. Return one specific correction with a region for an overlay (for example glare covers the lower right corner, tilt the light and retake the back), the rectified crop alongside the original, and a localization uncertainty. Never hallucinate defects from glare and never smooth an image in a way that conceals wear.
4. Geometry and defects: centering from robust outer and inner borders with perspective correction, layout-specific fallbacks and error bounds (borderless art, rotated photos, foil, dark edges, back layouts); separate front/back centering, corner whitening, edge wear, chips, bends, creases, dents, scratches, print artifacts and reflection; aggregate overlapping detections so one flaw is not penalized repeatedly; each claim carries exact crop, side and severity; state which surface defects two static photos cannot rule out.
5. Evaluation honesty. Treat the existing metrics as evidence to investigate: grading-dataset/reports/dataset_report.md, ml/train_axis.py (shuffles crops) vs ml/eval_report.py (takes the last 200 per axis), models/eval_report.json (within-one of 1.0), synthetic bootstrap, duplicate crops, label sources, an overall PSA label replicated on every corner (weak supervision), slab images with the grade visible (leakage). Build deterministic manifests grouped by physical specimen, cert where available, near-duplicate image family and source session before cropping or augmentation, with an untouched test split. Fix eval_report so it cannot report on training data, and make it print not measured where there are no genuine held-out labels. Check that training transforms match runtime crop position, tensor order and normalization; the scalar regression confidence hard-set to 0.75; score range and half-step indexing; calibration files; confidence-weighted fusion. Test the classical baseline, the ONNX specialists and fusion independently on whatever genuinely labelled held-out data exists; if there is not enough, say so, keep unsupported models marked experimental in the readiness payload, and write the exact next sample-collection step in card-scanner-backend/CURRENT_STATUS.md.
6. Reference index: a resumable, permitted local index builder with version and per-game coverage that the readiness endpoint reports; identification returns top candidates with specific evidence and an explicit unknown for cards outside the index, never a confident wrong match.
Report measured numbers only, with counts; use not measured otherwise.`,
    ],
  },
  visionts: {
    title: 'Scanner and grading: readiness, capture sessions, withheld axes end to end (Node and TypeScript)',
    brief: 'line 57 (second bullet of reproduction 5), line 118, lines 192-201 (service readiness and capture), line 213 (withheld axes survive Python -> Node -> TypeScript -> persisted history), line 219 (closed loop)',
    ports: '4330-4339',
    ownership: `backend/src/routes/{grading.ts,captureSessions.ts}, backend/src/services/captureSessionStore.ts, backend/src/db/gradingSchema.ts, backend/src/db/migrationModules/grading.ts (ids 280-299), src/services/{gradingService,cardScannerApi,captureSessionApi}.ts, src/features/scanner/**, src/features/capture/**, src/features/grading/** EXCEPT psaFees.ts and gradingDecision.ts (another engineer), src/types/grading.ts, src/utils/imageCompress.ts, and tests. Not yours: card-scanner-backend/** (the Python engineer) and src/config/env.ts (list what you need there).`,
    stages: [
      `CONTRACT with the Python engineer, who is building it in parallel and is the source of truth for field names (they write card-scanner-backend/CONTRACT.md early; re-read it before you finish and align to it):
- GET /health -> liveness only. GET /readiness -> { api, version, vision: { ready, reason }, referenceIndex: { pokemon: { ready, cards, version, builtAt } | null, onepiece: ... | null }, inference: { providers: [ { id, kind, ready, version, reason } ] }, limits: { maxBytes, maxPixels } }.
- X-Operation-Id header (UUID) on identify and grade requests; a repeat returns the stored result.
- A withheld axis is { score: null, status: "withheld", reason }, never 0 or perfect.
- JSON errors with stable codes (image_too_large, image_undecodable, quality_rejected with a correction and an overlay region, not_ready).
TASKS
1. Reproduce: /scanner reports recognition offline and suggests starting a local backend while /grading still offers front/back input. A visitor's localhost is not the owner's server, and a working input form proves nothing about inference. Map scanner/CardScanner, grading/GradingPage, gradingService.ts, cardScannerApi.ts, capture, the Node grading and capture routes and captureSessionStore; check direct localhost defaults, cross-origin behaviour, payload limits and the Node-to-Flask proxy.
2. One supported hosted path: the browser talks only to the Node API (same origin); Node proxies to the vision service at a server-side configured address. A hosted production build never contacts a local machine. A documented local path still works. Node exposes one readiness endpoint that reports separately: API alive, vision ready, reference index coverage by game, available inference providers, phone capture. /scanner and /grading show the same truth, with a practical fallback for the user (manual card lookup, local quality checks, resume later); developer instructions belong in a diagnostics disclosure, not the main message. Test unavailable Flask, missing reference data, missing ONNX, rejected image, expiry and a valid pair with a fake vision server.
3. Retries carry an operation id; no silent second photo upload after an ambiguous failure; keep the user's best front if the back fails.
4. Capture sessions: unguessable ids (at least 128 bits from crypto), short-lived, scoped; separate read and upload permissions; EXIF and GPS stripped before storage; byte and decoded-dimension caps; revocable URLs; temporary photos deleted predictably and on abandonment; second device, swapped sides, permission denial, resized uploads, duplicate images and interrupted networks handled. Tests with supertest and a fake clock. Manual reconnect and expired-session screens on the phone page.
5. Withheld axes survive Python -> Node -> TypeScript -> persisted history as unknown, never a fallback 0 or perfect score: fix types, parsing, storage (migration in your module, old rows remain readable) and presentation; saved manual overrides and disputes are stored alongside the original output and never overwrite it.
6. One clear front/back capture task shared by scanner and grading with no extra initial mode chooser; keep the active game, the exact candidate and the destination through the hand-off; the collector confirms the print before any price is attached; missing identity may allow condition notes but never an exact price. Never imply certification.
7. Screenshots of each readiness state on /scanner and /grading at 390 and 1440 wide, both themes, under .isolated/shots/vision/.`,
    ],
  },
}

const GROUPS = {
  core: ['vault', 'price', 'cost', 'e2e'],
  market: ['movers', 'sets', 'browse', 'packs', 'deals'],
  research: ['labels', 'inventory', 'visionpy', 'visionts'],
}

function header(key, a) {
  return `
YOUR AREA: ${a.title} (key: ${key})
BRIEF SECTIONS TO READ FIRST: ${a.brief}
YOUR PORTS: ${a.ports}
YOUR OWNERSHIP: ${a.ownership}
`
}

function continuation(key) {
  return `
CONTINUATION (read before anything else)
You are taking over this area from an engineer who was stopped mid-task at 04:10 PT today, when the machine ran out of memory and every agent was stopped. Nothing was wrong with their work. Their uncommitted work is in the working tree. Their reasoning was not saved; what survives is the code and a mechanical log of the commands they ran and the files they wrote: .isolated/handover/${key}.md.
Before changing anything: read that log; then establish the real state from the code (git status --short and git diff on the owned paths, every new untracked file in the ownership, and one run of the area's existing tests). Then continue from where they stopped: keep what is sound, finish what is half done, fix what is wrong. Do not restart the area and do not rewrite working code to your own taste. Every server and browser they had started is gone. Evidence they saved may exist under .isolated/evidence/, .isolated/shots/ and .isolated/run/.
`
}

function buildPrompt(key, a, stageIndex, previous) {
  const prev = previous && previous.length
    ? `\nREPORTS FROM EARLIER STAGES OF THIS AREA (verify against the code; do not trust blindly):\n${JSON.stringify(previous, null, 1)}\n`
    : ''
  return `${RULES}${header(key, a)}${stageIndex === 0 ? continuation(key) : ''}${note(key)}${prev}\nTASK\n${a.stages[stageIndex]}\n`
}

function reviewPrompt(key, a, reports) {
  return `${RULES}${header(key, a)}
ROLE: independent reviewer and closer. Other engineers just implemented this area; their reports are below. You did not write this code. Assume the reports are optimistic and incomplete.

REPORTS
${JSON.stringify(reports, null, 1)}

DO, IN ORDER
1. Read the brief sections for the area, then the actual change: git status --short, git diff -- on the owned paths, and every new untracked file in the ownership. Read the code, not just the report.
2. Run the area's tests yourself. Then attack the highest-risk promises in the brief with NEW adversarial tests the implementer did not write. Every acceptance example in the brief that has concrete numbers or a concrete scenario for this area must exist as a test and pass.
3. Hunt for: silent fallbacks (unknown turned into 0, an error turned into an empty success), non-determinism, races, cross-user or cross-game leakage, values hardcoded from the brief's observations, special-casing a card id, placeholder or dead UI, broken old readers or callers elsewhere in the repo (grep for usages of anything whose signature changed), disabled or skipped tests, lint suppressions, data written outside .isolated, anything touching the live checkout or port 3001.
4. For UI changes, take screenshots at 390 and 1440 wide in both themes with scripts/shot.mjs against the dev frontend, look at them, and fix what is broken, clipped, unreadable or misleading.
5. Fix every real defect you find (you share this area's ownership and all the rules). Keep fixes surgical. If a defect lives in a file outside the ownership, do not edit it: put it in needsFromOthers with file and line.
6. Make eslint, prettier --check and the type-check clean for the files this area touched, and re-run the tests.
7. Report: the verdict, each defect with whether you fixed it, what still does not meet the brief, and the final public contract of the area (types, functions, endpoints, file paths) that other areas should build on.
`
}

async function runArea(key) {
  const a = AREAS[key]
  const reports = []
  for (let i = 0; i < a.stages.length; i += 1) {
    const r = await agent(buildPrompt(key, a, i, reports), {
      label: `${key}:${i === 0 ? 'build' : 'extend'}`,
      phase: i === 0 ? 'Build' : 'Extend',
      schema: REPORT,
      effort: 'high',
    })
    if (!r) {
      log(`${key}: stage ${i + 1} returned nothing; continuing to review with what exists`)
      break
    }
    reports.push({ stage: i + 1, ...r })
  }
  const review = await agent(reviewPrompt(key, a, reports), {
    label: `${key}:review`,
    phase: 'Review',
    schema: REVIEW,
    effort: key === 'vault' || key === 'price' ? 'xhigh' : 'high',
  })
  log(`${key}: ${review ? review.verdict : 'review missing'}`)
  return { key, title: a.title, reports, review }
}

// ------------------------------------------------------------------ design
const DIRECTIONS = [
  {
    key: 'a',
    name: 'The annual plate',
    seed: `An editorial collector's annual. Each screen is a plate: one exact print set at meaningful size with generous safe margins and a caption written like a catalogue entry (name in the editorial serif, set, number, finish, edition), one important number set as typography with its one-line basis underneath like a footnote, and one thin observed-price step line that reads as marginalia rather than a dashboard widget. The Home question is a single beautifully set line with fast search and Scan; the featured plate sits opposite it. Card research reads top to bottom like an article: plate and identity pinned, then quote, then evidence.`,
  },
  {
    key: 'b',
    name: 'The dealer counter',
    seed: `A card laid on a counter between a buyer and a seller. The card sits on a ruled mat with a measured scale beside it: a horizontal range marker carries the observed low and high, the current basis, the seller's ask and my paid price on one common axis, and the first thing I can do is type the seller's price and condition and get an answer. Receipts are compact slips that open in place. Home leads with the question "What is this card worth?" as a working example on a real print, not copy. Dense, calm, precise; the tool feels like it is used standing up with one hand.`,
  },
  {
    key: 'c',
    name: 'The contact sheet',
    seed: `Relationships between prints are the visual identity. A contact sheet of real sibling prints (finishes, editions, languages, parallels, grades) runs as a strip with the selected print enlarged; choosing a sibling swaps the whole reading: price, receipt, history. Set marks and release eras band the page like the spine labels of an archive. Home shows a featured print inside its family strip with a compact history; card research keeps the strip as the variant switcher and aligns each sibling's price on one scale. Colour comes only from the card art and the set mark.`,
  },
]

const COMPOSE = {
  type: 'object',
  properties: {
    direction: { type: 'string' },
    summary: { type: 'string' },
    files: { type: 'array', items: { type: 'string' } },
    screenshots: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of PNGs you produced and looked at' },
    firstUsefulAnswer: { type: 'string', description: 'What a user sees and can act on before scrolling, on phone and desktop' },
    renderingCost: { type: 'string', description: 'Measured: added JS size, DOM node count, network requests, any heavy effects' },
    strengths: { type: 'array', items: { type: 'string' } },
    weaknesses: { type: 'array', items: { type: 'string' } },
  },
  required: ['direction', 'summary', 'files', 'screenshots', 'firstUsefulAnswer', 'renderingCost', 'strengths', 'weaknesses'],
}

function composePrompt(d) {
  return `${RULES}
YOUR AREA: design composition "${d.name}" (key: ${d.key})
BRIEF SECTIONS TO READ FIRST: lines 7-13 (the product), 61-82 (design the actual product), 86-87 (Home), 89-92 (Discover and card research). Also PRODUCT.md and docs/design/collectors-exchange.md.
YOUR PORTS: none needed; use the shared dev frontend http://127.0.0.1:5183 and shared API.
YOUR OWNERSHIP: src/dev/compositions/${d.key}/** only (create Home.tsx and Card.tsx with default exports; Card receives a cardId prop). Nothing else. You may import and call existing hooks, services and exchange kit components read-only. Two other designers are building competing directions in sibling folders right now; do not look at or copy them.
${continuation('compose-' + d.key)}${note('compose')}
TASK
Build one of three materially different compositions for Home and for card research so the owner can choose a direction for the whole product. Yours is:
${d.seed}

Requirements
- Real data only, from the shared API through the existing services and hooks: real card art at correct proportions with safe margins (never stretched, never cropping the number, no action over a name), real prices with their basis, a real observed price series. Card research must work for /dev/compose/${d.key}/card/swsh7-215 (Umbreon VMAX, Evolving Skies) and for a One Piece card you pick from the catalog; Home must work in both games (--game onepiece).
- Keep the archival paper and graphite idea: editorial serif (Newsreader) for card names, readable sans (IBM Plex Sans) for actions, compact tabular figures (IBM Plex Mono) for prices; semantic tokens; both themes. Put a collectible, chart or specific decision in the first screen. One strong composition per page. No generic SaaS billboard, same-size metric tiles, bento grids, rainbow badges, fake live dots, gradient blobs, random card rotations, tickers, sparkles, glowing borders, uppercase micro-labels or AI-powered filler.
- Home: lead with a beautifully set question, fast search and Scan; a featured exact print at meaningful size with its current basis, a compact observed history and one line explaining why it was selected; selecting a search result updates the feature or opens research. No two competing full search bars. Leave a designed place for a market spread beneath (one meaningful move plus compact risers and fallers) and handle late or empty market data gracefully.
- Card research: large art and identity stay visible while the research column scrolls on desktop; on a phone show art, print and price first, then an anchored action bar. Include a working form of: the one-line price receipt that opens to its sources; a variant switcher with thumbnails; the "is the seller's price good for this copy?" entry (quote, condition, shipping) with an honest answer from the data that exists; an interactive range marker (current, observed low/high, a paid price, a target) that collapses gracefully when there is one unique value; an observed-price chart using steps or points that never smooths through gaps.
- Handle broken art (an original geometric fallback with the actual number, set code and print name), long names, a missing price (unknown, never $0) and a flat series.
- It is a composition study: correctness of what is shown matters, completeness of every feature does not. Do not build new backend endpoints. Keep it lean: no new heavy effects, no WebGL.
Then screenshot and LOOK at your work, and iterate at least twice on what you see: Home and Card at 390x844 and 1440x900, light and dark, both games for Home, saved under .isolated/shots/compose/${d.key}/ (use --full for one long capture of each page as well as the first-screen captures). Measure rendering cost honestly (DOM node count and requests via a small Playwright script, size of your source). Return the absolute screenshot paths.
`
}

const LENSES = [
  {
    key: 'show',
    text: 'You are a collector at a card show with one hand free, a seller waiting, and a phone. You care about time to first useful answer, whether the exact print is unmistakable, and whether you can read the price and its basis at arm\'s length. Weigh the phone screenshots most.',
  },
  {
    key: 'critic',
    text: 'You are a demanding editorial design critic. The app must be instantly identifiable with the logo covered, feel like a beautifully produced collector\'s annual with excellent research tools, and never read as a generic billing dashboard with different words. Weigh originality, composition, typography and how the card art is treated.',
  },
  {
    key: 'engineer',
    text: 'You are the engineer who must carry the chosen direction through twenty routes in a few hours and keep it fast and accessible. Weigh rendering cost, how well the pieces generalize into reusable components (price receipt, card row, range marker, featured print, charts), dark mode, keyboard and screen-reader behaviour, and risk.',
  },
]

const JUDGE = {
  type: 'object',
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          direction: { type: 'string', enum: ['a', 'b', 'c'] },
          timeToFirstUsefulAnswer: { type: 'number' },
          identityClarity: { type: 'number' },
          readability: { type: 'number' },
          originality: { type: 'number' },
          renderingCost: { type: 'number', description: 'Higher is cheaper/better' },
          notes: { type: 'string' },
        },
        required: ['direction', 'timeToFirstUsefulAnswer', 'identityClarity', 'readability', 'originality', 'renderingCost', 'notes'],
      },
    },
    pick: { type: 'string', enum: ['a', 'b', 'c'] },
    why: { type: 'string' },
    graft: { type: 'array', items: { type: 'string' }, description: 'Specific ideas from the other directions worth grafting onto the pick' },
    fixBeforeShipping: { type: 'array', items: { type: 'string' }, description: 'Concrete problems visible in the pick' },
  },
  required: ['scores', 'pick', 'why', 'graft', 'fixBeforeShipping'],
}

function judgePrompt(lens, comps) {
  return `You are judging three competing design compositions for TCGTracker (a Pokemon and One Piece collector app) so the owner can pick one direction for the whole product. Work in ${ROOT}. Read-only: do not edit any file.

Read first: .isolated/brief/brief.txt lines 7-13 and 61-82, and docs/design/collectors-exchange.md.

YOUR LENS: ${lens.text}

THE THREE COMPOSITIONS (each designer's own report; treat their claims sceptically and judge what you see):
${JSON.stringify(comps, null, 1)}

Do this: open every screenshot listed (Read tool) for all three directions, phone and desktop, light and dark. If a screenshot is missing or stale, take your own with: node scripts/shot.mjs http://127.0.0.1:5183/dev/compose/<a|b|c>/home OUT.png --w 390 --h 844 (and /card/swsh7-215, --theme dark, --game onepiece, --w 1440 --h 900), saving under .isolated/shots/compose/judge-${lens.key}/. Skim each direction's source under src/dev/compositions/<key>/ for size and complexity.

Score each direction 1-10 on: time to first useful answer, identity clarity, readability, originality, rendering cost (10 = cheapest). Be decisive and specific; cite what you saw. Pick one. Name the specific ideas from the other two worth grafting onto the pick, and the concrete problems in the pick that must be fixed before it ships.`
}

function kitPrompt(winner, tally, verdicts, comps) {
  return `${RULES}
YOUR AREA: production design kit for the chosen direction
BRIEF SECTIONS TO READ FIRST: lines 61-82 (design the actual product, especially the list of pieces at 73-82), 86-92, and docs/design/collectors-exchange.md and PRODUCT.md.
YOUR PORTS: 4370-4379 if you need them; the shared dev frontend http://127.0.0.1:5183 is enough.
YOUR OWNERSHIP: src/components/exchange/** (new files, and careful backwards-compatible edits to existing kit files), src/index.css, tailwind.config.js, src/dev/specimen/** (new), src/dev/compositions/** (you delete the two losing directions and keep the winner as reference for the next wave), docs/design/collectors-exchange.md, and tests. Registry: src/App.tsx (one dev-only lazy route for /dev/specimen, following the existing InsightsClarityDemo pattern). Not yours: every production page (Home, card research, vault and so on); the next wave carries the direction through the routes using what you build.

THE DECISION
Three compositions were built and judged from screenshots on time to first useful answer, identity clarity, readability, originality and rendering cost. Winner: direction "${winner}". Tally: ${JSON.stringify(tally)}.
Judges' verdicts (including ideas to graft from the other directions and problems to fix in the winner):
${JSON.stringify(verdicts, null, 1)}
Designers' reports:
${JSON.stringify(comps, null, 1)}

TASK
Turn the winning direction, with the grafts the judges asked for and their problems fixed, into the small set of production components the whole product will be rebuilt from. Each component must earn its place in real screens; do not build a component library for its own sake.
1. FeaturedPrint: full art, an edition caption, one important number, a real time series and one action; hover, focus or swipe through a limited group of prints; selection stable on refresh; art inspectable without obstruction.
2. PriceReceipt: one line at rest (for example Holofoil, NM, Dec 17); opens in place to source, kind, matching print, observation time, excluded data, coverage, and why the selected quote won, with native and normalized amounts; a comparison view that reconciles two different dollar amounts. A shared quote and receipt contract is being written in parallel in packages/shared/src/pricing: read what exists there now and type your props against it; if it is not there yet, define a local props interface with exactly those fields and say so in the report.
3. CardRow: expands in place; art, number, finish, game, set, price, change, owned count, missing pocket and a single primary action stay aligned; dense keyboard-friendly list, visual gallery and phone layouts without hiding essential data.
4. RangeMarker: current, observed low/high, the user's paid price, target and relevant comps on a common scale; collapses gracefully with one unique value; a flat series says what was actually observed; keyboard and touch inspectable with an accessible table alternative.
5. EvidenceSnippet: short contextual statements with placeholders filled only from supported data, each linking to the exact contributing rows; renders nothing when unsupported.
6. Observed-price chart primitives that answer questions: step lines or points for observed prices, separated asks and sales, vertical markers for gaps or source changes, a shared time cursor, keyboard and touch inspection, an exact accessible table, date range and unit, a no-data explanation, colour-independent cues; never smooth through missing observations; preserve extrema and gaps under decimation. Reuse src/components/exchange/StepPriceChart.tsx and the lighter existing chart code rather than adding a library.
7. Artwork: the original geometric fallback with the actual number, set code and print name; colour sampled from actual card art or set marks with a deterministic contrast-safe fallback, done cheaply (no layout shift, no blocking).
8. Motion utilities connected to action: a selected print travelling from a result into its detail position, a saved card settling into a pocket, 120-220 ms transitions, rare 250-450 ms reveals; transform and opacity only, cancelled on unmount, honouring reduced motion, paused offscreen, no pointer tracking on touch. Nothing may block interaction or delay data.
9. A full dark-mode token pass (selected rail items, command search, labels, disabled states, chart axes, dialogs, popovers, skeletons, scrollbars, focus rings) verified for contrast.
10. A dev-only specimen page at /dev/specimen showing typography, spacing, action hierarchy, artwork failures, data states and chart interactions with real data from the shared API, at phone and desktop sizes.
Unit-test the logic (scales, decimation, receipt formatting, snippet gating). Screenshot the specimen page at 390 and 1440 wide in both themes under .isolated/shots/kit/, look at the screenshots, and iterate. Update docs/design/collectors-exchange.md so it describes the chosen direction, the new components and when to use each; delete the two losing composition folders. In the contracts field of your report, give each component's import path, props and a one-line usage example, because route owners in the next wave will work from that alone.
`
}

// -------------------------------------------------------------------- main
const keys = (args && args.keys) || []
const design = (args && args.design) || null

function cut(text, n) {
  const s = typeof text === 'string' ? text : JSON.stringify(text || '')
  return s.length > n ? s.slice(0, n) + ' […]' : s
}

function compactArea(r) {
  if (!r) return null
  const last = r.reports[r.reports.length - 1] || {}
  const rev = r.review || {}
  const uniq = (xs) => Array.from(new Set(xs.filter(Boolean)))
  return {
    key: r.key,
    title: r.title,
    stagesReported: r.reports.length,
    verdict: rev.verdict || 'no-review',
    summary: cut(rev.summary || last.summary || '', 1800),
    openDefects: (rev.defects || []).filter((d) => !d.fixed).map((d) => `${d.severity}: ${cut(d.description, 400)}`),
    fixedDefects: (rev.defects || []).filter((d) => d.fixed).length,
    remainingGaps: (rev.remainingGaps || []).map((g) => cut(g, 400)),
    notVerified: (last.notVerified || []).map((g) => cut(g, 300)),
    risks: (last.risks || []).map((g) => cut(g, 300)),
    contracts: cut(rev.contracts || last.contracts || '', 6000),
    needsFromOthers: uniq([...(last.needsFromOthers || []), ...(rev.needsFromOthers || [])]).map((g) => cut(g, 500)),
    testCommands: uniq([...(rev.testCommands || []), ...(last.testCommands || [])]).slice(0, 12),
    testResults: cut(rev.testResults || last.testResults || '', 600),
    filesChanged: uniq([...r.reports.flatMap((x) => x.filesChanged || []), ...(rev.filesChanged || [])]),
  }
}

async function runCompose() {
  const comps = (
    await parallel(
      DIRECTIONS.map((d) => () =>
        agent(composePrompt(d), { label: `compose:${d.key}`, phase: 'Compose', schema: COMPOSE, effort: 'high' }).then((r) =>
          r ? { key: d.key, name: d.name, ...r } : null
        )
      )
    )
  ).filter(Boolean)
  if (comps.length === 0) return { design: 'compose', error: 'no compositions were produced' }
  const verdicts = (
    await parallel(
      LENSES.map((l) => () =>
        agent(judgePrompt(l, comps), { label: `judge:${l.key}`, phase: 'Judge', schema: JUDGE, effort: 'high' }).then((r) =>
          r ? { lens: l.key, ...r } : null
        )
      )
    )
  ).filter(Boolean)
  const tally = {}
  for (const c of comps) tally[c.key] = { total: 0, picks: 0 }
  for (const v of verdicts) {
    for (const s of v.scores || []) {
      if (!tally[s.direction]) continue
      tally[s.direction].total +=
        s.timeToFirstUsefulAnswer + s.identityClarity + s.readability + s.originality + s.renderingCost
    }
    if (tally[v.pick]) tally[v.pick].picks += 1
  }
  const ranked = Object.keys(tally).sort((x, y) => tally[y].picks - tally[x].picks || tally[y].total - tally[x].total)
  log(`design: judges rank ${ranked.join(' > ')} ${JSON.stringify(tally)}`)
  return { design: 'compose', ranked, tally, comps, verdicts }
}

async function runKit(winner, tally, verdicts, comps, ownerNotes) {
  const kit = await agent(
    kitPrompt(winner, tally, verdicts, comps) +
      (ownerNotes ? `\nTHE INTEGRATION OWNER'S OWN NOTES AFTER LOOKING AT THE SCREENSHOTS (these override the judges where they differ)\n${ownerNotes}\n` : ''),
    { label: 'kit:build', phase: 'Build kit', schema: REPORT, effort: 'high' }
  )
  const kitArea = {
    title: 'Production design kit for the chosen direction',
    brief: 'lines 61-82 and docs/design/collectors-exchange.md',
    ports: '4370-4379',
    ownership:
      'src/components/exchange/**, src/index.css, tailwind.config.js, src/dev/specimen/**, src/dev/compositions/**, docs/design/collectors-exchange.md, and tests. Registry: src/App.tsx (the one dev-only specimen route).',
  }
  const review = await agent(reviewPrompt('kit', kitArea, kit ? [{ stage: 1, ...kit }] : []), {
    label: 'kit:review',
    phase: 'Review',
    schema: REVIEW,
    effort: 'high',
  })
  return compactArea({ key: 'kit', title: kitArea.title, reports: kit ? [{ stage: 1, ...kit }] : [], review })
}

const tasks = keys.filter((k) => AREAS[k]).map((k) => () => runArea(k).then(compactArea))
if (design === 'compose') tasks.push(() => runCompose())
if (design === 'kit')
  tasks.push(() => runKit(args.winner, args.tally || {}, args.verdicts || [], args.comps || [], args.ownerNotes || ''))
if (tasks.length === 0) return { error: 'nothing to run: pass args.keys and/or args.design' }
const results = await parallel(tasks)
return { keys, design, results }
