export const meta = {
  name: 'moonshot-wave2',
  description: 'Wave 2 of the TCGTracker moonshot build: carry the chosen design through every route and build the flagship features on the wave 1 contracts',
  whenToUse: 'Run once per group via args.group; args.foundation carries the wave 1 contracts',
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
  // ------------------------------------------------------------- collect
  home: {
    ui: true,
    title: 'Home',
    brief: 'lines 86-87 (Home) and line 79 (contextual snippets)',
    ports: '4400-4409',
    ownership: `src/features/home/** and tests. Not yours: the shell header and command palette (another engineer), src/components/exchange/** (kit).`,
    stages: [
      `Rebuild Home (/) in the chosen direction for both games and both a new visitor and a collector with holdings.
1. Replace the right-hand Look up / Decide / Collect / Act copy block with a working visual example. Lead with a beautifully set question, fast search and Scan. Opposite it show a featured exact print at meaningful size with its current basis (receipt), a compact observed history and one line explaining why it was selected. The selection is deterministic and explainable (for example the largest eligible move in this game today, or the chase card of the most recent set), stable on refresh, and never random per render. Selecting a search result updates the feature or opens research immediately. Do not end up with two competing full search bars: the header already has a command search.
2. Beneath it, a market spread with one meaningful move and compact risers and fallers from the shared movers selection (it was repaired in wave 1; see the foundations notes). If market data is late, stale or empty, say so with its date and let people keep searching or explore a recent set. Game switch mid-request must never show the other game's cards.
3. For collectors, evolve DailyBrief into Since your last visit: a real persisted timestamp, market-only change kept apart from purchases and sales, the biggest contributor, a price target reached, the next attainable binder pocket and a resume action. Each line is a contextual snippet that links to the exact contributing rows and appears only when the data supports it. Money can be hidden without hiding art (see the privacy note in the foundations).
4. Scanner and lookup stay within one tap on a phone.
5. Pure, tested logic for: featured selection, since-last-visit maths (market-only change vs purchases, contributor, target reached, unknown prices excluded and counted), and the game-switch race.`,
    ],
  },
  search: {
    ui: true,
    title: 'Discover: multilingual search and the catalog',
    brief: 'line 90 (Discover search and catalog) and line 77 (the card row)',
    ports: '4410-4419',
    ownership: `backend/src/routes/cardSearch/{searchRoutes,catalogRoutes}.ts, backend/src/routes/onePieceCards.ts, backend/src/search/** (new), backend/src/utils/{searchText,matchName,pokedexEnNames}.ts, src/pages/BrowsePage.tsx, src/features/catalog/**, src/utils/{onePieceSearch,browseInvestmentFilters,sorting}.ts, src/hooks/{useCards,usePokemonCards}.ts, src/services/{pokemonApi,onepieceApi,onePieceOptcgCatalog,realDataService}.ts, backend/src/db/migrationModules/search.ts (ids 420-439) for a search index, and tests. A wave 1 engineer already fixed the Filters control, pending counts and full-universe filtering in these files: build on it, do not undo it.`,
    stages: [
      `1. Build fast multilingual search across names, number/set pairs, code variants, common aliases, accents, Japanese script, punctuation and One Piece alternate art variants. It must answer well for: Umbreon 215, Charizard 4/102, Japanese queries taken from actual indexed records, OP05-119, Luffy OP05, and a shared number with multiple parallel arts. Exact id matches first. Disambiguate language, finish, edition, stamp, promo, reprint and artwork in the results rather than collapsing them. Measure first on the snapshot (cold and warm p50/p95 for a fixed query set against your own API instance) and aim for warm p95 at or under 200 ms; use an indexed approach (SQLite FTS5 if this build has it, otherwise indexed normalized columns) built by an idempotent migration or a rebuildable side index, and record before/after numbers with sample counts in .isolated/evidence/search/timings.md.
2. A ranking test suite with those queries and hard negatives, on a small synthetic fixture; plus a read-only evaluation against the snapshot that reports top-1 and top-3 hits for a hand-written list of at least 40 queries across Pokemon English, Japanese and One Piece.
3. Catalog UI in the chosen direction: results as card rows that expand in place (art, number, finish, game, set, price with receipt, change, owned count, missing pocket, one primary action), a dense keyboard-friendly list, a visual gallery and a phone layout that does not hide essential data. Recent and pinned searches, saved filters, removable chips, missing values sorted last, quick comparison of a few prints, and bulk actions with undo. Filter the full matching universe before paginating. Restore query, filters, scroll and focus after visiting a card, reloading and going back. Debounce, cancel superseded requests, and never show results for a previous query or game.
4. Expose one search function other surfaces can call (the command palette, Card Show Mode, trade and binder pickers) and document it in your report.`,
    ],
  },
  research: {
    ui: true,
    title: 'Card research, the strongest screen in the product',
    brief: 'line 92 (card research), lines 76-78 (receipt, card row, range marker), line 82 (charts), lines 152-154 (decision outputs)',
    ports: '4420-4429',
    ownership: `src/features/card-research/**, src/features/buy-thesis/**, src/features/cards/**, and tests. You may import chart and slab components from src/features/market/components read-only (another engineer owns them). A wave 1 engineer rebuilt the quote logic in useCardResearch.ts and quote.ts on the shared pricing contract and fixed the identity races: build on it.`,
    stages: [
      `Make /card/:id the strongest screen in the product, for Pokemon English, Japanese and One Piece.
1. Layout and reading order: large art and identity stay visible while the research column scrolls on desktop; on a phone show art, print and price first, then an anchored action bar. A long research page needs a deliberate reading order, working anchor navigation and a fast return to search with scroll restored. Remove repeated metadata and every raw internal method name (for example trimmed_mean_90d_with_percentile_band). The why fits in a few lines before expanding to calculations.
2. One action answers: is the seller's price good for this copy? Let me enter a quote, condition, shipping and seller type; show supported comps, the range (range marker with current, observed low/high, my paid price, target, comps), raw versus graded outcomes through the shared cost engine, the biggest uncertainty and the next action. Withhold a verdict when the evidence does not support one and say what would.
3. A variant switcher with thumbnails (finish, edition, language, parallel) that swaps price, receipt, history and analysis together, never leaving the old identity's chart, analysis, fees or photo estimate on screen. Observed-date history (steps or points, gaps marked, asks and sales separated, an accessible table). The receipt on every headline number, and a comparison view where two dollar amounts differ by basis. Collection lots for this print (from the vault client), aligned grade comparisons, verified sales where available, reported population, related artwork, alert and wishlist actions, and a concise evidence-based recommendation whose stated confidence matches its evidence (the live page shows High confidence beside 80/100 and a collapsed 1,876.17-1,876.17 range: when a band collapses say that evidence is concentrated, and never print a range with identical ends as a range).
4. Extension slots. Create src/features/card-research/extensions.ts: an ordered registry of lazy section descriptors { id, title, anchor, load, placement } that the page renders, so later features (market replay scrubber, reason-to-pass drawer, print family) can add one entry without editing the page. Render registered sections inside an error boundary so a broken extension never takes the page down.
5. Tests: the seller-price evaluation (golden cases through the cost engine), collapsed-range and one-observation presentation, variant switching with out-of-order responses, anchor navigation and return-to-search state, and no internal method strings in rendered output.`,
    ],
  },
  setsui: {
    ui: true,
    title: 'Sets: a browsable archive and scope-aware completion',
    brief: 'lines 94-95 (Sets); lines 50-52 for the scope rules already implemented in wave 1',
    ports: '4430-4439',
    ownership: `src/features/sets/**, src/services/{setTrackerService,setWishlistService}.ts, src/utils/{setValueHistory,setCardSort,setEra}.ts, src/hooks/{useSets,useSetReleaseDates}.ts, backend/src/services/{setTrackerService,setListService}.ts, backend/src/routes/setTracker.ts, and tests. Wave 1 added explicit scope (numbered checklist, master set, custom) and reconciled the figures: keep that maths and its tests intact.`,
    stages: [
      `1. /sets: use set marks and release eras to build a browsable visual archive. Give Other sets a meaningful provenance/category and language where the data supports it. Pinned and started sets stay fast and come first. One Piece sets and parallels are first-class.
2. /sets/:setId: keep the existing strong set hero (set mark and three-card spread). Add scope-aware progress, the missing checklist, rarest gaps, most expensive missing cards, best completion per dollar, and completion cost history using a stable basket with a coverage rule, with the history of today's missing basket kept separate from progress as holdings changed. Every figure names its scope; no priced-only denominators; missing prices are unknown and counted.
3. A direct path from missing slots to a filtered checklist, wishlist targets, a budget plan or a binder, each carrying the exact prints and scope with it.
4. Checklist rows use the card row; exports are scope-labelled and safe against CSV formula injection.
5. Tests for the new derived figures (rarest gaps, completion per dollar, stable-basket history with coverage rule) on fixtures, including a set with unpriced cards and a One Piece set with parallels.`,
    ],
  },
  vaultui: {
    ui: true,
    title: 'Vault: a visual shelf and a serious ledger from the same data',
    brief: 'lines 97-98 (Collection: Vault) and lines 28-36 for the storage contract built in wave 1',
    ports: '4440-4449',
    ownership: `src/features/vault/** (all of it now, including components and the wave 1 sync folder), src/services/{vaultService,vaultSyncService,portfolioApiService,userDataSyncService}.ts, src/hooks/useVault.ts, src/utils/{vaultCost,vaultOwnership,portfolio}.ts, backend/src/routes/portfolio.ts, backend/src/services/portfolioService.ts, backend/src/services/portfolioHistory/** (new), backend/src/db/migrationModules/vault.ts (ids 100-119, continue after the wave 1 entries), and tests. Wave 1 built stable lots, versioned mutations, transactions and the three cost states: keep every wave 1 test passing and do not weaken the sync rules.`,
    stages: [
      `STAGE 1 of 2 (the ledger).
1. Populated vault ledger on the lot model: lot drill-down under each print, quantity corrections, condition, paid price with the three cost states (known including a confirmed zero, unknown, legacy unverified), currencies, acquired date, cost notes, bulk edits with undo, sales and partial sales with realized results, trade history, and the grading submission queue. Different acquisitions of the same card stay separate lots and are combined only for display. Virtualize long ledgers and keep a keyboard path.
2. Import and export: a clean CSV import with column mapping, a preview, deduplication against existing lots, and all-or-nothing application (a corrupt file changes nothing); private export that round-trips exactly (export, reimport into a clean vault, identical cost, counts and dates) and is safe against CSV formula injection; an optional insurance inventory export.
3. Tests for: a duplicate-heavy CSV import, editing a gift (explicit zero), recording a partial sale, undoing it, exporting, reimporting into a clean fixture and verifying exact cost, counts and dates; a corrupt import changing nothing.`,
      `STAGE 2 of 2 (the shelf, history and first use). Stage 1's report is below.
1. A visual shelf from the same data as the ledger, in the chosen direction: real art, grouped meaningfully (set, era, language, binder), with the same lots one tap away. Collectors can take a screenshot with values or identifying details hidden (privacy note in the foundations).
2. Portfolio history that is true: compute it from actual effective quantities and the marks available at each date; split deposits, acquisitions, exits, fees, realized results, market movement and coverage changes; if history cannot be reconstructed, start a truthful series today and say so. Never interpolate. Attribution by card, set, era and language. Put the heavy computation behind a bounded, cached endpoint and test the maths on fixtures (a lot bought mid-period, a partial sale, a card with missing marks on some dates).
3. First use: clean import, a scan or search action, and an interactive preview with clearly labelled example data only if the visitor explicitly asks for it (example data never touches real storage or totals).
4. Screens verified signed-out (guest storage) and signed-in (your own API instance and a disposable local user), on a phone and desktop, both themes.`,
    ],
  },
  binders: {
    ui: true,
    title: 'Binders: the signature experience, and a planner that respects constraints',
    brief: 'lines 100-102 (Binders and the planner) and line 80 (binder contact sheet)',
    ports: '4450-4459',
    ownership: `src/features/binders/**, backend/src/services/{binderService,binderPlannerService}.ts, backend/src/planner/** (new), backend/src/routes/binders.ts, backend/src/db/migrationModules/binders.ts (ids 240-259), and tests.`,
    stages: [
      `STAGE 1 of 2 (albums).
1. Extend the page turns, keyboard moves and cover previews already in BinderPages, binderLayout and the planner service. Creating an empty album by hand is as easy as describing a theme. Layouts 2x2, 3x3 and 3x4 with the hardcoded 9-slot maths replaced end to end (model, storage, server, UI, exports). Facing pages on wide screens, easy thumb navigation on a phone, a page strip (contact sheet with a real miniature of each page, keyboard focus and a physical sense of where cards sit).
2. Placement by touch, keyboard and drag, with accessible move-to, swap, insert, lock, multi-select, undo/redo, an autosave indicator and conflict recovery (two tabs, stale version). Changing layout previews the reflow and preserves every card and locked constraint or asks for a resolution.
3. Pocket types: a real owned copy (a specific vault lot/copy id), a planned print, and an empty pocket are different things. One physical copy is assigned to at most one physical pocket unless the user explicitly makes a virtual mirror. Selling a copy leaves an intentional vacancy. A binder never inflates holdings. Expose a small API other features use to fill a pocket with a specific copy and to find the next attainable pocket (Card Show Mode and Home will call it).
4. Custom covers from owned or permitted art, a printable numbered checklist (print stylesheet), and a private read-only preview link that reveals no cost or account data.
5. Tests for layout maths at every size, reflow with locks, copy-to-pocket uniqueness, vacancy on sale, undo/redo, conflict recovery, and the migration of existing 3x3 binders (old rows stay readable).`,
      `STAGE 2 of 2 (the planner). Stage 1's report is below.
Rebuild the planner as constrained selection on real catalog ids.
1. Detect the game and language. The current service is Pokemon-oriented: support One Piece colour, crew/character, art treatments and set codes as the catalog permits. Parse a prompt into validated constraints with a visible, editable interpretation (no LLM is available here: the parser is deterministic; a model may only be an optional layer behind the same validated constraint schema).
2. Respect hard budgets in integer cents, individual caps, pins, bans, duplicate rules, requested order, ownership and a missing-price policy. Optimize theme, artwork palette, symmetry, adjacent storytelling, character diversity and actual incremental cost, using local cached thumbnails or permitted metadata only.
3. Compare a deterministic greedy baseline with a bounded optimizer, and test small cases against an exact (exhaustive) solution. Give alternate solutions, lock-and-reroll, use what I own first, and complete this page for less. If the request is impossible, explain the binding constraint, show the remaining empty pockets and compute a minimum relaxation; never silently exceed the budget.
4. The brief's test: a $75 nine-pocket dark-blue page with a locked centre, three owned slots, no duplicates and a missing-price candidate. Verify every subtotal on save and reload.
5. Planned cost is labelled with the price basis and date it was planned at.`,
    ],
  },
  wishlist: {
    ui: true,
    title: 'Wishlist: exact variants, targets and the acquired action',
    brief: 'line 104 (Wishlist)',
    ports: '4460-4469',
    ownership: `src/features/wishlist/**, src/services/{cardWishlistService,watchlistSyncService}.ts, backend/src/services/watchlistService.ts, backend/src/routes/watchlists.ts, and tests. Not yours: alerts (another engineer owns the alert engine; call its client functions).`,
    stages: [
      `1. Unify exact variants, target currency, condition, priority, price history since adding, estimated cost, alert state, set/binder origin and an acquired action in one want model (migrating the existing local and server wishlist data without loss, old entries stay readable; guest and signed-in storage; per-user isolation tested).
2. A saved target follows the user: expose small hooks/functions other surfaces call to read the target for an exact print and the list of wants (Home, Deals, Card Show Mode and card research will use them). Keep existing exports working.
3. Purchase creates exactly one confirmed lot through the vault client and offers to resolve only the matching wants; nothing is resolved silently and a quote never becomes a purchase without confirmation.
4. List (ledger with inline priority and target) and Wall views in the chosen direction; a missing price is never at target; unknown sorts last; today's price comes from the shared quote contract with its receipt and the price when added is labelled as such.
5. Tests for the want model, migration, target status with unknown prices, the acquired flow (one lot, matching wants only) and user isolation.`,
    ],
  },
  trade: {
    ui: true,
    title: 'Trade: two real sides of a counter',
    brief: 'line 117 (Trade)',
    ports: '4470-4479',
    ownership: `src/features/trade/**, src/services/tradesApi.ts, backend/src/services/tradeService.ts, backend/src/routes/trades.ts, backend/src/db/migrationModules/trade.ts (ids 300-319), and tests.`,
    stages: [
      `1. Trade should feel like two real sides of a counter. Remove duplicate piles of zero totals. Add from catalog search, clipboard, scan, wishlist, vault or binder. Handle quantity, cash on either side, conditions, raw and slab, currency and unknown marks.
2. Preserve frozen marks and manual overrides. Offer a live refresh with an explicit before/after. Show market value and likely net cash (through the shared cost engine) separately. Keep the 5% fairness threshold configurable and withhold a verdict when crucial marks are unknown. Suggest an exact cash adjustment or a small combination of spare copies. The arithmetic stays valid when the sides swap (property test).
3. Private drafts; sanitised read-only share links that contain no private cost, budget or account data (test by decoding the token); version compatibility for old links; rejected, malformed and expired tokens handled with a helpful page.
4. Recording an accepted trade requires an inventory preview and explicit confirmation, then applies one atomic vault transaction (the wave 1 transaction group) with undo. Cancelling changes nothing.
5. Tests: mixed cash, unpriced items and a slab surviving swap, share, reopen, updated prices and cancellation; the public view contains no private data; the accepted trade is atomic and undoable.`,
    ],
  },
  // --------------------------------------------------------------- market
  overview: {
    ui: true,
    title: 'Market Overview (/money-flow)',
    brief: 'lines 106-108 (Market; Overview) and line 82 (charts)',
    ports: '4500-4509',
    ownership: `src/features/money-flow/**, src/services/{moneyFlowApi,moversApi}.ts, src/utils/topMovers.ts, backend/src/services/{rawTopMovers,slabTopMovers,topMoversQuality,moneyFlowService,moneyFlowAggregate,moneyFlowImages}.ts, the /money-flow, /top-movers and /top-slab-movers handlers in backend/src/routes/priceHistory.ts, backend/src/db/migrationModules/market.ts (ids 140-159, continue after wave 1), and tests. Wave 1 repaired mover selection, cache keys and states: keep those tests passing.`,
    stages: [
      `Overview answers one question: what changed?
1. A breadth strip, ranked risers and fallers, and an interactive cohort map or ranked bars with the exact contributing cards. Show change in dollars and percent, baseline dates, actual elapsed time, coverage and exclusions (how many were excluded and why, the effect of the price floor).
2. Clearly describe the proxy behind Money Flow: price changes alone cannot establish dollars traded. Name what is measured and never call quote count trading volume.
3. Distinguish a high percentage from an economically large move. Let me see only my holdings, my wishlist or my missing cards.
4. From a chart, expose the next useful action (open research, add a target) rather than another dashboard.
5. Bounded load: cached content within a second on a warm call, a useful fallback by five seconds, dated stale state when a refresh is running. Record cold/warm timings with sample counts.
6. Tests for the derived figures (breadth, cohort contribution, exclusions) on fixtures, including a partial-coverage day and a game with no qualifying rows.`,
    ],
  },
  slabs: {
    ui: true,
    title: 'Slabs (/prices): raw versus graded economics',
    brief: 'lines 106-107 and 109 (Slabs)',
    ports: '4510-4519',
    ownership: `src/features/market/**, src/services/{slabBookService,populationApi,priceTrackingService}.ts, backend/src/services/{slabInsightsService,slabMarketMark,slabDataQuality,populationService,gradedRefreshService,gradeWorthinessService,gradedSpreadService}.ts, backend/src/routes/{slabInsights.ts,cardSearch/gradedRoutes.ts,cardSearch/populationRoutes.ts}, and tests. Wave 1 moved worth-grading maths onto the shared cost engine: keep it there.`,
    stages: [
      `Slabs compares raw and graded economics. Each page has one explicit job; remove the Insights tabs nested inside Slabs (keep old links working by redirecting to /market-insights) and share raw/slab controls where sensible.
1. Keep Grade, Arb, Owned, Pulse and forecasting functionality. Show the full 8/9/10 ladder when supported, raw versus slab spread, gem population context, sales recency, cross-grader distinctions, price premium change, population changes, side-by-side comparison and owned slab tracking.
2. Keep BGS Black Label and CGC Pristine distinct from standard 10s everywhere (data, labels, sorting, comparison).
3. Treat crack-and-regrade as a risk scenario with a downside branch, never as an expected gain.
4. Show why a card was excluded from worth grading (the reason codes).
5. A diverging after-fee grade ladder chart (cost engine), with an accessible table. Slabs ranking zero was observed live: reproduce on the snapshot through your own API instance and fix the cause, distinguishing real zero from no qualifying rows and unavailable data.
6. Tests for ladder construction with missing grades, special-label separation, exclusion reasons and the regrade downside.`,
    ],
  },
  insights: {
    ui: true,
    title: 'Insights (/market-insights): evaluating forecasts honestly',
    brief: 'lines 106-107 and 110 (Insights); lines 162-168 for the evaluation rules repaired in wave 1',
    ports: '4520-4529',
    ownership: `src/features/market-insights/**, src/services/marketInsightsApi.ts, backend/src/routes/marketInsights.ts, and tests. Not yours: the prediction and backtest engines and backend/src/research (other engineers); read their outputs, do not change them.`,
    stages: [
      `Insights evaluates forecasts. It covers Overview, Cards/Slabs, Backtest, Forward Test and Model health.
1. Show the forecast timestamp, horizon, number eligible, independently resolved outcomes, error versus baseline, confidence calibration, and insufficient evidence where appropriate. Use the repaired label policy outputs (matured, immature, missing) and the baseline scorecard from the research work (see the foundations notes); never present fixture or in-sample numbers as real-world performance.
2. Make an old forecast inspectable beside what happened (forecast fan starting at the actual cutoff, the realized path revealed after it).
3. Empty model health identifies the first missing input instead of showing blanks.
4. Restrict expensive run/refresh operations appropriately (role, rate limit); add progress, cancellation where safe, the last successful run and a stable saved result. A visitor opening the page never starts a training or scoring job.
5. Keep the dev-only clarity demo route working and out of production builds.
6. Tests for the presentation logic: calibration bins, error versus baseline, eligibility counts, immature outcomes excluded from scoring.`,
    ],
  },
  investments: {
    ui: true,
    title: 'Investments: what might be worth buying after costs',
    brief: 'lines 106-107 and 111 (Investments); lines 184 (turning results into a decision)',
    ports: '4530-4539',
    ownership: `src/features/investments/**, src/services/{investmentOpportunitiesApi,investmentService}.ts, backend/src/routes/investments.ts, backend/src/services/{investmentOpportunitiesService,opportunityBulkScoring,liquidityScore,investmentSignalEnrichment,marketAnalyzer}.ts, and tests. Not yours: backend/src/services/buyThesis (read-only), backend/src/research.`,
    stages: [
      `Investments tests what might be worth buying after costs. Integrate Overview, Strategy, Opportunities, Movers, Buyouts, Comparables and Signals into one coherent page with one job.
1. A ranked row answers: why it qualified, the entry assumption, the maximum all-in cost for my chosen margin (shared cost engine), likely downside, time horizon, costs, liquidity evidence, disqualifiers and the last outcome under comparable historical setups. Too thin to call, Wait below this all-in amount and Own it for the art are legitimate outcomes.
2. A hand-weighted, untested score must never look like measured expected profit: label it as a preference score, separate from evidence strength and from any forecast probability, and show measured results only where the research scorecard supports them (otherwise no demonstrated edge).
3. A thinning ask wall is a possible supply change: check relistings, provider outages, seller concentration and actual sales before suggesting a cause. Tie news to entities and dated sources, and separate correlation from explanation.
4. A Track this call action that freezes the inputs for later comparison (store the frozen record through the journal endpoints if they exist when you get there; otherwise freeze locally behind a small interface and name it in needsFromOthers).
5. Tests for the ranking explanations, the max all-in cost solver wiring, disqualifier logic and the labelling rules.`,
    ],
  },
  capture: {
    ui: true,
    title: 'Scanner and grading: one capture experience a collector can inspect',
    brief: 'line 80 (photo loupe, centering ruler, grade-outcome chart), line 118, lines 194 and 201, lines 217-219 (grade presentation and the closed loop)',
    ports: '4540-4549',
    ownership: `src/features/{scanner,grading,capture}/** (all of it now), src/services/{gradingService,cardScannerApi,captureSessionApi}.ts, src/types/grading.ts, src/utils/imageCompress.ts, backend/src/routes/{grading.ts,captureSessions.ts}, backend/src/services/captureSessionStore.ts, backend/src/db/migrationModules/grading.ts (ids 280-299, continue after wave 1), and tests. Wave 1 built readiness, secure capture sessions, operation ids and withheld axes end to end, and moved the grading economics onto the shared cost engine: keep those tests passing. The Python service (card-scanner-backend) is read-only for you; its contract is in card-scanner-backend/CONTRACT.md. To exercise the real pipeline start it from the venv at .isolated/venvs/scanner on one of your ports if that venv exists.`,
    stages: [
      `1. One clear front/back capture task shared by scanner and grading, with no extra initial mode chooser: place the card, flip it, see a report. Ask for an optional targeted retake only when a specific, fixable failure is detected, with one specific correction and a visible overlay of the affected region; show the original beside the rectified crop.
2. A two-sided photo loupe that maps each predicted defect back to exact source pixels (side, crop, severity), plus a measured left/right and top/bottom centering ruler with its error bounds. A grade marker reveals the corresponding crop.
3. An editable, linked grade-outcome chart: the collector sets or adjusts the scenario (no unsupported fixed odds), and the after-cost outcome per grade updates through the shared cost engine. Show a prominent best estimate and a supported interval when defensible, a lower-confidence condition range or a retake when needed, and keep likely marketplace condition separate from a PSA-style estimate. Withheld axes read as not measured. Manual overrides and disputes are saved beside the original output. Never imply certification.
4. The closed loop without retyping or losing photo context: phone -> identification (the collector confirms the exact print before any price is attached; unknown is allowed) -> grade and defects -> user correction -> multi-grade economics -> vault lot (exactly one, through the vault client) -> submission queue -> returned grade, where an opt-in returned-from-grading step matches the original photos and the immutable pre-submission prediction to the later verified outcome.
5. Tests: a phone sends the front, fails the back, resumes, grades, corrects a false detection and saves the same copy exactly once; unavailable vision service, missing reference data, missing ONNX, rejected image, expiry and a valid pair (fake vision server implementing CONTRACT.md).`,
    ],
  },
  shell: {
    ui: true,
    title: 'Shell, account and settings',
    brief: 'line 120 (settings, account, global search, bad URLs) and line 67 (dark-mode pass for shell elements)',
    ports: '4550-4559',
    ownership: `src/components/exchange/{AppShellNav.tsx,GameSwitch.tsx,ScrollMemory.tsx}, src/components/layout/**, src/components/common/** (CommandPalette, Modal, ConfirmDialog, Toast, ErrorBoundary and the rest), src/components/auth/**, src/pages/{SettingsPage,VerifyEmailPage}.tsx, src/pages/NotFoundPage.tsx (new), src/hooks/{useAuth.tsx,useTheme.tsx,useMotionPreferences.ts}, src/services/authService.ts, src/config/apiClient.ts, src/features/settings/** (the integration owner created a small preferences store there: extend it, keep its exports), backend/src/routes/auth.ts, backend/src/services/authService.ts, backend/src/middleware/{auth,csrf,security,rateLimiter}.ts, backend/src/db/migrationModules/account.ts (ids 400-419), and tests. Registry: src/App.tsx (replace the catch-all redirect with the not-found page; one line). Not yours: src/app/navigation.ts (integration owner).`,
    stages: [
      `1. Settings for guests and signed-in users: sync status, import/export entry points, fee and currency preferences (the shared preferences store that the cost engine screens read), privacy (hide money, hide identifying details), themes, accessibility (reduced motion, density), sign-in, registration, verification, expired links and session recovery (an expired or invalid session returns the user to where they were after signing in again, without losing a draft).
2. Global search and command shortcuts: the command palette finds cards (through the catalog search function), sets and pages, respects the active game, labels game-specific tools correctly, and is fully keyboard operable. Alert bell and account menu behave on phone and desktop. Direct links, nested scroll restoration and mobile back work.
3. A bad URL gets a helpful recovery page (search, recent places, the nearest valid route) instead of a silent redirect; valid old links keep working; development-only routes stay out of production builds.
4. Shell dark-mode pass: selected rail items, command search, labels, disabled states, dialogs, popovers, skeletons, scrollbars and focus rings, checked for contrast in both themes.
5. Auth flows end to end on your own API instance with disposable local users and the mail sink: register, verify by the emailed link, expired link, sign in, session expiry, password change, sign out. Check CSRF and CORS behaviour and that auth errors never leak whether an email exists beyond what the product already discloses.
6. Tests for the flows above (supertest for the server, React Testing Library for the UI) and for the not-found page.`,
    ],
  },
  alerts: {
    ui: true,
    title: 'Alerts that fire on real crossings, once',
    brief: 'line 138 (price system item 7: alerts)',
    ports: '4560-4569',
    ownership: `backend/src/services/alertService.ts, backend/src/alerts/** (new), backend/src/routes/alerts.ts, backend/src/db/migrationModules/alerts.ts (ids 180-199), src/services/{alertService,unifiedAlertService}.ts, src/components/exchange/AlertsButton.tsx, src/features/alerts/** (new), and tests. Email only ever goes to the isolated mail sink here.`,
    stages: [
      `1. Reliable crossings, not a notification on every refresh. Support above/below, percent change, landed ask, PSA premium and saved-search matches. Each alert shows its price basis (shared quote contract, alert policy), the previous eligible observation and the fire time.
2. Handle cooldowns, rearming, threshold edits, missing data (a missing or stale observation never fires and never counts as a crossing), DST, catch-up jobs after downtime, retries, and devices offline for a week (one in-app event, not a flood). Scope strictly by user and exact print. Delivery is deduplicated, observable (a delivery ledger) and opt-in.
3. The evaluator is a pure function of (alert, previous state, new eligible observation, clock) so it can be tested with a fake clock; scheduled evaluation stays off in isolated mode and can be invoked explicitly in tests.
4. An in-app inbox behind the alert bell with read state; creating an alert from a card or a want is one step.
5. Tests with a fake clock and the local delivery sink: a stale alert never fires; one true crossing sends exactly one event; rearm after recovery; threshold edit; catch-up after a week; two users never see each other's alerts.`,
    ],
  },
  // ------------------------------------------------------------- platform
  perf: {
    title: 'Performance: measure, then make the slow paths fast',
    brief: 'lines 221-222 and the bullets on hot queries (227), request handling and splitting (231) and targets (232)',
    ports: '4580-4589',
    ownership: `backend/src/perf/** (new), backend/src/services/cardCache.ts, backend/src/db/migrationModules/perf.ts (ids 320-339), src/services/cacheService.ts, src/lib/query/** (new: shared request dedupe and bounded stale-while-revalidate), vite.config.ts (chunking only), scripts/perf-*.mjs (new), docs/moonshot/PERFORMANCE.md (new), and tests. For a slow query that lives in a file another engineer owns, measure it, write the exact proposed change with its EXPLAIN QUERY PLAN before and after, and list it in needsFromOthers with file and line instead of editing it. A baseline production build of the untouched app is served at http://127.0.0.1:5193 (same shared API) for before numbers.`,
    stages: [
      `Measure first, on this machine, against your own API instance on a private clone of the snapshot, and record everything (cold vs warm, client vs network vs SQL, response sizes, sample counts) in docs/moonshot/PERFORMANCE.md. No fabricated benchmarks; publish misses too. Other engineers are loading this machine, so use repeated samples and medians and say so.
1. Investigate why a user can still wait a minute. Increasing timeouts is not the solution. Build a small request profiler (backend/src/perf) usable in isolated mode: per-request wall time, SQL time and statement count, response bytes; and a script that walks the app's real screens (home, browse, a card, sets, a set, market overview, slabs, insights, investments) against the snapshot and reports the slowest endpoints cold and warm.
2. Profile the hot queries with EXPLAIN QUERY PLAN on the snapshot: latest-by-identity/source/date, mappings, graded ladders, history windows, account lots, portfolio stats (per-row lookups), full-universe mover computation, image fills, repeated price and population fetches, oversized pack pools. Add only indexes whose read benefit you measured and whose write and storage cost you benchmarked on a clone (idempotent migrations in your id range); record each with numbers. Batch reads with bounded parameters and paginate where you own the code.
3. Caching correctness: audit the in-process and client caches. Cache keys must include every dimension that changes results plus a data version, and account isolation where private; a cache keyed only by date does not invalidate a corrected same-day import. Fix what you own; list the rest with file and line.
4. Frontend: split heavy chart, vision and WebGL routes; do not load every card or set image at boot; size images and reserve dimensions; consistent request cancellation, shared query dedupe and bounded stale-while-revalidate in src/lib/query with race tests. Measure initial JS, transfer and requests per screen on a production build (build to .isolated/perf-dist with npx vite build --outDir, never tsc -b) against the baseline build, and add a budget check script that fails on regression (initial JS, API calls per screen).
5. Lab metrics on the documented production-build profile with a throttled mobile profile in Playwright: LCP, CLS, time to first useful content for Home, a card, Sets and Market Overview, before (5193) and after. Targets to state hits and misses against: mobile LCP at or under 2.5 s, CLS at or under 0.1, warm local search API p95 at or under 200 ms, cached market summary p95 at or under 500 ms, meaningful cached content within a second, a useful fallback by 5 s for slow panels.`,
    ],
  },
  ops: {
    title: 'Operations: stable origin, last-known-good data, jobs and storage',
    brief: 'lines 224-226 (topology, stable origin, last-known-good snapshots), 228-230 (long tasks, storage, localStorage audit)',
    ports: '4630-4639',
    ownership: `backend/src/ops/** (new: job ledger, leases, readiness), backend/src/jobs.ts, backend/src/utils/dbJobLock.ts, backend/src/services/{retentionService,cloudBackupService}.ts, backend/src/services/publicSnapshot/** (new), backend/src/routes/publicSnapshot.ts (new), backend/src/db/migrationModules/ops.ts (ids 440-459), src/services/lastKnownGood/** (new), vercel.json, nginx.conf, Dockerfile, docker-compose.yml and deploy/** (configuration proposals verified locally; never deploy), scripts/{smoke.sh,restore-check.sh,storage-report.mjs} (new), docs/moonshot/OPERATIONS.md (new), docs/live-site.md, and tests. Registry: backend/src/routes.ts (one app.use line). Never run scripts/api-tunnel.sh or anything in backend/scripts, and never start a scheduled job against anything but your own clone.`,
    stages: [
      `1. Topology. Read docs/live-site.md, vercel.json, scripts/api-tunnel.sh (read only), backend/src/index.ts and jobs.ts. The live site points /api at a rotating quick tunnel hard-coded in vercel.json and a Mac backend. Document the actual topology and its failure modes (rotating addresses, WAL recovery, startup delay, job contention with serving, stale local processes, health probes that trigger work). Implement a configurable stable-origin path (one place to change the origin, no code change), liveness and readiness probes that do no work, and scripts/smoke.sh BASE_URL (read-only requests, exits non-zero on failure). Write a practical no-surprises deployment option for a persistent SQLite host with scheduled workers and an optional vision instance (deploy/ with the configuration, verified on a local equivalent such as the isolated API behind the same proxy rules), plus a no-new-spend fallback. Do not activate anything. Say plainly in OPERATIONS.md which steps need the owner's deployment access.
2. Last-known-good public snapshots so useful public data survives a tunnel outage: compact, versioned snapshots for home, sets, lookup and key market cohorts, with a manifest (source time, scope, integrity hash, expiry), generated by a command from a database path, served statically, and consumed by the frontend through src/services/lastKnownGood as a dated stale state with a recovery action. Never include user holdings, private images, account-specific listings or secrets. Only include data the project may redistribute (read the data-source notes in the repo); otherwise keep it as a local cache and say which. Expose one small client function other screens call (name it in your report) and test manifest validation, expiry, a corrupt snapshot and the stale state.
3. Jobs. Separate scheduled ingestion, scoring and report generation from serving where it helps, without changing what the jobs compute. Add a job ledger (rows seen, changed, rejected, skipped; start, end, status, error) with leases so two workers cannot run the same job, checkpointing where a run can resume, cancel/retry with backoff, missed-schedule catch-up and daylight-saving handling, all tested with a fake clock. Opening a page must never start a job. Fake clocks and test seeds cannot send real notifications (assert it). Keep isolated mode's jobs-off guarantee.
4. Storage. Profile the snapshot by table and index (dbstat or page counts), WAL, backups, artifacts, captures, caches and logs; identify duplicate JSON, repeated images and unbounded caches; treat retentionService's 400-day floor as a floor, never permission to delete older research data, lots or original forecast decisions; provide dry-run estimates, free-space checks, a checksummed backup and restore test on a clone (scripts/restore-check.sh) and rollback steps. No destructive cleanup.
5. Audit localStorage use across src for base64 photos, whole catalog objects, stale object URLs, write amplification and cross-user keys. List findings by file and line in needsFromOthers (other engineers own those files) and fix only what is in your ownership.
6. docs/moonshot/OPERATIONS.md: run, verify, back up, restore with checksums, roll back; short and practical.`,
    ],
  },
  ai: {
    title: 'AI that can show its work',
    brief: 'lines 186-190 (AI that can show its work)',
    ports: '4590-4599',
    ownership: `backend/src/services/{aiExplanationService,externalSignalService}.ts, backend/src/services/scrapers/**, backend/src/ai/** (new), backend/src/db/migrationModules/ai.ts (ids 340-359), and tests. No model provider is reachable here (no keys, outbound blocked): build the deterministic mode and the validation layer, and test the model path against a fake provider. Not yours: binder planner, buy thesis, market insights UI.`,
    stages: [
      `1. Inventory every AI entry point: Groq explanations, binder translation, external signal ingestion, deterministic buy-thesis copy, fallback rules, local vision tools, anything else you find. For each: the data actually supplied, the output shape, timeouts, caching, and what happens without a key. Put the inventory in a short README inside backend/src/ai.
2. Build backend/src/ai: structured, versioned outputs validated against a schema; validated ids (a model can only cite evidence ids it was given); typed tool results; per-user isolation; timeouts; rate budgets; caching by input version; and a usable deterministic mode without keys. Treat listing text, news, OCR and user prompts as untrusted content. Private inventory data stays local unless the user explicitly opts into sending the necessary subset; never raw collection dumps, personal information or scans.
3. All dollars, dates, comparisons, ids and probability statements come from a calculator or linked evidence: the model selects evidence ids and explains the tradeoff; numeric statements and references are checked before display; unsupported claims are withheld or replaced with deterministic copy. Every why did this move answer separates contemporaneous events from proved drivers and allows we don't know.
4. External signals: deduplicate syndicated stories, guard against copied social chatter and bot-like repetition, keep source dates, URLs (when permitted) and disagreement, tie items to entities.
5. Golden evaluations as tests against the fake provider: fabricated card ids, swapped variants, false precision, bad arithmetic, irrelevant citations, malformed JSON, contradictory evidence, prompt injection inside a listing, empty provider output and model downtime. Route the existing explanation service through the new layer so the product never shows an unvalidated model sentence.`,
    ],
  },
  show: {
    ui: true,
    title: 'Card Show Mode, the flagship feature',
    brief: 'lines 239-247 (moonshot 1: Card Show Mode), plus lines 7-13 for the scenario it serves',
    ports: '4600-4619',
    ownership: `packages/shared/src/show/** (new), src/features/show/** (new), backend/src/services/showMode/** (new), backend/src/routes/showMode.ts (new), backend/src/db/migrationModules/showMode.ts (ids 200-219), and tests. Registries: packages/shared/src/index.ts (one export line), backend/src/routes.ts (one app.use line), src/App.tsx (lazy routes /show and /show/offer/:token, a few lines following the existing pattern). The integration owner adds the navigation entry. Build on the wave 1 contracts: vault lots and atomic transaction groups, the shared quote resolver and receipts, the shared cost engine; and on the binder and wishlist functions as they exist when you get there (call what exists; where a function you need is still being built by another engineer, put the call behind one small adapter file of yours and name it in needsFromOthers).`,
    stages: [
      `STAGE 1 of 2 (the engine: shared maths, storage, API).
1. packages/shared/src/show: pure, tested logic for a show session: budget in integer cents; a stack of scanned or searched prints with optional individual seller prices; one bundle price; reference values from the shared quote contract with receipts; explicit handling of unknown prices (an unknown is never a zero: the user must decide how to treat it); the three cards driving most of the value, concentration, and how much of the pile is unpriced; removing a card instantly revises the maximum offer; collecting, resale and grading assumption modes through the shared cost engine; a personally configured offer ceiling and the main reason to walk away; cash bundle versus cash plus trade credit at different seller percentages.
2. Bundle cost allocation in integer cents by defensible weights (reference values) or manual allocation, with missing weights handled explicitly and remainders distributed deterministically. The acceptance story must be a passing test: $300 budget, reference values $60 and $40, a third card with an unknown price, a negotiated $90 bundle; the unknown requires an explicit choice; if I allocate $10 to it the remaining two lots get $48 and $32; the budget becomes $210.
3. Server: sessions, stacks, offers (including declined offers saved privately), and acceptance as ONE idempotent transaction that creates the lots through the vault transaction group, updates the budget and resolves matching wants, and can be undone. Offline retries must create exactly one transaction (idempotency key; test: disconnect, reload, reconnect twice, sync, undo; every lot, wallet total, pocket and wanted status reconciles). A quote never quietly becomes a purchase. Seller-facing offers are stored as a separate sanitised projection containing only the agreed card list and offer, addressed by an unguessable, expiring, revocable token. Per-user isolation tested.
4. End-of-day summary: cards acquired, cash spent, trade credit, budget left, and market comparison, with paper gains kept separate from money actually earned.
Publish the client-facing contract for stage 2.`,
      `STAGE 2 of 2 (the experience). Stage 1's report is below.
Build /show as something I can use at a card show with one hand, a few minutes and bad Wi-Fi.
1. Before I leave: choose a budget, favourite sets, active binders, trade pile, wanted prints, target discounts and fee assumptions. An opt-in offline kit with the relevant print thumbnails, quote receipts and timestamped recent comps from allowed data, showing download size and freshness, stored in IndexedDB (versioned, quota and private-mode handled). A usable numbered-card search over the kit when camera recognition or venue Wi-Fi fails.
2. At a table: one large camera/search action starts a session. For the exact match show owned quantity, the missing pocket it would fill, seller ask, reliable market range, recent comparable sales, the after-fee alternative, my configured offer ceiling and the main reason to walk away. Scan or search ten cards into a stack, give one bundle price, leave individual prices blank; see the three cards driving the value, concentration and the unpriced share; remove a card and watch the maximum offer change; toggle collecting, resale and grading assumptions.
3. Compare a cash bundle with cash plus trade credit. A seller-facing screen (/show/offer/:token) reveals only the agreed card list and offer: no cost, budget, margin or collection details (test by inspecting the payload).
4. On acceptance, preview the exact inventory changes, then record one transaction with links to the individual lots, update the budget and wishlist, fill confirmed binder pockets, and support undo. A declined offer can be saved privately. An offline outbox retries safely.
5. End the day with the reconciled summary.
6. Phone-first design in the chosen direction (large targets, anchored primary action, readable at arm's length, works in both themes and outdoors-bright light mode), plus a sensible desktop layout. Screenshot every step on a 390 px phone and at 1440, and run the acceptance story end to end in a real browser against your own API instance with a disposable local user, including going offline and back (Playwright can set the context offline).`,
    ],
  },
  replay: {
    ui: true,
    title: 'Market Replay and the Decision Journal',
    brief: 'lines 249-251 (moonshot 2), line 168 and 162-168 for the time-travel and label rules built in wave 1, line 82 for charts',
    ports: '4640-4659',
    ownership: `packages/shared/src/journal/** (new), backend/src/services/replay/** (new), backend/src/services/journal/** (new), backend/src/routes/{replay,journal}.ts (new), backend/src/db/migrationModules/journal.ts (ids 220-239), src/features/replay/** (new), src/features/journal/** (new), src/services/{replayApi,journalApi}.ts (new), and tests. Registries: packages/shared/src/index.ts (one export line), backend/src/routes.ts (app.use lines), src/App.tsx (a lazy /journal route following the existing pattern), src/features/card-research/extensions.ts (one registry entry; that file is being created by the card-research engineer during this wave). The integration owner adds the navigation entry. Use the wave 1 time-travel helpers and label policy in backend/src/research and the shared quote and cost contracts; do not edit them.`,
    stages: [
      `STAGE 1 of 2 (the engine).
1. Start collecting immutable snapshots now. An append-only store of what the app actually told someone at a moment: the exact print, the headline quote with its receipt, the analysis and recommendation, forecast interval, recommended entry and uncertainty, the evidence it used (ids and dates), the code and model versions and a data fingerprint. No update or delete path (enforce it in the database as well as in code). A frozen record must survive later data corrections unchanged: test it by correcting the underlying price rows and asserting the record is byte-identical. Expose one small function and endpoint other features call to freeze a record (research, investments Track this call, show mode).
2. As-of reconstruction. For a print and a date D, rebuild only from information available on D: the featured quote, its peers, grade premium, same-day evidence, a forecast interval, recommended entry and uncertainty. Every read is bounded by D through the wave 1 time-travel helpers; a property test plants poisoned rows dated after D and asserts the reconstruction is unchanged. Clearly distinguish an immutable prediction actually made at the time (a stored prediction or snapshot with its creation time) from a reconstructed experiment (computed now from data dated on or before D). If historical metadata was never recorded (for example when an observation was ingested), return that gap explicitly instead of pretending.
3. Outcome. Outcomes after D stay out of the response until the caller asks to reveal them, and are revealed only when mature under the wave 1 label policy (immature is a state, not a number). Then: the observed path, the result after costs through the shared cost engine, the comparison with passing and with a matched alternative (same cohort and price band, chosen by a deterministic documented rule), and which assumption broke (the largest contributor to the gap between the expected and realized result).
4. The journal. Personal entries for bought, passed, graded, traded or watched with my reason and an optional target, each linked to the frozen record of what the app said. Score the app's advice separately from my actions. Sort by largest errors, most useful warnings and recurring failure types. Per-user isolation tested with two users. An anonymized research receipt (no account, cost or collection data) that can be saved or exported.
5. Tests for all of it with injected clocks, on small synthetic fixtures; plus a read-only run against the snapshot for three real prints at a real past date, saved to .isolated/evidence/replay/.
Publish the client-facing contract for stage 2.`,
      `STAGE 2 of 2 (the experience). Stage 1's report is below.
1. A date scrubber on card research (register a section in src/features/card-research/extensions.ts; if that file does not exist yet, check again a few times over several minutes, and if it still does not exist build the scrubber as a self-contained component, mount it at /replay/:id through your own lazy route and name the missing registry hookup in needsFromOthers). Moving the scrubber shows what was knowable on that date: quote and receipt, peers, grade premium, evidence, interval, entry and uncertainty, with reconstructed experiments visibly distinct from predictions actually made at the time, and recorded gaps shown as gaps.
2. A What would I have seen? action on a prior recommendation or journal entry opens the replay at its date. Future outcomes are hidden until I choose to reveal them. On reveal, animate the observed path (120-220 ms steps, reduced motion shows the final state at once, cancelled on unmount), then show the result after costs, the comparison with passing and with the matched alternative, and which assumption broke. Immature outcomes say when they mature.
3. /journal: add an entry from research in one step (bought, passed, graded, traded, watched; reason; optional target), a readable ledger of decisions with the app's advice scored separately from my actions, sorting by largest errors, most useful warnings and recurring failure types, and Save an anonymized research receipt. Useful empty state for a new user (no fake entries).
4. Phone and desktop in both themes, keyboard operable scrubber (arrow keys, home/end, an accessible value text with the date), accessible table for every chart, empty and error states.
5. An end-to-end run in a real browser against your own API instance with a disposable local user: freeze a recommendation, correct the underlying data, confirm the frozen record is unchanged, replay it, reveal the outcome only after maturity.`,
    ],
  },
  challengers: {
    title: 'Research challengers, scorecards and promotion gate',
    brief: 'lines 170-184 (build and compare serious challengers, A-G) and lines 162-168 for the evaluation rules',
    ports: '4620-4629',
    ownership: `backend/src/research/challengers/** (new), backend/src/research/experiments/** (the wave 1 harness: extend it, keep its tests), backend/src/research/promotion/** (new), backend/src/db/migrationModules/research.ts ids 175-179 ONLY, docs/moonshot/research/** (small markdown and json), and tests. Use a private clone of the snapshot. Training is offline only; nothing you build may be triggered by a request or change live predictions.`,
    stages: [
      `Use the wave 1 label policy (backend/src/research/labels) and experiment harness. Predeclare, in docs/moonshot/research/protocol.md BEFORE running anything, the primary metric per task, the folds, the final untouched test period, the promotion rule and the list of comparisons, so thresholds are never chosen on the final test.
1. Tasks kept separate: distribution of comparable raw market returns; PSA 10 and other adequately supported slab returns; probability of a positive after-cost outcome under explicit execution assumptions (shared cost engine). A price mark forecast cannot establish a sale or a fill: label mark-to-market outcomes as such. Gate each asset and horizon on density and resolved samples; do not annualize short windows.
2. Features from observations available by the decision time only: robust 7/30/90-day changes, reversal after spikes, distance from an expanding high, median deviation, time since the last independent price change, market- and set-relative residual momentum, source disagreement, listing-to-market gap, shrinkage-adjusted gem rates with sample size, population growth, premium compression, release age, cohort features. Separate missingness flags from real zeros. Prevent correlated features from counting one event several times. Every feature passes the wave 1 time-travel test.
3. Challengers: parsimonious regularized and hierarchical/cohort-shrinkage models first; a CPU-friendly tree ranker or quantile boosted trees only if support is sufficient (implement in TypeScript without new dependencies, or keep it out); separate price tiers versus pooled with partial pooling; residual over cohort return; an ensemble whose weights are learned only on past validation folds. Calibrate probabilities and bands out of sample per supported segment. Compare with the existing 0.85/0.75/0.60 blend rules and all wave 1 baselines. Benchmark training and inference cost.
4. Buy decisions: ranking by expected net dollars, net return, expected downside and probability of beating a minimum margin, with limited budgets, concentration limits, entry at the next eligible observation, no-fill and delayed-fill scenarios, fees, shipping, slippage, stale marks and slow exits; identical universe and costs for every method; ablations per signal group; a multiple-testing penalty; losses, missed winners, rejected recommendations and abstention rates reported.
5. Scorecard per horizon and cohort with uncertainty and the number of independent periods (docs/moonshot/research/challenger-scorecard.md plus JSON), data provenance and fingerprint on every table. Promote a challenger only on the predeclared metric with meaningful evidence, no unacceptable subgroup regression and feasible runtime; otherwise retain the baseline or return no demonstrated edge. Promotion is a reversible local configuration change with a shadow evaluation path (backend/src/research/promotion), off by default.
Report the honest conclusion in two or three sentences, including negative results.`,
    ],
  },
}

const GROUPS = {
  collect: ['home', 'search', 'research', 'setsui', 'vaultui', 'binders', 'wishlist', 'trade'],
  market: ['overview', 'slabs', 'insights', 'investments', 'capture', 'shell', 'alerts'],
  platform: ['perf', 'ops', 'ai', 'show', 'replay', 'challengers'],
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

const group = (args && args.group) || 'collect'
const keys = (args && args.keys) || GROUPS[group]
if (!keys) return { error: `unknown group ${group}` }
const results = await parallel(keys.map((k) => () => runArea(k)))
return { group, results: results.filter(Boolean) }
