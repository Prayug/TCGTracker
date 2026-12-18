# Packs: what one rip costs, before and after

Measured 2026-12-18 on a private instance: API on 127.0.0.1:4280 (scripts/isolated-api.sh,
synthetic seed database, 254 Pokémon pool cards, 138 One Piece pool cards), dev frontend on
127.0.0.1:4281, headless Chromium driven by drive.mjs (raw output in drive-run.json).
Synthetic data only: nothing here was measured on real market data, and card art in the seed
is an inline placeholder, which makes every payload larger than it would be with image URLs.

## Before (baseline dbfabf3e)

Read from the old src/services/tieredPackService.ts; the old server path is not in the tree
any more, so its time could not be measured here.

| Rip                       | Requests                                                                                                                 | Payload                                                                                                                                               | Bound                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Pokémon play-money pack   | 1 per rip, 2 once the session had pulled the pool: `GET /api/cards/pool?limit=10000&includeSlabs=1`, `cache: 'no-store'` | whole pool, up to 10,000 cards plus PSA 10 prices. The same list for the seed's 254 cards is 643,516 bytes (about 2,534 bytes a card with inline art) | none: no timeout, no abort, the modal awaited it with no cancel, and Skip only skipped the animation after it |
| One Piece play-money pack | set list plus the first 8 sets' cards in parallel (9 requests) on a cold 15-minute cache                                 | on the seed's 4 sets: 330 + 348,716 + 49,611 + 171 + 171 = 398,999 bytes                                                                              | none                                                                                                          |

The old server also rebuilt the pool for every one of those requests: a stratified random query over
the card and price tables, then PSA 10 lookups in batches of 400 ids. Its time is not measured here.

## After

| Step                         | Requests                                       | Bytes down                  | Time                                                                                              |
| ---------------------------- | ---------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------- |
| Pack shop load               | 1 `GET /api/packs/tiered?game=…`               | 12,387                      | 30 ms                                                                                             |
| One rip                      | 1 `POST /api/packs/tiered/draw` (114 bytes up) | 2,933 to 3,012              | 8 to 31 ms through the dev proxy; 20 direct draws: median 1.8 ms, max 34.4 ms, median 3,002 bytes |
| Retry of the same draw       | 1, same `drawId`                               | same pull, `replayed: true` | 3 ms                                                                                              |
| One Piece set simulator load | set list + the selected set                    | 330 + 348,716               | 50 + 167 ms                                                                                       |
| One Piece pack               | 0                                              | 0                           | 216 to 418 ms to the dialog                                                                       |
| One Piece case, 12 boxes     | 0 to 2 (DON!! lists, first time only)          | 0 to 342                    | 179 to 182 ms to the dialog                                                                       |

Time from pressing "Rip it open" to the result on screen: 5.1 to 5.4 s with the full
animation, 0.1 to 0.2 s with Skip, 0.16 to 0.31 s with reduced motion.

## The stall

| Case                           | What happened                                                                                                                                                                                                               |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server holds the draw 6 s      | "Opening pack…" with Skip animation and Cancel from the first frame; "taking longer than usual" after 2.5 s; Skip pressed while waiting, result shown the moment the answer arrived (2.8 s later), no reveal to sit through |
| Cancel while waiting           | request aborted (`net::ERR_ABORTED`), back at the pack                                                                                                                                                                      |
| Server never answers           | gives up at 10.45 to 10.48 s with "The pack service did not answer in time"; Try again sent the same `drawId` and showed the result                                                                                         |
| Art lookup hangs on the server | the draw answers without art after 800 ms (jest, fake timers) instead of waiting on the set catalog                                                                                                                         |

## Game labelling

- `/open` with Pokémon selected: the page says the simulator is One Piece only and offers the
  switch; no simulator controls, no One Piece catalog request.
- Command palette, "pack": Pokémon lists only "Pokémon play-money packs"; One Piece lists
  "One Piece play-money packs" and "One Piece set simulator".

Screenshots: .isolated/shots/packs/.
