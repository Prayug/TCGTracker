# Operations and rollback

How TCGTracker runs today, how to check it, back it up, restore it and roll it
back. Everything marked **owner** needs the owner's deployment access, data or
consent; nothing in this branch has been deployed or activated. The commands
were run on the synthetic seed database in isolated mode; none of them has been
run against the live site, its database or a real market snapshot.

## 1. Topology as it is today

```
browser ──> Vercel (static site, built from main)
              ├─ /api/*                 rewrite ──> Cloudflare quick tunnel ──> owner's Mac :3001 (Express API)
              ├─ /images/pokemontcg/*   rewrite ──> images.pokemontcg.io
              └─ everything else        index.html (single-page app)

owner's Mac: Express API + SQLite file in WAL mode + scheduled jobs in the same process
             vision service (card-scanner-backend, Flask) on :5001, called only by the API
```

- The frontend calls the API on its own origin (`/api/...`); `VITE_API_URL` is empty in production. The **only** place that names the API's address is the `/api/:path*` rewrite destination in `vercel.json`. Changing the origin is a one-line configuration change there, merged to `main` (**owner**: Vercel deploys `main`). No code changes.
- `vercel.json` turns off Vercel deployments for `moonshot/*` branches. Keep that rule: this branch must never deploy by accident.
- Scheduled jobs run inside the API process unless `TCG_JOBS_ROLE` says otherwise (section 6).
- The API finds the vision service through `CARD_SCANNER_URL` (see `docs/live-site.md`). The browser never contacts it.

## 2. Failure modes

| What you see                                                    | Why                                                                                                                           | What to do                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Every page loads but no cards, prices or sign-in                | The quick tunnel restarted and got a new address; `vercel.json` still points at the old one                                   | Short term: `docs/live-site.md`. Lasting fix: a stable origin (section 3)                       |
| Same, and the tunnel address is current                         | Mac asleep, backend not running, or two backends fighting over port 3001                                                      | `lsof -iTCP:3001 -sTCP:LISTEN` on the Mac; stop the stale process by its PID; start one backend |
| API does not answer for a while after a restart                 | The server only starts listening after SQLite has opened the file (replaying its write-ahead log) and every migration has run | Wait; watch `/api/ops/livez`. Do not restart again: that starts the replay over                 |
| API answers but `/api/ops/readyz` says `not_ready`              | The database did not answer within 2 s (busy, or still recovering) or a migration is missing                                  | Check the `checks` array in the response. Do not raise timeouts                                 |
| Slow pages around 01:30–04:00 Eastern, or for hours after 02:30 | Nightly ingest, forecasts and the graded refresh (up to six hours) share the event loop with requests                         | Run jobs in a worker: `TCG_JOBS_ROLE=serve` for the API plus the worker (section 6)             |
| A job ran twice                                                 | Two processes scheduled it                                                                                                    | Fixed by leases: a second scheduler records a `skipped` row instead of running it               |
| Monitor traffic starts work                                     | `/health` and `/api/health` call the stale-price recovery outside isolated mode                                               | Point monitors only at `/api/ops/livez` and `/api/ops/readyz`, which never start work           |
| Scanner and grading say photo recognition is offline            | `CARD_SCANNER_URL` unset on a hosted API (it then looks at 127.0.0.1:5001 on its own host) or the vision service is down      | Set `CARD_SCANNER_URL` on the API host; check the vision service's `/health`                    |
| Guest pages empty during an outage                              | No last-known-good snapshot published, or it expired                                                                          | Section 5                                                                                       |

## 3. Stable origin

The rotating quick-tunnel address is the main cause of outages. Two ways to end it; both need **owner** accounts:

1. **No new spend (keep the Mac).** A named Cloudflare tunnel keeps one hostname across restarts. It needs a free Cloudflare account and a domain whose DNS Cloudflare manages (`backend/scripts/setup-cloudflare-tunnel.sh --named`; **owner**, not run here). Put that hostname in the `vercel.json` rewrite once. If no such domain exists, keep the quick tunnel and follow `docs/live-site.md` when it rotates; the last-known-good snapshot keeps guest pages useful meanwhile.
2. **Persistent host.** One small VM with a persistent local disk running `docker-compose.yml` (section 4), with a fixed hostname and TLS in front. Point the `vercel.json` rewrite at it, or serve the whole site from the VM.

Either way, after changing the destination: run `scripts/smoke.sh https://<site> --site` and keep the previous destination in the commit message so it can be put back (section 9).

## 4. Deployment proposal: one persistent SQLite host

`docker-compose.yml` describes it; it is a proposal, not active anywhere.

- `frontend`: nginx serving the built site and proxying `/api/` to the API on the private network (`nginx.conf`). Plain HTTP inside the network; TLS is terminated in front by the host's proxy or a named tunnel. The camera is allowed on the site's own origin (capture and scanner need it).
- `backend`: the API with `TCG_JOBS_ROLE=serve`, `CARD_SCANNER_URL=http://card-scanner:5001`, the database on the `backend-data` volume. Its health check is `/api/ops/readyz` with a two-minute start period for write-ahead log replay.
- `worker`: same image, `node dist/ops/worker.js`, same volume. Starts after the API is healthy, so only one process migrates at a time.
- `card-scanner`: the optional vision service; drop it and unset `CARD_SCANNER_URL` to run without photo recognition.

SQLite must live on the VM's local disk, never on a network file system: the API and the worker share it through SQLite's own locking.

Verified here: `docker compose config` parses the file, and the probes, smoke check and snapshot route were exercised on an isolated API. **Not verified:** building or running the images (no Docker daemon on this machine), nginx itself, TLS, a real host. `backend/Dockerfile`'s own health check still calls `/health`; the compose file overrides it.

## 5. Last-known-good public snapshots

Compact, versioned files that keep guest pages useful when the API is unreachable.

```
cd backend
npx ts-node --transpile-only src/services/publicSnapshot/cli.ts --db <database file> --out <directory> [--ttl-hours 72]
```

- Opens the database read-only and writes `manifest.json` plus one file per scope, named with its content hash: `home`, `sets.<game>`, `lookup.<game>` (Pokémon English, Pokémon Japanese, One Piece) and `market.cohorts`. The previous generation stays readable; the one before it is removed.
- The manifest carries the format version, generation time, source time (newest data used), expiry (default 72 hours), and per scope its file, byte size, SHA-256, row count, coverage (`complete`, `partial`, or `empty` for a real zero) and redistribution class. Source tables missing from the database are listed under `excluded`, never reported as zero.
- **What it never contains:** holdings, lots, accounts, listings, private images, secrets, or per-card prices. There is no recorded permission to republish per-product prices, so those stay in each browser's local cache only. Included: catalog facts (ids, names, sets, numbers, rarity, the publisher's image link) and derived aggregates (cohort counts and medians, with small cohorts withheld).
- Serving: set `TCG_PUBLIC_SNAPSHOT_DIR=<directory>` on the API to serve the files at `/api/ops/snapshot/<file>` (manifest revalidated every minute, hashed files cached as immutable), or publish the directory on any static host so it outlives the API (**owner**: where to publish).
- On the seed database: 8 scopes, about 0.5 MB, generated in seconds.
- Reading them in the browser: `readLastKnownGood(scope)` in `src/services/lastKnownGood` returns either a dated stale copy (data, source time, generation time, expiry, coverage, age) or `unavailable` with a reason (`not-published`, `unreachable`, `invalid-manifest`, `expired`, `unknown-scope`, `corrupt-scope`, `unverifiable`). It checks the format, version, manifest hash, expiry and each file's SHA-256 before returning anything. It reads from `VITE_LAST_KNOWN_GOOD_URL` when the site is built with one (a static location that outlives the API; **owner**: set it in the Vercel project), otherwise from the API's `/api/ops/snapshot`, which is down whenever the API is. No screen calls it yet; each screen that adopts it shows the copy with its date and a way to retry the live data.

## 6. Jobs, leases and the ledger

Every scheduled job runs through the job runner (`backend/src/ops`): one ledger row per attempt in `job_runs` (start, end, status, rows seen, changed, rejected and skipped, error, checkpoint), a lease in `job_leases` so two processes never run the same job, retries with doubling backoff where the job is safe to retry, cancel at the next step boundary, resume from the last finished step after a crash, catch-up of missed runs, and wall-clock schedules in America/New_York that fire once on daylight-saving nights. Unknown counts stay empty, never zero. Opening a page never starts a job.

| Job                        | Eastern time                          | Late after a restart             |
| -------------------------- | ------------------------------------- | -------------------------------- |
| catalog-sync               | 01:30                                 | once, up to 12 h late            |
| onepiece-sync              | 01:45                                 | once, up to 12 h late            |
| daily-price-update         | 02:00                                 | once, up to 12 h late            |
| graded-refresh (up to 6 h) | 02:30                                 | never late; the miss is recorded |
| predictions                | 03:00                                 | once, up to 12 h late            |
| quality-and-retention      | 03:30                                 | once, up to 12 h late            |
| signal-scrape              | 04:00, every 6 h at :30, Sunday 05:00 | never late                       |
| price-catch-up             | every 10 min, and 16:00               | never late                       |
| graded-history-catch-up    | every 6 h, 12:00, 18:00               | never late                       |

- `TCG_JOBS_ROLE=all` (default) schedules in the API process; `serve` makes the API serve only; run `node dist/ops/worker.js` beside it for the jobs. Known gaps with `serve`: the API still runs its start-up tasks (stale run cleanup, set codes, an image backfill 15 s after start), and `/health` and `/api/health` still start a price recovery directly, outside the ledger and the lease. Until that is removed, keep monitors on `/api/ops/livez` and `/api/ops/readyz`.
- `node dist/ops/worker.js ledger 30` prints the last runs; `node dist/ops/worker.js cancel <run id>` asks a run to stop. Signed-in admins can read `GET /api/ops/jobs` and post `/api/ops/jobs/runs/<id>/cancel`.
- Notifications (alert delivery, the deal watcher's email) only leave the process on real time: a simulated clock, `TCG_FAKE_NOW`, `TCG_TEST_SEED` or `NODE_ENV=test` holds them back and marks the run.
- Isolated mode (`TCG_ISOLATED=1`) keeps every job and start-up task off, in the API and in the worker.
- Retention: the nightly policy keeps every prediction run (the original forecast decisions), never prunes price history, and deletes data-quality check rows older than 90 days. Pruning prediction runs or price history needs an explicit option in code; the 400-day price floor is a floor, not permission.

## 7. Probes and the smoke check

- `GET /api/ops/livez`: the process answers HTTP. No database access.
- `GET /api/ops/readyz`: 200 when the database answers within 2 s and every migration the code expects is applied; 503 with the failing check otherwise. Neither probe writes anything or starts work.
- `scripts/smoke.sh BASE_URL [--site]`: read-only checks of both probes, `/api/health`, sets, search and price freshness, plus the snapshot manifest when configured. Exits 1 if any required check fails. `--site` also checks the page shell, for a site origin.

```
scripts/smoke.sh http://127.0.0.1:4101            # isolated API on the seed: all required checks pass
scripts/smoke.sh https://<site> --site            # the live site, read-only (owner's call when to run it)
```

## 8. Storage and backups

- `node scripts/storage-report.mjs <database> [--dir backups=<path> --dir captures=<path> --dir logs=<path>]` reports bytes per table and index, the write-ahead log, free pages, extra directories and free disk space. `--duplicates` adds the bytes in large text columns that repeat an identical value in another row (repeated JSON, repeated `data:` images). Read-only.
- On the seed (32 MB), price history and canonical price history with their indexes take about three quarters of the file. No profile of the real database was taken here (**owner** data).
- No cleanup ships. Raw price history, lots and forecast decisions are kept; reclaiming space should come from compression, archives and deduplication, each measured with a dry run first. `estimateRetention()` in `backend/src/services/retentionService.ts` is that dry run for the existing policies: it counts what an opted-in prune would delete (prediction runs beyond the newest N, price history beyond the 400-day floor) and deletes nothing.
- `scripts/restore-check.sh <database> [<work dir>]` is the backup and restore test: it checks free space, takes a consistent copy with `VACUUM INTO` from a read-only connection (unlike copying the file, this includes what is still in the write-ahead log), writes its SHA-256, restores it into a scratch directory, verifies the checksum, runs `PRAGMA integrity_check` and compares every table's row count and the applied migrations. On the seed: 73 tables, 128,273 rows, passed in about a second.
- Never copy only the `.db` file of a running database: committed rows can still be in the `-wal` file.

## 9. Rollback

Roll back the smallest thing that fixes the problem, in this order.

1. **Site (frontend).** In the Vercel dashboard, promote the previous production deployment (Instant Rollback) (**owner**). Or revert the merge commit on `main` with `git revert` and let Vercel deploy it. Never force-push.
2. **API origin.** Put the previous `/api/:path*` destination back in `vercel.json` (it is in the history of that file), merge to `main` (**owner**), then `scripts/smoke.sh https://<site> --site`.
3. **API code (owner).** On the host: stop the API (and the worker) by PID, check out the previous release in the deployment checkout, `npm ci && npm run build` in `backend/`, start it, run the smoke check. Migrations are written to be additive and never drop user data, so the previous code normally runs on the newer schema; if a release reshaped a table the previous code reads, restore data as well (step 5). Do not run `down` migrations on production data.
4. **Jobs only.** Set `TCG_JOBS_ROLE=serve` and stop the worker to stop all scheduled work without taking the site down. Cancel one run with `worker.js cancel <id>`.
5. **Data (last resort, owner consent).** Stop the API and the worker. Move the current database and its `-wal`/`-shm` files aside; do not delete them. Restore the last backup that passed `scripts/restore-check.sh`, compare its SHA-256 with the `.sha256` written beside it, start the API, wait for `/api/ops/readyz`, run the smoke check. Anything written after that backup is only in the files you moved aside.

## 10. Needs the owner

- Vercel: merging to `main`, promoting or rolling back deployments, changing the `/api` destination.
- Cloudflare: a named tunnel and a domain for a stable origin, or a VM and DNS for the persistent host.
- The live Mac: restarting the backend, moving it to `TCG_JOBS_ROLE=serve` plus a worker, setting `CARD_SCANNER_URL`, `TCG_PUBLIC_SNAPSHOT_DIR`.
- Data: a storage profile and a restore check of the real database, generating and publishing the first real snapshot, and any decision to archive or prune.
