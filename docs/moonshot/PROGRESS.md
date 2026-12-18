# Moonshot build — progress

Small working log for the long autonomous build. Refreshed at each checkpoint.

## Baseline

- Branch `moonshot/collectors-annual`, worktree `.claude/worktrees/moonshot`, based on `origin/main` at `dbfabf3e` (the reviewed commit). No upstream is set; nothing is pushed.
- The owner's main checkout (`main` at `8e4b6866`, behind `origin/main` by 19) carries uncommitted deal-watcher edits and runs the live backend on port 3001 with two tunnels. It is not touched.
- Window: Fri Dec 18 2026, started 02:07 PT, ends 13:00 PT. Integration reserve starts about 11:20 PT.
- Baseline checks on the untouched branch (all pass): `tsc -b`, eslint (0 errors, 62 warnings), prettier, vitest 277 tests / 48 files, `vite build` (index chunk 700 kB / 221 kB gzip, charts 534 kB, pack scene 906 kB), backend eslint, jest 443 tests / 60 suites, backend `tsc`.

## Local environment

| Thing                                                                                     | Where                                                           |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Sanitized snapshot of the live DB (read-only, 22 GB, personal tables emptied)             | `.isolated/snapshot/tcg-prices.db`                              |
| Shared isolated API (snapshot clone, jobs off, outbound blocked except api.pokemontcg.io) | `http://127.0.0.1:4101`, `scripts/isolated-api.sh shared 4101`  |
| Dev frontend against it                                                                   | `http://127.0.0.1:5183`                                         |
| Screenshots                                                                               | `node scripts/shot.mjs <url> <out.png>` into `.isolated/shots/` |
| The brief                                                                                 | `.isolated/brief/brief.txt`                                     |

Snapshot method: APFS clone of `tcg-prices.db` and its `-wal` taken back to back; the WAL header salts were identical before and after, so the WAL was not reset in the window and the pair is a consistent point in time. The WAL was then folded into the copy and personal tables (users, collections, lots, grading results, deal-watch state) were deleted from the copy with `secure_delete`.

## First reproductions (local, snapshot data)

- Home 7d movers: "No market movement data right now" although prices run to 2026-12-18. Reproduced locally, so it is not only a tunnel outage.

## Checkpoints

1. Isolated backend mode, per-area migration modules, launcher, screenshot helper, dev composition harness.

## Next executable task

Wave 1 workflows (core contracts, market and catalog fixes, research and vision, design direction).
