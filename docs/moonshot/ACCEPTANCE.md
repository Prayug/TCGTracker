# Acceptance matrix

What was observed on the live site (from the brief), how it is reproduced
locally, which test covers it and how that test last came out. Keep it to what
has actually been run; anything else stays "unverified".

Local environment for every row: the production build served by
`e2e/support/static-server.mjs` with `/api` forwarded to an isolated API
(`scripts/e2e-env.sh`). On a machine without a market snapshot the API runs on
the synthetic seed (`backend/src/scripts/buildSeedDb.ts`): the catalog
identities are real numbering, every figure is invented. Nothing below was
verified against real market data.

Run: `npm run e2e` (browser stories), `npm run verify` (everything, with a
summary table). Last full browser run (Sat Dec 19 2026, 03:54 UTC, on the flake fixes, on the
production build; earlier runs had tested a development build, see
`docs/moonshot/HANDOFF.md` section 4): 74 passed, 0 failed, 0 skipped, 0 flaky
(chromium-desktop 37, chromium-phone 37), with no expected-failure markers left. WebKit: not run,
the WebKit build is not installed on the build machine (`playwright.config.ts`
adds the two WebKit projects wherever it is).

Outcome key: pass = the named test passed in the last run; open = a test
documents a defect that is still present; unverified = no test and not seen
running.

## Routes (guest, phone 390x844 and desktop 1440x900)

`e2e/stories/routes.spec.ts` opens each route and requires readable primary
content, no error boundary, no uncaught error, no unhandled rejection and no
failed same-origin API call.

| Route                                         | Live observation (brief)                                        | Covered by                                                                               | Outcome                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` Pokemon, One Piece                        | no 7d movers in either game                                     | routes smoke (both games)                                                                | pass: renders; movers present on the seed (API checked for 7/30/90d, both games); mover content itself not asserted in the browser                                                                                                                                               |
| `/browse` both games                          | Filters button focused the search box; era counts flashed 0/0/0 | routes smoke                                                                             | pass: renders; the filter interactions are unverified here                                                                                                                                                                                                                       |
| `/card/swsh7-215`                             | prices disagreed between search, checklist, detail and analysis | routes smoke + "a seeded card shows its name and a price"; `scripts/reconcile-prices.py` | pass: renders with a price. Browse list price equals the research headline, trace reference included, for 60 of 60 Pokémon and 14 of 14 One Piece prints on the seed (`docs/moonshot/evidence/price/reconciliation-seed.md`); the buy thesis now analyses the finish on the page |
| `/sets`, `/sets/swsh7`                        | set value vs cost to complete off by $43.99                     | routes smoke + "the Evolving Skies checklist lists its cards"                            | pass: renders 237-card checklist; the totals are unverified here                                                                                                                                                                                                                 |
| `/money-flow` both games                      | "timeout of 60000ms exceeded"                                   | routes smoke                                                                             | pass: renders with no failed call; One Piece answers "unsupported" from the API                                                                                                                                                                                                  |
| `/prices`, `/market-insights`, `/investments` | slabs showed zero ranked                                        | routes smoke                                                                             | pass: renders; ranked content unverified (the seed has no predictions)                                                                                                                                                                                                           |
| `/deals`                                      | connecting / reconnecting / zero listings                       | routes smoke                                                                             | pass: renders; the provider is unreachable in isolation, the unavailable state is what is shown                                                                                                                                                                                  |
| `/vault`, `/wishlist`, `/trade`               | -                                                               | routes smoke                                                                             | pass                                                                                                                                                                                                                                                                             |
| `/binders`                                    | -                                                               | routes smoke                                                                             | pass: a guest visit makes no failing API call (main answered 401 on `/api/binders`); the allowance is gone (final run)                                                                                                                                                           |
| `/packs`, `/open`                             | Starter Pack stuck at "Rolling the odds..."                     | routes smoke                                                                             | pass: renders; opening a pack is unverified                                                                                                                                                                                                                                      |
| `/scanner`, `/grading`                        | recognition offline; input offered anyway                       | routes smoke                                                                             | pass: renders; readiness states unverified (vision service not started)                                                                                                                                                                                                          |
| `/settings`, `/verify-email`                  | -                                                               | routes smoke                                                                             | pass                                                                                                                                                                                                                                                                             |
| unknown address                               | -                                                               | "an unknown address says so and offers the nearest page"                                 | pass on desktop and phone (final run)                                                                                                                                                                                                                                            |
| `/trade/:shareToken`, `/capture/:sessionId`   | share links, phone handoff could not be confirmed               | routes smoke with an unknown token (declared 404, and 400 or 404)                        | pass on desktop and phone with unknown tokens (final run); a real share link and a real hand-off are not walked                                                                                                                                                                  |
| `/show`, `/journal`, `/replay/:id` (new)      | -                                                               | routes smoke                                                                             | pass on desktop and phone (final run)                                                                                                                                                                                                                                            |
| `/show/offer/:token` (new)                    | -                                                               | routes smoke with an unknown token (declared 404)                                        | pass on desktop and phone at 18:28 UTC                                                                                                                                                                                                                                           |

## Stories

| Story                                                                                                                                   | Covered by                         | Outcome                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Guest: Home lookup -> exact print -> research -> change finish (price changes) -> add a lot -> reload -> still there, also in the vault | `e2e/stories/guest-vault.spec.ts`  | pass                                                                                                              |
| Selected finish is the finish recorded and valued                                                                                       | `e2e/stories/vault-finish.spec.ts` | pass on desktop and phone at 18:10 UTC (servers that do not reload mid-test; the expected-failure marker is gone) |
| Register -> verification link from the local mail sink -> signed in -> sign out -> sign in -> sign out                                  | `e2e/stories/auth.spec.ts`         | pass                                                                                                              |
| A second collector cannot see the first collector's vault (UI, `/api/portfolio/vault/lots`, `/api/portfolio`)                           | `e2e/stories/auth.spec.ts`         | pass                                                                                                              |
| Two purchases of one printing, partial sale, two games, two tabs, offline device, lost ACK, reversed arrival                            | none in the browser suite          | unverified                                                                                                        |
| Binders, alerts, wishlist targets, share links, receipts, photo handoff                                                                 | none                               | unverified                                                                                                        |

## Open defects found by the suite

1. Fixed: the finish was dropped when adding to the vault. On `/card/base1-4`
   with "Unlimited Holofoil" selected, the dialog quoted the 1st Edition price
   and the vault valued the holding at it. The research page and Browse now hand
   the dialog the selected finish and its headline value, and the vault records
   the finish as the lot's variant; `vault-finish.spec.ts` passes.
2. Fixed: `/binders` requested `/api/binders` for a guest and received 401.
   A guest visit now makes no failing call, and the route story no longer
   allows one.
3. Fixed: a card with several finishes opened on the most expensive one. It
   now opens on the fixed-order default (`/card/base1-4` opens on Unlimited
   Holofoil), asserted in `useCardResearch.race.test.tsx`.

## Other checks

| Check                                                  | How                                                                                                              | Outcome                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Seed data is deterministic and has the required shapes | `backend/src/testSupport/__tests__/seedData.test.ts` (9 tests)                                                   | pass                                       |
| Seed database builds twice to one fingerprint          | two runs of `buildSeedDb.ts`                                                                                     | pass                                       |
| `scripts/verify.sh`                                    | every step on the Card Show Mode fix, Fri Dec 18 2026 23:55 UTC to Sat Dec 19 00:02 UTC (`HANDOFF.md` section 4) | pass                                       |
| Price reconciliation                                   | `python3 -I scripts/reconcile-prices.py <isolated API>` on the seed                                              | pass: 60 of 60 Pokémon, 14 of 14 One Piece |
