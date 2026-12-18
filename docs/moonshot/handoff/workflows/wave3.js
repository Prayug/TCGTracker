export const meta = {
  name: 'moonshot-wave3',
  description: 'Wave 3 of the TCGTracker moonshot build: the remaining moonshots, a security pass, deals and packs in the chosen direction, and the end-to-end stories',
  whenToUse: 'Run once per group via args.group; args.foundation carries the contracts from waves 1 and 2',
  phases: [
    { title: 'Build', detail: 'one owner per area, disjoint files' },
    { title: 'Extend', detail: 'second stage for areas that have one' },
    { title: 'Review', detail: 'independent reviewer attacks the claims, looks at the screens, fixes defects' },
  ],
}

const ROOT = '.'
const FOUNDATION = (args && args.foundation) || ''
const NOTES = (args && args.notes) || {}

const RULES = `
WORKTREE: ${ROOT} (git branch moonshot/collectors-annual). Every path below is relative to it. cd there first and stay there.

You are one engineer on a team working IN PARALLEL in this same working tree on a long autonomous build of TCGTracker, a Pokemon (English and Japanese) and One Piece collector app: React/Vite/TypeScript frontend in src/, Express/SQLite/TypeScript backend in backend/, shared TypeScript in packages/shared, a Python vision service in card-scanner-backend/. An integration owner coordinates, runs the full suites, and commits.

The owner's full brief is at .isolated/brief/brief.txt (318 lines). Lines 1-24 describe the product and how the job is run; the sections for your area are listed in your task. Read them first: they are the spec. Treat observations in it as reproduction leads, never as constants to hardcode.

HARD RULES (breaking one damages a live production system or another engineer's work)
1. Stay inside the worktree. The parent checkout <main checkout> (everything outside .claude/worktrees/moonshot) is the owner's LIVE checkout: a production backend runs there on port 3001 under nodemon with the live 22 GB SQLite database and two Cloudflare tunnels. Never read, write, run or cd there. Never use port 3001. Never kill a process you did not start (kill by the PID you recorded; never pkill or killall by name).
2. Git is read-only for you: no add, commit, stash, reset, checkout, restore, clean, rebase, merge, push or worktree commands. git diff, status, log and show are fine.
3. No external side effects: no network writes, no paid or keyed provider calls, no emails, no deploys, no publishing. Read-only fetches of public documentation are fine when essential. Never run scripts/api-tunnel.sh, anything in backend/scripts/, the real deal watcher, a live migration or any upload.
4. Edit only files in YOUR OWNERSHIP. Other engineers are editing other files at this moment. If you need a change in a file you do not own: for a registry file named in your task you may make one minimal additive edit with the Edit tool (never rewrite or reformat the file); otherwise do not touch it and list the request in needsFromOthers. Other features import your public functions: keep existing exports working, or adapt the callers minimally and list them.
5. No dependency changes: do not edit package.json, lockfiles or requirements files and do not npm or pip install into the project.
6. Data. A sanitized read-only snapshot of production market data is at .isolated/snapshot/tcg-prices.db (22 GB, personal tables emptied). Query it read-only only: sqlite3 "file:.isolated/snapshot/tcg-prices.db?mode=ro&immutable=1". For a private writable copy: mkdir -p .isolated/run/NAME && cp -c .isolated/snapshot/tcg-prices.db .isolated/run/NAME/tcg.db && chmod u+w .isolated/run/NAME/tcg.db (instant copy-on-write clone). Fixtures committed to the repo must be small and synthetic or hand-written frozen values with invented people. Never print or copy personal data. Scratch output, logs, screenshots and evidence go under .isolated/ (git-ignored), never into tracked folders.
7. Running things. Already running and shared, read-mostly: isolated API http://127.0.0.1:4101 (snapshot data, jobs off, outbound network blocked; do not write through it) and a dev frontend http://127.0.0.1:5183 (hot-reloads this tree, proxies /api to 4101). When you need to exercise writes or signed-in flows, start your own API: scripts/isolated-api.sh NAME PORT [snapshot|empty] in the background on a port from YOUR PORTS, and your own frontend against it: VITE_API_URL=http://127.0.0.1:PORT npx vite --port PORT2 --strictPort --host 127.0.0.1. Email goes to .isolated/run/NAME/storage/mail. Stop what you started when you finish. Backend unit and integration tests use in-memory SQLite. Screenshots: node scripts/shot.mjs URL OUT.png [--w 390 --h 844] [--theme dark] [--game onepiece] [--full] [--console] [--click SELECTOR] [--ls key=value], then view the PNG with the Read tool. For multi-step browser checks write a small Playwright script (import from @playwright/test) and run it with node. For many routes at once use node scripts/gallery.mjs --base URL --out DIR [--only names] [--sizes phone,desktop] [--themes light,dark] (one browser, a contact sheet and an index.json with console errors, failed requests and horizontal overflow per capture). The shared dev frontend serves a tree other engineers are editing: shot.mjs retries by itself when a page throws or renders blank, and if an error still names a file you do not own, wait a minute and try again instead of touching that file. Automated accessibility checks: @axe-core/playwright is installed (new AxeBuilder({ page }).analyze()); fake-indexeddb is installed for unit tests of IndexedDB code.
8. Be a good neighbour on a shared 10-core, 16 GB machine that also hosts the live site: prefix builds and test runs with nice -n 10, run only your area's tests while iterating (npx vitest run PATHS; cd backend && npx jest PATHS), never the whole suite in a loop. Type errors in files you do not own can appear while others are mid-edit; ignore those and fix only what you caused.
9. Quality bar. Reproduce a bug with a failing test before fixing it, and keep the test. Unknown is never 0. Money math in integer cents through the shared cost engine. Deterministic logic: inject clocks and seeds. No Coming soon, fake metrics, placeholder UI, dead alternate UI or TODO stubs in shipped code. No disabled or skipped tests and no blanket lint suppressions. Match the surrounding code; comment only where the why is not obvious.
10. New database tables or columns go in YOUR migration module only (backend/src/db/migrationModules/AREA.ts, ids in its reserved range, idempotent, never dropping user data). backend/src/db/migrations.ts is frozen.
11. Before you finish: your area's tests pass; eslint and prettier --check pass on the files you touched (frontend from the root, backend from backend/); type-check is clean for your files (frontend: nice -n 10 npx tsc -p tsconfig.app.json --noEmit --composite false --incremental false --declaration false; backend: cd backend && nice -n 10 npx tsc --noEmit -p tsconfig.json). Do NOT run tsc -b or npm run build: they write shared build caches.
Do not write planning or design documents. Report honestly what you verified and how, what you could not verify, and what remains. Keep the report compact. Your final message is read by a program: return only the requested structured report.
`

const DESIGN = `
DESIGN DIRECTION (applies to every screen you touch)
A direction was chosen in a three-way bake-off and turned into production components. Before designing anything, read docs/design/collectors-exchange.md (updated for the chosen direction) and open /dev/specimen on the dev frontend (screenshot it and look). Build from the kit in src/components/exchange before writing one-off markup. If the kit lacks something you need, add a small component in your own feature folder and name it in needsFromOthers; do not fork or restyle kit components.
- The product should feel like a beautifully produced collector's annual that happens to have excellent research tools, identifiable with the logo covered. The cards, the relationships between prints, the history of a collection and the decisions people make are the visual identity. Keep the precision of a good trading tool without making collectors decipher a terminal.
- Put a collectible, a chart or a specific decision in the first screen. One strong composition per page. The problem to solve is pages whose first sight is a heading, a sentence, a thin rule, empty space and nested tabs.
- Never: a generic SaaS billboard, endless same-size metric tiles, bento grids, rainbow badges, fake live dots, gradient blobs, random card rotations, tickers, sparkles, glowing borders, uppercase micro-labels, AI-powered filler, Coming soon.
- Card art at correct proportions with safe margins; never stretch it, crop the number, invent a card face or put an action over a name. Semantic tokens only, no hex in class strings, no rounded-2xl. Editorial serif for card names, sans for actions, tabular mono for prices.
- Every headline price comes from the shared quote contract and carries a receipt (one line at rest, opens to why this number). Unknown is shown as unknown, asks are not sales, estimates say they are estimates, and a figure never appears without its basis. Replace generic tool descriptions with a useful outcome or an obvious next action.
- Motion only when connected to an action: 120-220 ms, transform and opacity, reduced motion honoured, cancelled on unmount, nothing blocks interaction or delays data.
- Charts answer a question: steps or points for observed prices, gaps and source changes marked, an exact accessible table, keyboard and touch inspection, unit and date range, a no-data explanation, colour-independent cues. Never invent candles from daily marks, smooth through missing observations or call quote count trading volume.
- Works at 390 px wide (44 px touch targets, safe areas, no nested horizontal scrolling, an anchored primary action where it helps), 768, 1280-1440 and wide; both themes; both games; keyboard only with visible focus, focus traps and escape/return focus in overlays; screen-reader names and live status announcements; reduced motion; 200% zoom; long names; huge and tiny values; no data; one observation; thousands of rows (virtualize long ledgers).
- While data loads, render working navigation, useful text and independent sections. A slow or failed panel gets a dated stale state or a recovery action and never blanks the page. Distinguish real zero, no qualifying rows, partial coverage, unsupported game, slow and unavailable.
Process: screenshot each of your routes at 390x844 and 1440x900, light and dark, both games where relevant, into .isolated/shots/AREA/, LOOK at them with the Read tool, and iterate at least twice. If it could be a generic billing dashboard with different words, keep designing. Remove UI that does not earn its place.
`

const REPORT = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'What now works, 4-10 sentences' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    testCommands: { type: 'array', items: { type: 'string' } },
    testResults: { type: 'string' },
    verified: { type: 'array', items: { type: 'string' } },
    notVerified: { type: 'array', items: { type: 'string' } },
    contracts: { type: 'string', description: 'Public functions, components, endpoints other areas should use, with file paths' },
    needsFromOthers: { type: 'array', items: { type: 'string' } },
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
    testCommands: { type: 'array', items: { type: 'string' } },
    testResults: { type: 'string' },
    filesChanged: { type: 'array', items: { type: 'string' } },
    remainingGaps: { type: 'array', items: { type: 'string' } },
    contracts: { type: 'string' },
    needsFromOthers: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'summary', 'defects', 'testCommands', 'testResults', 'filesChanged', 'remainingGaps', 'contracts', 'needsFromOthers'],
}

const AREAS = {
  finish: {
    ui: true,
    title: 'Finish a page with what I already own',
    brief: 'lines 253-255 (moonshot 3) and lines 100-102 for the binder rules it must respect',
    ports: '4700-4709',
    ownership: `packages/shared/src/finishPage/** (new), backend/src/services/finishPage/** (new), backend/src/routes/finishPage.ts (new), src/features/binders/finish/** (new), src/services/finishPageApi.ts (new), and tests. Registries: packages/shared/src/index.ts (one export line), backend/src/routes.ts (one app.use line), and ONE mount point inside the binder page (a small additive edit in src/features/binders to render your panel beside the spread). Read-only for you: the vault, wishlist, binder, quote and cost contracts.`,
    stages: [
      `Combine duplicate lots, a trade pile, missing numbered and master slots, binder themes, fee-aware proceeds (shared cost engine) and current target prices into a small constrained optimizer.
1. packages/shared/src/finishPage: pure and deterministic. Given a budget (for example $100) produce competing plans: finish the most pages, maximize wanted priority, minimize total out-of-pocket cost. Money in integer cents. Never double-spend a duplicate, never assume an unsold card is cash (sale proceeds are assumptions, shown as such, with the plan re-evaluated if one planned sale fails), substitutes by variant only where explicitly allowed, shipping bundles only where real. Unknown prices are unknown: a slot with no price cannot be planned as free.
2. Each plan shows which card blocks the last page, the assumed sale proceeds, what changes if one planned sale fails, and the exact pockets gained per step.
3. Benchmark against cheapest-first and verify tiny cases exhaustively (brute force) in tests; report where the optimizer beats the greedy baseline and where it ties.
4. UI: an interactive budget curve directly beside the actual binder spread; tapping a step highlights the exact pockets gained. Offer to turn a plan into wishlist targets or a proposed trade, always with a preview before changing anything. Phone layout, empty and error states (no binder, nothing missing, nothing owned).
5. An end-to-end run in a real browser on your own API instance: a binder with missing pockets, duplicates in the vault, a $100 budget, three plans, apply one as wishlist targets.`,
    ],
  },
  family: {
    ui: true,
    title: 'A print family tree and an art-first way to explore',
    brief: 'lines 257-259 (moonshot 4)',
    ports: '4710-4719',
    ownership: `backend/src/services/relations/** (new), backend/src/routes/relations.ts (new), backend/src/db/migrationModules/relations.ts (ids 380-399), src/features/family/** (new), src/services/relationsApi.ts (new), and tests. Registries: backend/src/routes.ts (one app.use line), src/features/card-research/extensions.ts (one registry entry), src/App.tsx (a lazy /family/:id route only if a full page is needed).`,
    stages: [
      `1. Profile the snapshot first: what relationship evidence actually exists (same card number across languages, shared illustrator, same name across sets, variant and finish keys, promo and reprint markers, One Piece parallels by base code, graded ladders). Build relationships only from real fields. Each edge has a type, a documented reason and a confidence. Separate identical illustration from merely similar character or price. With sparse metadata, offer text and verified links instead of fake relationships; never infer same artwork from a similar name alone.
2. A rebuildable relations index (idempotent migration plus a build command that takes a database path; never run it against anything but your clone) and an endpoint that returns the family of a print grouped by edge type with reasons.
3. Align histories on calendar time or on days since release, compare relative premiums only with sufficient overlap (say how much), and show what a cheaper version gives up or preserves (language, finish, edition, grade).
4. Let me jump from a grail I cannot justify to a page of affordable prints with the same illustrator or composition, and a Build a page from these action that hands exact prints to the binder planner.
5. UI as a card research section: a guided strip of real cards on small screens, never a hairball of nodes; desktop may show a structured tree or lanes. Keyboard and screen-reader navigable. Honest empty state when a print has no documented relatives.
6. Tests for edge derivation on fixtures (including hard negatives: same name, different art), alignment and overlap rules, and the endpoint.`,
    ],
  },
  pass: {
    ui: true,
    title: 'Find me the reason to pass',
    brief: 'lines 261-263 (moonshot 5), lines 152-154 for the cost engine it must use',
    ports: '4720-4729',
    ownership: `packages/shared/src/pass/** (new), backend/src/services/shortlist/** (new), backend/src/routes/shortlist.ts (new), backend/src/db/migrationModules/signals.ts ids 500-509 ONLY (another engineer uses 510-519: small Edit insertions, keep the array sorted), src/features/pass/** (new), src/services/shortlistApi.ts (new), and tests. Registries: packages/shared/src/index.ts, backend/src/routes.ts, src/features/card-research/extensions.ts (one entry each).`,
    stages: [
      `1. packages/shared/src/pass: a pure evaluator on the shared cost engine that challenges an apparent bargain. Compute how much of the headline discount disappears under each change: shipping, fees, condition mismatch, a stale highest comp, a 9 instead of a 10, a delayed sale, removal of the most influential observation. Find the smallest single assumption change that reverses the decision (exact, by search over each assumption, in integer cents). Golden tests with hand-checked arithmetic.
2. A research drawer (card research extension) where the collector drags the seller ask or the grade scenario and watches the break-even move, connected to a visual spread of comparable cards and time-stamped sold evidence. Asks are not sales. If the evidence cannot support a verdict, say what is missing.
3. The same evaluator drives a private shortlist of only genuinely new qualifying changes, deduplicated against previous findings, with reasons recorded for rescinded calls. It runs from an explicit command or a scheduled job that is off in isolated mode; test it with a fake clock. Delivery is an in-app inbox only (use the alerts inbox if it exists; otherwise your own small inbox list). Never auto-buy, never contact a seller, no outbound action.
4. Phone layout, keyboard operable sliders with exact value entry, reduced motion, empty and error states.
5. Tests: evaluator golden cases; reversal search; shortlist dedupe and rescind across three simulated nights; per-user isolation.`,
    ],
  },
  yearbook: {
    ui: true,
    title: "A collector's yearbook and private trade match",
    brief: 'lines 265-267 (moonshot 6)',
    ports: '4730-4739',
    ownership: `packages/shared/src/tradeMatch/** (new), backend/src/services/{yearbook,tradeMatch}/** (new), backend/src/routes/{yearbook,tradeMatch}.ts (new), backend/src/db/migrationModules/yearbook.ts (ids 480-499), src/features/yearbook/** (new), src/features/trade-match/** (new), src/services/{yearbookApi,tradeMatchApi}.ts (new), and tests. Registries: packages/shared/src/index.ts, backend/src/routes.ts, src/App.tsx (lazy /yearbook and /match/:token routes). The integration owner adds navigation.`,
    stages: [
      `1. Yearbook: an opt-in visual spread generated from real collecting history only: first acquisition, the page finally finished, favourite illustrator by count, most-traded duplicate, most impactful price move, and what I learned from a missed call (from the decision journal when it has entries). Every fact has a drill-down to the exact rows. A fact without data is omitted, never invented. Export a printable or shareable local version (print stylesheet, no upload) with dollars, dates, notes, locations and identifiers hidden by default (use the privacy helpers).
2. Private trade match: friends exchange intentionally selected trade piles and wanted lists through limited, revocable, expiring snapshots addressed by unguessable tokens. Find mutual matches, honest value bands (from the shared quote contract, unknown stays unknown) and a minimal cash adjustment (integer cents). No exposure of private vaults, cost or budgets (test the payload), no public profiles, no unsolicited sharing: nothing is shared until the owner creates a snapshot, and revoking it makes the link dead at once.
3. Editorial design in the chosen direction: this is the screen that should most feel like a collector's annual. Phone and desktop, both themes, print preview checked.
4. Tests: fact derivation on fixtures including a collector with almost no history; hidden-by-default export; token expiry and revocation; matching and cash adjustment arithmetic; per-user isolation.`,
    ],
  },
  overlooked: {
    ui: true,
    title: 'Use whatever good data we have overlooked',
    brief: 'lines 269-271 (moonshot 7) and line 237 (identify one more opportunity)',
    ports: '4740-4749',
    ownership: `backend/src/services/signals/** (new), backend/src/routes/signals.ts (new), backend/src/db/migrationModules/signals.ts ids 510-519 ONLY (another engineer uses 500-509: small Edit insertions, keep the array sorted), src/features/signals/** (new), src/services/signalsApi.ts (new), docs/moonshot/research/overlooked-data.md (new, short), and tests. Registries: backend/src/routes.ts, and ONE mount point in an existing screen where the feature belongs (a small additive edit).`,
    stages: [
      `1. Profile coverage in the snapshot before choosing: population_history (305k rows), graded_price_history, canonical_price_history, price_snapshots, external_market_signals, data_quality_checks, sync_runs, prediction_results, onepiece_price_history, set release dates. Count what is dense enough to support a real question and write the numbers down (docs/moonshot/research/overlooked-data.md, half a page).
2. Candidates to weigh: an event-study view around a reprint announcement comparing the affected print with matched controls before and after; a submission optimizer allocating shared postage and fee tiers across copies under a budget and a downside constraint (shared cost engine); an interactive What changed overnight? decomposition with source corrections separated from market moves. Pick the strongest untapped question the data actually supports, explain briefly why, and build it completely. If it duplicates a shipped screen, improve that screen instead.
3. Integrate it into an existing workflow (no new rail icon): persistence where appropriate, mobile layout, empty and error states, business logic tests, and an end-to-end run in a real browser.
4. Honest statistics: sample sizes, uncertainty, and a withheld answer when support is thin.`,
    ],
  },
  security: {
    title: 'Defensive engineering pass',
    brief: 'line 233 (defensive engineering) and line 59 (things that could not be confirmed as a guest)',
    ports: '4750-4759',
    ownership: `backend/src/security/** (new: shared helpers and the test suite), backend/src/middleware/**, backend/src/db/migrationModules/security.ts (ids 460-479), src/utils/csv.ts (new: one formula-safe CSV writer) and tests. You may make SURGICAL fixes in any backend route or service file for a defect you have reproduced with a failing test (object-level authorization, schema or size limits, output escaping, token handling, log redaction); keep each fix minimal, do not refactor, and list every such file in your report. Frontend files outside your ownership: list the defect with file and line in needsFromOthers.`,
    stages: [
      `Test with isolated users and local fixtures only (supertest with the in-memory database, plus your own API instance for end-to-end checks).
1. Object-level authorization for every personal resource: enumerate every route that reads or writes user data (lots, collections, binders, wishlists, alerts, trades, journal, show sessions, capture sessions, grading results, saved deals, snapshots) and write a two-user test for each verb: user B must not read, list, change or delete user A's object by id, and guests must be refused. Fix every hole you reproduce.
2. Auth and session: expiry, refresh, logout, token storage, password change invalidation, email verification tokens (single use, expiry), CSRF and CORS behaviour in production configuration, rate limits and roles on expensive endpoints (model runs, crawls, exports), and that auth errors do not leak account existence beyond what the product already discloses.
3. Boundaries: payload and schema validation, upload byte and pixel caps, path traversal on any file-serving route, output escaping of user-provided text, CSV formula injection in every export (use one shared writer), safe share tokens (unguessable, expiring, revocable, constant-time compare, no private data in the payload), redacted structured logs (no tokens, emails, file paths of user images), and explicit deletion of personal photos and capture sessions.
4. The diagnostic view: make health and diagnostics actionable without exposing internal endpoints, paths, tokens or private data.
5. Report every finding with severity, the reproducing test, and whether it is fixed. Never print secrets; flag sensitive remnants in the repository by path only.`,
    ],
  },
  dealsui: {
    ui: true,
    title: 'Deals in the chosen direction',
    brief: 'lines 113-114 (Deals)',
    ports: '4760-4769',
    ownership: `src/features/deals/**, src/pages/DealsPage.tsx, src/services/dealsApi.ts, backend/src/routes/deals.ts, backend/src/services/deals/**, backend/src/services/{ebayDealMatcher,ebayListingParser,gradedDealQuote}.ts, and tests. Keep edits to backend/src/services/{dealWatchRules,ebayDealService}.ts small and additive (the owner has newer uncommitted work on those files elsewhere). Wave 1 fixed states, the shared bounded crawl and the last-successful snapshot: keep those tests passing. No eBay calls are possible here; work from fixtures and the snapshot's cached scans.`,
    stages: [
      `1. Carry the chosen direction through /deals: each listing shows the real listing image and the matched print side by side, the delivered total including known shipping, currency, optional tax and uncertainty, genuinely comparable market evidence with dates, conservative exit proceeds through the shared cost engine, and why it qualified. Auction bids are labelled as bids, not purchases. A low-confidence match sits in a review queue.
2. One-tap reason for rejecting an incorrect match (wrong print, wrong language, wrong finish, wrong grade or label, lot, proxy or custom, sealed or accessory, damaged), stored and used for a precision benchmark that is reported on the page's diagnostics and in tests.
3. States: upstream quota, stale crawl, expired listing, reconnecting, offline, zero matches, all rejected, no active filters, each with its own honest message and recovery; last successful snapshot browsable with its age while revalidating; hidden tabs pause; opening the page never starts an unbounded scan.
4. Saved and review queues, raw and graded, fixed price and auction, on phone and desktop. Outbound actions (open the listing) are user-initiated only.
5. Tests for matching exclusions and dedupe by listing, item and relist evidence on fixtures, the precision benchmark, and each state.`,
    ],
  },
  packsui: {
    ui: true,
    title: 'Pack shop and booster simulator in the chosen direction',
    brief: 'line 119 (packs and the One Piece simulator)',
    ports: '4770-4779',
    ownership: `src/features/packs/**, src/features/open/**, src/services/tieredPackService.ts, src/utils/{packCardIdentity,packEraBand}.ts, backend/src/services/{enhancedPackService.ts,packs/**}, backend/src/routes/{enhancedPacks.ts,cardSearch/poolRoutes.ts}, backend/src/db/migrationModules/packs.ts (ids 360-379), and tests. Wave 1 fixed cancel and skip, seeded draws, separate storage and odds verification: keep those tests passing.`,
    stages: [
      `1. Carry the chosen direction through /packs and /open while keeping them playful: the reveal is the collectible moment, but the page still shows the source of estimated rates, true chance of beating cost, net distribution and simulated EV only when derivable.
2. Make the difference between play-money bracket packs (Pokemon) and the One Piece set simulator obvious in the visible navigation and page headers. Simulated pulls live in a separate collection and never enter real ownership, market stats or P/L (keep the test).
3. Keep normal and boosted odds, rarity reveal, skip, history, case and box collation and bulk results; a practical non-WebGL path; rendering stops when closed (verify with a frame counter test or a canvas teardown test); bounded fetches with cancel and retry that reuse the same draw.
4. Accessibility: the reveal is operable by keyboard and announced; reduced motion gets an immediate result; 44 px targets on a phone.
5. Screenshot every state on phone and desktop in both themes and fix what looks left over from the old design.`,
    ],
  },
  storiesA: {
    title: 'End-to-end stories: guest to account, game switching, vault import',
    brief: 'lines 303-306 (section C, stories 1-3), line 59, lines 285-299 (section B)',
    ports: '4800-4819',
    ownership: `e2e/stories/a-*.spec.ts (new), e2e/fixtures/a/** (new), and nothing else. Product defects you find: fix them only if the fix is a few lines in one file and clearly correct, and name the file in your report; otherwise report them with the failing step. Use the harness in e2e/ and playwright.config.ts as they are (read e2e/README or the config first); if the harness lacks something, add a helper under e2e/support/a-*.ts.`,
    stages: [
      `Write and run real browser end-to-end tests against the local production build and an isolated API with disposable local users (the harness from wave 1 starts them). Do not infer a successful flow from rendering its first screen: assert the stored result.
1. Guest searches an exact print, changes finish, checks the chart and the receipt, sets a target and adds a lot. Sign in to a populated second context, reconcile, reload offline and recover. Check another account sees none of it.
2. A collector switches Pokemon English to Japanese to One Piece while a search, a mover request and a grade comparison are outstanding (delay the responses with route interception). Assert no mismatched art, quotes, alerts or inventory. Repeat with back/forward and fresh deep links.
3. A user imports a duplicate-heavy CSV, edits a gift, records a partial sale, undoes it, exports, reimports into a clean fixture and verifies exact cost, counts and dates. A corrupt import changes nothing.
Run in Chromium, and WebKit where the flow does not depend on a Chromium-only API. Report each story as passing, failing with the exact step, or blocked with the reason. A failing story stays in the suite as a real failing test only if the defect is reported and unfixed; never skip.`,
    ],
  },
  storiesB: {
    title: 'End-to-end stories: binder to show mode, trade, phone capture',
    brief: 'lines 307-309 (section C, stories 4-6), lines 239-247 for the show mode acceptance story',
    ports: '4820-4839',
    ownership: `e2e/stories/b-*.spec.ts (new), e2e/fixtures/b/** (new), e2e/support/b-*.ts (new), and nothing else. Product defects: same rule as above, a few lines in one file or report them.`,
    stages: [
      `Write and run real browser end-to-end tests against the local production build and an isolated API with disposable local users. Assert stored results, not first screens.
4. An empty binder becomes a locked, budgeted spread, survives phone rotation and a second tab, gives a printable missing checklist and receives one copy through Card Show Mode.
5. A trade with mixed cash, unpriced items and a slab survives swap, share, reopen, updated prices and cancellation. Private cost data is absent from the public view (inspect the network payload).
6. A phone sends the front, fails the back, resumes, grades, corrects a false detection and saves the same copy once. Test unavailable vision service, missing reference data, missing ONNX, rejected image, expiry and a valid pair (use the fake vision server or the real local one if its venv exists; say which).
Also the Card Show Mode acceptance story in a browser: $300 budget, $60 and $40 references, an unknown third card allocated $10, a $90 bundle giving $48 and $32, budget $210, then offline, reload, reconnect twice, sync and undo, with every lot, wallet total, pocket and wanted status reconciled.
Report each story as passing, failing with the exact step, or blocked with the reason. Never skip.`,
    ],
  },
  storiesC: {
    title: 'End-to-end stories: stale data and alerts, frozen recommendations, packs',
    brief: 'lines 310-312 (section C, stories 7-9)',
    ports: '4840-4859',
    ownership: `e2e/stories/c-*.spec.ts (new), e2e/fixtures/c/** (new), e2e/support/c-*.ts (new), and nothing else. Product defects: same rule as above.`,
    stages: [
      `Write and run real browser end-to-end tests against the local production build and an isolated API with disposable local users. Assert stored results, not first screens.
7. A timed-out provider gives a useful cached page, then a repaired snapshot changes exactly the intended figures. A stale alert never fires. One true crossing sends one local event (mail sink and in-app inbox).
8. A frozen recommendation survives later data corrections unchanged. A backtest with future information injected fails the leakage test until repaired (run the backend test that proves it and record the command). The replay reveals the correct outcome only after maturity.
9. A slow starter rip can be skipped and cancelled. A seeded One Piece box and bulk simulation reconcile contents, odds and separate storage. Simulated pulls never enter real portfolio totals.
Report each story as passing, failing with the exact step, or blocked with the reason. Never skip.`,
    ],
  },
}

const GROUPS = {
  moonshots: ['finish', 'family', 'pass', 'yearbook', 'overlooked'],
  harden: ['security', 'dealsui', 'packsui'],
  stories: ['storiesA', 'storiesB', 'storiesC'],
}

function header(key, a) {
  const note = NOTES[key] ? `\nNOTES FROM THE INTEGRATION OWNER FOR YOUR AREA:\n${NOTES[key]}\n` : ''
  return `
YOUR AREA: ${a.title} (key: ${key})
BRIEF SECTIONS TO READ FIRST: ${a.brief}
YOUR PORTS: ${a.ports}
YOUR OWNERSHIP: ${a.ownership}
${a.ui ? DESIGN.replace(/AREA/g, key) : ''}
FOUNDATIONS FROM WAVE 1 (already in the tree; read the code before relying on this summary):
${FOUNDATION}
${note}`
}

function buildPrompt(key, a, stageIndex, previous) {
  const prev = previous && previous.length
    ? `\nREPORTS FROM EARLIER STAGES OF THIS AREA (verify against the code; do not trust blindly):\n${JSON.stringify(previous, null, 1)}\n`
    : ''
  return `${RULES}${header(key, a)}${prev}\nTASK\n${a.stages[stageIndex]}\n`
}

function reviewPrompt(key, a, reports) {
  return `${RULES}${header(key, a)}
ROLE: independent reviewer and closer. Other engineers just implemented this area; their reports are below. You did not write this code. Assume the reports are optimistic and incomplete.

REPORTS
${JSON.stringify(reports, null, 1)}

DO, IN ORDER
1. Read the brief sections for the area, then the actual change: git status --short, git diff -- on the owned paths, and every new untracked file in the ownership. Read the code, not just the report.
2. Run the area's tests yourself. Then attack the highest-risk promises in the brief with NEW adversarial tests the implementer did not write. Every acceptance example in the brief with concrete numbers or a concrete scenario for this area must exist as a test and pass.
3. Hunt for: silent fallbacks (unknown turned into 0, an error turned into an empty success), non-determinism, races, cross-user or cross-game leakage, values hardcoded from the brief's observations, special-casing a card id, placeholder or dead UI, Coming soon, broken old readers or callers elsewhere in the repo (grep for usages of anything whose signature changed), disabled or skipped tests, lint suppressions, private data in a public payload, data written outside .isolated, anything touching the live checkout or port 3001.
4. For UI: screenshot every route of the area at 390x844 and 1440x900 in both themes (and both games where relevant) with real data, LOOK at each image, and judge it against the design direction: is there a collectible, chart or decision in the first screen; is every price carrying its basis; is anything clipped, overlapping, unreadable, misleading, generic or left over from the old design; does the phone layout work with one hand; do keyboard focus, escape and screen-reader names work. Fix what fails.
5. Fix every real defect you find (you share this area's ownership and all the rules). Keep fixes surgical. A defect in a file outside the ownership goes in needsFromOthers with file and line.
6. Make eslint, prettier --check and the type-check clean for the files this area touched, and re-run the tests.
7. Report: the verdict, each defect with whether you fixed it, what still does not meet the brief, and the final public contract of the area.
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
    effort: 'high',
  })
  log(`${key}: ${review ? review.verdict : 'review missing'}`)
  // Compact result: the full stage reports stay in the run journal on disk.
  const uniq = (list) => [...new Set(list.filter(Boolean))]
  return {
    key,
    title: a.title,
    verdict: review ? review.verdict : 'review-missing',
    summary: review ? review.summary : reports.length ? reports[reports.length - 1].summary : 'no report',
    openDefects: review ? review.defects.filter((d) => !d.fixed) : [],
    fixedDefects: review ? review.defects.filter((d) => d.fixed).length : 0,
    remainingGaps: review ? review.remainingGaps : [],
    notVerified: uniq(reports.flatMap((r) => r.notVerified || [])),
    risks: uniq(reports.flatMap((r) => r.risks || [])),
    contracts: review && review.contracts ? review.contracts : reports.map((r) => r.contracts).join('\n'),
    needsFromOthers: uniq([...(review ? review.needsFromOthers : []), ...reports.flatMap((r) => r.needsFromOthers || [])]),
    testCommands: review ? review.testCommands : uniq(reports.flatMap((r) => r.testCommands || [])),
    testResults: review ? review.testResults : reports.map((r) => r.testResults).join(' | '),
    filesChanged: uniq([...reports.flatMap((r) => r.filesChanged || []), ...(review ? review.filesChanged : [])]),
  }
}

const group = (args && args.group) || 'moonshots'
const keys = (args && args.keys) || GROUPS[group]
if (!keys) return { error: `unknown group ${group}` }
const results = await parallel(keys.map((k) => () => runArea(k)))
return { group, results: results.filter(Boolean) }
