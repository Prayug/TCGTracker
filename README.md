# TCGTracker

<div align="center">

**Track Pokemon & One Piece TCG collections, prices, and investment signals — in one place.**

[Live Demo](https://tcgtracker-pearl.vercel.app) · [Report Bug](https://github.com/Prayug/TCGTracker/issues) · [Request Feature](https://github.com/Prayug/TCGTracker/issues)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=white)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Node](https://img.shields.io/badge/Node-20+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

<br />

<img src="docs/assets/demo.gif" alt="TCGTracker demo — home, browse, insights, packs, and sets" width="960" />

</div>

---

## Overview

TCGTracker is a full-stack app for collectors and investors. Browse 50k+ cards, log a vault, watch prices, run AI market insights, open simulated packs, and scan cards from photos.

Supports **Pokemon** and **One Piece** via an in-app game switcher.

| | |
|:---:|:---:|
| <img src="docs/assets/browse-cards.jpg" alt="Browse Charizard results" width="480" /> | <img src="docs/assets/market-insights.jpg" alt="AI market insights" width="480" /> |
| **Browse & filter** marketplace listings | **AI insights** — buy / recovery / risk signals |

---

## Features

### Collection
- **Browse** — search by name/set/rarity with undervalued, population, and return filters
- **Vault** — one lot per acquisition, with the exact finish and what you paid (an unknown cost stays unknown, never $0). A ledger with sales and undo, a visual shelf, CSV import and export that round-trip, and a dated portfolio history
- **Sets** — generation-grouped set tracker; completion and cost to complete follow the scope you choose (base set, master set, reverse holos), and the scope lives in the URL
- **Binders** — page-style collection views for organizing owned cards
- **Wishlist** — save cards and sets you want next
- **Decision journal** — write down why you bought, passed or sold, frozen against that day's market, and see later what happened

### Market
- **Card research** — the exact print and its family of finishes, an observed price history that marks its gaps, and a check of a seller's price against the basis after fees
- **Market replay** — step through a card's market from a past day, with no hindsight in what is shown
- **Price tracker** — personal watchlists, 7-day movers, and price alerts that fire once per real crossing
- **Market insights** — AI predictions (7d → 1yr), recovery/momentum/overheat categories, return calibration, backtests, and Groq-powered explanations

### Tools
- **Card show mode** — a table for buying at a card show: a budget, an offer share, the pile in front of you (an unknown price is never counted as $0), an offline queue, and a read-only offer link for the seller
- **Pack shop** — tiered simulated rips with boosted mode and cinematic 3D open (React Three Fiber)
- **Card scanner** — camera / upload recognition via a Python OCR backend
- **Phone capture** — QR-linked mobile capture sessions for scanner and grading workflows
- **Grading** — photo-based condition estimates with sub-scores and history; a sub-score the photos cannot support is withheld with its reason

### Product polish
- Dark / light themes · command palette (`Ctrl/Cmd+K`) · responsive layout · JWT auth

<p align="center">
  <img src="docs/assets/preview-collage.jpg" alt="Browse and Market Insights side by side" width="920" />
</p>

<details>
<summary><strong>More screenshots</strong></summary>

<br />

| Home | Sets |
|:---:|:---:|
| <img src="docs/assets/hero-home.jpg" alt="Home" width="420" /> | <img src="docs/assets/sets.jpg" alt="Sets" width="420" /> |

| Pack shop | Price tracker |
|:---:|:---:|
| <img src="docs/assets/packs.jpg" alt="Packs" width="420" /> | <img src="docs/assets/prices.jpg" alt="Prices" width="420" /> |

| Vault | Scanner |
|:---:|:---:|
| <img src="docs/assets/vault.jpg" alt="Vault" width="420" /> | <img src="docs/assets/scanner.jpg" alt="Scanner" width="420" /> |

</details>

---

## Tech stack

| Layer | Stack |
| --- | --- |
| Frontend | React 18, TypeScript, Vite, Tailwind, Framer Motion, Recharts, React Three Fiber |
| Backend | Node 20, Express, SQLite, JWT, Zod, Winston, Swagger |
| Scanner | Python, Flask, EasyOCR / pokemon-card-recognizer |
| Ops | Docker Compose, GitHub Actions, Vercel (frontend) |

```
TCGTracker/
├── src/                    # React frontend
│   ├── features/
│   │   ├── cards/          # Browse
│   │   ├── market/         # Price tracker
│   │   ├── market-insights/# AI predictions
│   │   ├── vault/          # Collection
│   │   ├── sets/           # Set tracker
│   │   ├── packs/          # Pack simulator + 3D rip
│   │   └── scanner/        # Card scanner UI
│   ├── components/         # Shared layout & UI
│   └── services/           # API clients
├── backend/                # Express API + SQLite price DB
├── card-scanner-backend/   # Flask card recognition service
└── docs/assets/            # README screenshots & demo
```

---

## Quick start

### Prerequisites

- Node.js **20+** and npm **10+**
- Python **3.8+** (optional — only for the card scanner)
- Docker (optional)

### 1. Clone & install

```bash
git clone https://github.com/Prayug/TCGTracker.git
cd TCGTracker
npm install
cd backend && npm install && cd ..
```

### 2. Environment

```bash
cp .env.example .env
cp backend/.env.example backend/.env
```

Generate a JWT secret and put it in `backend/.env`:

```bash
openssl rand -hex 32
```

For local frontend-only work against a remote API, set in `.env`:

```env
# VITE_API_URL=https://your-backend.example.com
```

Otherwise the Vite dev server proxies `/api/*` to the local backend (`http://localhost:3001`).

### 3. Run

**Frontend + Node API** (recommended):

```bash
npm run dev:full
```

Or separately:

```bash
# Terminal 1 — API
cd backend && npm run dev

# Terminal 2 — UI
npm run dev
```

**Optional — card scanner:**

```bash
cd card-scanner-backend
python3 -m venv venv
source venv/bin/activate   # Windows: venv\Scripts\activate
pip install -r requirements.txt
python app.py              # http://localhost:5001
```

| Service | URL |
| --- | --- |
| Frontend | http://localhost:5173 |
| Backend API | http://localhost:3001 |
| API docs (Swagger) | http://localhost:3001/api-docs |
| Card scanner | http://localhost:5001 |

More scanner detail: [`card-scanner-backend/README.md`](./card-scanner-backend/README.md)

---

## Docker

```bash
docker-compose up -d
docker-compose logs -f
docker-compose down
```

---

## Scripts

```bash
npm run dev          # Vite frontend
npm run dev:full     # Frontend + backend together
npm run build        # Production frontend build
npm run lint         # ESLint
npm run format       # Prettier
npm run type-check   # tsc --noEmit
npm test             # Vitest
```

Backend:

```bash
cd backend
npm run dev
npm test
npm run build
```

### Working without touching anything live

```bash
npm run build:shared                          # shared package, needed by the backend
(cd backend && npx ts-node --transpile-only src/scripts/buildSeedDb.ts)   # synthetic seed in .isolated/seed/
scripts/isolated-api.sh dev 4101 "$PWD/.isolated/seed/tcg-seed.db"   # private copy: jobs off, mail to a local sink, outbound network blocked
VITE_API_URL=http://127.0.0.1:4101 npm run dev
npm run e2e                                   # browser stories on a production build and an isolated API
npm run verify                                # every check in one run, with a summary table
node scripts/gallery.mjs --base http://127.0.0.1:5173 --out .isolated/shots/after   # screenshots of every route
```

`scripts/isolated-api.sh NAME PORT [snapshot|empty|/path/to.db]` refuses port
3001 and the live database, and keeps its copy under `.isolated/` (ignored by
Git). The synthetic seed
(`backend/src/scripts/buildSeedDb.ts`) uses real card numbering and invented
prices. Work in progress, acceptance results and the design direction are in
[`docs/moonshot/PROGRESS.md`](./docs/moonshot/PROGRESS.md),
[`docs/moonshot/ACCEPTANCE.md`](./docs/moonshot/ACCEPTANCE.md) and
[`docs/design/collectors-exchange.md`](./docs/design/collectors-exchange.md).

---

## API snapshot

Interactive docs: `http://localhost:3001/api-docs`

| Area | Examples |
| --- | --- |
| Auth | `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` |
| Alerts | `GET/POST /api/alerts`, `PUT /api/alerts/:id/toggle` |
| Cards | `GET /api/cards/search`, `GET /api/cards/sets`, `GET /api/prices/:cardId` |
| Insights | Market prediction / backtest endpoints used by `/market-insights` |
| Cloud backup | `POST /api/cloud-backup`, `GET /api/cloud-backup/status` (when enabled) |

Protected routes expect:

```http
Authorization: Bearer <jwt>
```

---

## Deploy

- **Frontend** — [Vercel](https://vercel.com) (this repo includes `vercel.json`; live: [tcgtracker-pearl.vercel.app](https://tcgtracker-pearl.vercel.app))
- **Backend** — Railway, Render, Fly.io, or any Node host with persistent disk for SQLite

Production env highlights:

```env
# Frontend
VITE_API_URL=https://api.yourdomain.com

# Backend
NODE_ENV=production
JWT_SECRET=<min-32-char-secret>
CORS_ORIGIN=https://yourdomain.com
CLOUD_SYNC_ENABLED=true   # optional Supabase DB backups
```

---

## Contributing

1. Fork the repo
2. Create a branch: `git checkout -b feature/my-change`
3. Commit & push
4. Open a pull request

Please add tests for new logic and keep lint/format clean (`npm run lint`, `npm run format`).

---

## License

MIT — see [LICENSE](LICENSE).

## Author

**Prayug Sigdel**  
GitHub: [@Prayug](https://github.com/Prayug)

## Acknowledgments

- [pokemontcg.io](https://pokemontcg.io/) — card metadata & images
- [TCGCSV](https://tcgcsv.com/) — marketplace pricing
- Open-source libraries powering the UI, API, and scanner
