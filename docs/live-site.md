# Keeping the live site online

The site on Vercel sends every `/api` request through a Cloudflare tunnel to the
backend on the Mac. All three must be up: the Mac awake, the backend on port
3001, and the tunnel address in `vercel.json`.

## Start

1. Start the backend and leave its terminal open: `cd backend && npm run dev`.
   Run only one. After a restart, searches can time out while SQLite works
   through its write-ahead log.
2. The tunnel runs by itself (LaunchAgent `com.tcgtracker.api-tunnel`). There is
   no need to run `cloudflared` by hand.

## Checking it

`scripts/smoke.sh https://tcgtracker-pearl.vercel.app --site` makes read-only
requests through the site and exits non-zero if anything required fails. For
uptime monitors use `/api/ops/livez` (the process answers) and
`/api/ops/readyz` (the database answers and the schema is current). Both do no
work. Do not point a monitor at `/health` or `/api/health`: outside isolated
mode they can start a price recovery.

## Photo recognition (vision service)

The API calls the vision service (`card-scanner-backend`) for photo
recognition and grading; browsers never contact it. The API reads its address
from `CARD_SCANNER_URL` in `backend/.env`:

```
CARD_SCANNER_URL=http://127.0.0.1:5001
```

Without it, the API looks for the service on its own machine at
`http://127.0.0.1:5001`, which is right for the Mac setup with both running.
A hosted API, or an API on a different machine from the vision service, must
set it to an address that machine can reach; otherwise the scanner and grading
pages say photo recognition is offline. An isolated dev/test API never guesses
an address: without the variable, recognition is reported as not configured.
Restart the API after changing it.

## When the live site cannot load cards

1. Get the tunnel's current address: `curl http://127.0.0.1:20241/quicktunnel`
   (the port can differ if several tunnels are running).
2. If it differs from the `/api` destination in `vercel.json`, put the new
   address there and merge it to `main`. Vercel deploys `main`.

`scripts/api-tunnel.sh fix` automates this, but it restarts the tunnel, which
changes the address, and deploys whatever is in the local checkout. Pull `main`
first.

## Making the address permanent

The free quick tunnel gets a new address each time it restarts. A named tunnel
keeps one address but needs a Cloudflare account and a domain managed there. See
`backend/scripts/setup-cloudflare-tunnel.sh --named`.

The `/api/:path*` destination in `vercel.json` is the only place the site
names the API's address, so moving to a stable origin is that one line.
`docs/moonshot/OPERATIONS.md` covers the stable-origin options, the job
worker, last-known-good snapshots, backups, restore checks and rollback.
