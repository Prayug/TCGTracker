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
