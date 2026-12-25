# Task: keep other writers out of an open transaction

Status: not started. Split out of the Card Show Mode concurrency fixes because it changes how every service writes.

## The problem

The API opens one SQLite connection (`backend/src/db/database.ts`) and every service shares it. A transaction belongs to the connection, not to the code that opened it. While one service is between `BEGIN` and `COMMIT`, a statement any other request runs joins that transaction. If the transaction then rolls back, the other request's write is undone after it was answered 200.

Two things follow:

1. **Lost writes.** A purchase row, a decline or an undo recorded by Card Show Mode during another service's transaction disappears if that transaction hits a write fault (disk full, I/O error, a failed constraint). It is not specific to Card Show Mode: any single-statement write is exposed.
2. **Refused syncs.** `BEGIN` inside an open transaction fails with "cannot start a transaction within a transaction". The vault's `begin()` waits and retries. `WatchlistService.replaceForUser` does not, so a wishlist sync that lands during a vault flush answers 500.

## Who holds transactions on the shared connection

| Where                                                              | Kept apart from                           |
| ------------------------------------------------------------------ | ----------------------------------------- |
| `portfolioService.ts` `flush`                                      | other vault work (`locked`)               |
| `watchlistService.ts` `replaceForUser`                             | other watchlist writes (`exclusive`)      |
| `dataFetcher.ts`, `onePieceSync.ts`, `catalogSync.ts`              | mostly each other (`withDbJobLock`)       |
| `tcgcsvPokemon.ts` (run by `dataFetcher.ts` and a backfill script) | no lock of its own                        |
| `soldGuideHistory.ts`                                              | run only by scripts, in their own process |

These queues do not know about each other, and none of them holds back a plain `runDb` from another service. The batch jobs matter most: they can hold a transaction far longer than a vault flush does.

## Options

**A. One write queue per database.** Every write goes through a shared `withWriteLock(db, work)`; a multi-statement transaction holds it from `BEGIN` to `COMMIT`.

- Good: no new connections, works with the tests' in-memory databases.
- Bad: only as good as its coverage. One direct `db.run` left behind keeps the fault. A long batch transaction makes every collector's save wait. Nested use deadlocks, so work already inside the lock needs to say so.

**B. A connection of its own for each transactional writer.** WAL mode lets readers carry on while one writer works, and SQLite makes the writers wait for each other.

- Good: isolation is enforced by SQLite, so the untouched single-statement writers become safe at once.
- Bad: every connection needs the main one's `busy_timeout` (30 s today), and long batch transactions must be cut into short ones or saves will time out. `:memory:` gives each connection its own database, so the tests need a temporary file. Each connection needs the same pragmas (`foreign_keys` in particular).

## Recommendation

B, in this order. Each step can ship alone.

1. A `withTransaction(work)` helper that runs `work` on a dedicated writer connection, one transaction at a time, with `BEGIN IMMEDIATE`, `busy_timeout` and the main connection's pragmas. When the database is `:memory:` it falls back to the shared connection and today's behaviour.
2. Move `replaceForUser` onto it. It is small, and it also fixes the refused sync.
3. Move the vault's `flush`. Its reads happen on the shared connection before the flush, and it already re-checks the account version inside the transaction, so that check keeps working across connections.
4. Move the batch jobs, committing in chunks.
5. Add a lint rule or a test that fails on `BEGIN` anywhere else in `backend/src/services`.

If step 2 has to wait, retrying `BEGIN IMMEDIATE` in `replaceForUser` the way the vault's `begin()` does stops the 500s. It does nothing for the lost writes.

## Done looks like

- A test that opens a vault flush, runs a Card Show Mode decline inside it, makes the flush fail, and finds the decline still stored. It must use a file database and fail before the change.
- The same for `replaceForUser`, and a wishlist sync that lands during a vault flush answers 200.
- The latency of a save during a nightly ingest is measured before and after.
