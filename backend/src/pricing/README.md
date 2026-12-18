# Pricing: observations, quotes, receipts

One card must show one price for one question. This folder is where the backend turns stored rows into a
resolved quote; the rules themselves live in `packages/shared/src/pricing` so the client can run the same
code.

```
stored tables ──► observationStore.ts ──► PriceObservation[] ──► pricing.resolveQuote ──► ResolvedQuote
                  (+ carryForward.ts,                                                  └► pricing.buildReceipt
                     mappingQuarantine.ts)
```

| File                    | What it does                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `observationStore.ts`   | Reads the tables below for a list of cards and returns observations plus the card's finishes. |
| `carryForward.ts`       | Works out which daily rows are real reads and which restate an earlier figure. Pure.          |
| `quoteService.ts`       | `getCardQuote` / `getCardQuotes`: one query in, quote + receipt out. The clock is injected.   |
| `historyAnnotations.ts` | Additions to `/api/prices/history`: per-row finish, `carriedForward`, `observedDay`, a quote. |
| `mappingQuarantine.ts`  | Review queue for provider joins without positive evidence. Reversible; never deletes.         |
| `../routes/quotes.ts`   | `/api/quotes` endpoints.                                                                      |

## Where each number comes from

| Table / column                                              | Becomes                                                    | Notes                                                                                                                           |
| ----------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `price_history.marketPrice` (else `price`)                  | the feed's headline kind (see feeds)                       | Dollars as REAL; converted to integer cents once, half away from zero.                                                          |
| `price_history.lowPrice`                                    | `listing_low` (an ask)                                     | Never a market mark.                                                                                                            |
| `price_history.highPrice`                                   | `listing_high`                                             | Context only; no purpose selects it.                                                                                            |
| `price_history.date`                                        | `asOfDay`                                                  | The day the row is filed under, not necessarily the day it was read.                                                            |
| `price_history.source`                                      | `feed`, `feedClass`, `marketplace`, condition              | See feeds.                                                                                                                      |
| `price_history.subTypeName`                                 | not trusted for finish                                     | NULL on relay rows. The finish is `card_mappings.variantKey`, else the subtype, else the identifier's last segment.             |
| `price_history.uniqueIdentifier`                            | `sourceKey`                                                | Two identifiers that claim one print stay separate candidates.                                                                  |
| `card_mappings.variantKey`                                  | edition + finish                                           | `1stEditionHolofoil` → first edition, holofoil. `cardmarket` / `cardmarket-holo` are channel labels → normal / holofoil.        |
| `sync_runs` (`price_update`, `completed`)                   | `flags.carriedForward`, `observedAt`, `firstAvailableAt`   | A day with a completed run was read; a day without one holds copies. `completedAt` is when the row could first have been known. |
| `catalog_cards.tcgplayerPrices` + `syncedAt`                | feed `catalog_json`: `market_mark`, `listing_low/mid/high` | A copy held on the card record, dated to `syncedAt`.                                                                            |
| `graded_prices` where `grader = 'ungraded'`                 | `sold_guide`, mixed condition, feed `pricecharting`        | `soldListings` → sample count. Dated to `fetchedAt`.                                                                            |
| `graded_prices` other graders: `price`                      | `graded_guide` for that company, grade and label           | `10 black` → BGS 10 Black Label, `10 pristine` → CGC Pristine 10; each its own asset. `verified = 0` → quarantined.             |
| `graded_prices.lastSoldPrice` / `lastSoldDate`              | `sale`                                                     | Reported as `lastSale`; never the guide.                                                                                        |
| `graded_prices.listedLow` / `listedAvg` / `listedFetchedAt` | `listing_low` / `listing_mid` on eBay                      | Asks.                                                                                                                           |
| `onepiece_price_history.marketPrice`                        | `market_mark`, feed `optcg`                                | `0` is stored for "no price"; it is rejected as `non_positive_amount`, never shown as $0.                                       |
| `onepiece_price_history.inventoryPrice`                     | `listing_low`                                              | The catalog id is one printing; `_p1`, `_p2`, `_r1` suffixes are separate prints.                                               |
| `pricing_mapping_quarantine` (migration 120)                | `flags.quarantined`                                        | Keyed by `uniqueIdentifier`. Raw rows are untouched.                                                                            |

### Feeds (`price_history.source`)

| Source                                    | Class  | Marketplace   | Kind          | Condition | Currency                                                                                                         |
| ----------------------------------------- | ------ | ------------- | ------------- | --------- | ---------------------------------------------------------------------------------------------------------------- |
| `tcgcsv`                                  | direct | TCGplayer     | `market_mark` | Near Mint | USD                                                                                                              |
| `tcgdex`, `tcgdex_ja`                     | relay  | TCGplayer     | `market_mark` | Near Mint | USD                                                                                                              |
| `catalog_fallback`                        | copy   | TCGplayer     | `market_mark` | Near Mint | USD. Restates `catalog_cards.tcgplayerPrices`; an unchanged row is not a new reading.                            |
| `cardmarket`                              | relay  | Cardmarket    | `market_mark` | mixed     | Stored as USD after `EUR × 1.08` at ingestion. Exposed as EUR (`nativeAmount`) with the rate; `fx.asOf` is null. |
| `pricecharting_sold`, `pricecharting_raw` | guide  | PriceCharting | `sold_guide`  | mixed     | USD. Chart points are monthly; daily rows restate them.                                                          |
| `optcg`                                   | relay  | TCGplayer     | `market_mark` | Near Mint | USD                                                                                                              |

A row whose market is under a third of its own low listing is flagged `selfContradicting` and prices nothing.

### Carried-forward rows

`carryForwardPricesToDate` copies the newest row of every feed onto a missed day and leaves no marker.
`carryForward.ts` recovers it:

- copy and guide feeds: a row identical to the one before adds no reading; the figure is dated to the
  first day of its unchanged run;
- direct and relay feeds: a row on a day with a completed `price_update` run is a real read; a row on a
  day without one is a copy, dated to the nearest earlier row with the same figures (a later backfill can
  land real rows between a copy and its source);
- days before the first recorded run, or a database with no run records, are taken as reads.

A copy keeps its place in the series but is dated to the read it repeats, so a quote says "Dec 5" for a
figure last read on Dec 5 even when a row dated Dec 18 exists.

## Policies

`pricing.QUOTE_POLICIES` (version `pricing.QUOTE_POLICY_VERSION`), also served by `GET /api/quotes/policies`.

| Purpose           | Raw kinds                                      | Slab kinds     | Rules                                                                                                       |
| ----------------- | ---------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------- |
| `market_mark`     | `market_mark`                                  | `graded_guide` | Exact print and condition. A Cardmarket trend is allowed and labelled mixed. Stale values are shown, dated. |
| `executable_ask`  | `ask`, `listing_low`                           | same           | No carried-forward rows. Nothing older than 7 days. An ask is never reported as a sale.                     |
| `sold_guide`      | `sold_guide`                                   | `graded_guide` | Mixed condition allowed and labelled.                                                                       |
| `sale`            | `sale`                                         | `sale`         | A single sale, only for the exact asset.                                                                    |
| `grading`         | `market_mark`, then `sold_guide` as a fallback | `graded_guide` | Nothing older than 60 days; guides need at least 3 sales.                                                   |
| `alerts`          | `market_mark`                                  | `graded_guide` | No copy feeds, no carried-forward rows, nothing older than 3 days.                                          |
| `simulated_packs` | `market_mark`                                  | `graded_guide` | The same selection as `market_mark`, so a simulated pull and the card page agree.                           |
| `modeling`        | `market_mark`                                  | `graded_guide` | Direct, relay and guide feeds only; no carried-forward rows; every input must carry `firstAvailableAt`.     |

Selection is a ranking, never an average: kind order for the purpose, then marketplace, then freshness
state (fresh, aging, stale), then feed class (direct, relay, guide, copy), then the newest observed day,
then feed name and observation id. Feeds that disagree on the same day are reported as `spread`. Every
candidate that lost is in `rejected` with a reason code.

The cutoff is a knowledge time: a row whose `firstAvailableAt` is after the cutoff is not used, even if
its date is earlier. A date-only cutoff covers its whole market day (America/New_York).

Default finish, when a caller names none: unlimited before first edition, then holofoil, normal, reverse
holofoil, then the rest by name. It never depends on price. Responses say `finishDefaulted: true`.

## Endpoints

All `GET`s except the quarantine list are public and read-only.

| Endpoint                                                                 | Returns                                                                   |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `GET /api/quotes/card/:cardId`                                           | `{ data: { cardId, game, finishDefaulted, finishes[], quote, receipt } }` |
| `GET /api/quotes/compare/:cardId?a=market_mark&b=sold_guide`             | `{ data: { a, b, comparison } }`                                          |
| `GET /api/quotes/batch?ids=a,b,c`                                        | `{ policyVersion, count, data: [{ cardId, found, quote }] }`              |
| `POST /api/quotes/batch` `{ items: [{ cardId, … }], cutoff, detail }`    | the same, with per-item finish, purpose, grader and grade                 |
| `GET /api/quotes/policies`                                               | `{ policyVersion, policies[] }`                                           |
| `GET /api/quotes/quarantine?status=quarantined`                          | `{ data: QuarantineEntry[] }`, admin only                                 |
| `POST /api/quotes/quarantine`, `POST /api/quotes/quarantine/:id/release` | admin only                                                                |

Query parameters for a quote: `game` (`pokemon` default, `onepiece`), `finish` (variant key), `purpose`
(default `market_mark`), `condition` (default `near_mint`), `grader` + `grade` (together, for a slab),
`cutoff` (ISO instant or `YYYY-MM-DD`; default today's market day), `currency` (default `USD`). Batches
take 1 to 100 cards; `detail=1` adds each receipt. An unknown card is `404` (or `found: false` in a
batch); a known card with no usable price is `200` with `quote.status = "unknown"` and `amount: null`.

`GET /api/prices/history` keeps its fields and adds `quote` (the batch summary shape) and `receipt` for
the same print, and on each row `carriedForward`, `observedDay`, and a `subTypeName` filled from the
mapping when the stored one is empty.

`GET /api/market-insights/buy-thesis/:cardId` adds `priceBasis` (finish, feed, kind, condition, observed day, the
matching quote line and reference).

### One Piece ids

The catalog id (`set::imageId::name`) is the only key that is unique per printing. An image id such as
`OP05-119` can be carried by more than one printing (a reprint filed under another set, a serial-numbered
copy). `/api/quotes` accepts an image id only when exactly one printing carries it and answers with the
catalog id in `cardId` plus `requestedId`. When several carry it the answer is `409` with
`{ ambiguous: true, candidates: [{ catalogId, cardImageId, cardSetId, cardName, setId, setName }] }`
(in a batch: `found: false, ambiguous: true, candidates`), ordered by catalog id. Nothing is chosen by price.

## Known limits

- Observations are loaded for the 120 days before the cutoff. An older figure is not seen at all.
- There is no dated FX table. The only conversion is the recorded `1.08` for stored Cardmarket rows; a
  request in a currency with no rate resolves to unknown (`currency_not_convertible`), never a guess.
- `sync_runs` is the only evidence of a real read. If a run is recorded as completed but a provider
  silently returned nothing for a card, that card's copied row on that day is taken as a read.
- Japanese cards priced by Cardmarket have two identifiers on file (`…|cardmarket` and `…|normal`). The
  channel-keyed one is treated as superseded once the real finish is mapped.
