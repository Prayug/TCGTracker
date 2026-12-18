# Price reconciliation on the synthetic seed

Every Browse (and One Piece search) result carries the price, finish and trace reference of the quote it shows. This checks, print by print, that the list price equals the card research headline from `GET /api/quotes/card/:id` for the same print and finish, trace reference included. The data is the small synthetic seed (`backend/src/scripts/buildSeedDb.ts`), not the live market; it has not been re-run on the sanitized snapshot, which stays on the owner's Mac.

Reproduce: build the seed, start `scripts/isolated-api.sh e2efinal 4190 $PWD/.isolated/seed/tcg-seed.db`, then `python3 -I scripts/reconcile-prices.py http://127.0.0.1:4190 60`. Run on Fri Dec 18 2026 at 18:25 UTC.

Compared 60 priced Browse results (of 60 returned). 60 match the research headline in price and trace reference.

| Card        | Name          | Finish   | Browse list price | Research headline | Observed   | Result |
| ----------- | ------------- | -------- | ----------------- | ----------------- | ---------- | ------ |
| `swsh7-215` | Umbreon VMAX  | holofoil | $1,482.00         | $1,482.00         | 2026-12-18 | match  |
| `swsh7-218` | Rayquaza VMAX | holofoil | $742.00           | $742.00           | 2026-12-18 | match  |
| `base1-4`   | Charizard     | holofoil | $486.00           | $486.00           | 2026-12-18 | match  |
| `swsh7-212` | Sylveon VMAX  | holofoil | $356.00           | $356.00           | 2026-12-18 | match  |
| `swsh7-205` | Leafeon VMAX  | holofoil | $318.00           | $318.00           | 2026-12-18 | match  |
| `swsh7-209` | Glaceon VMAX  | holofoil | $274.00           | $274.00           | 2026-12-18 | match  |
| `swsh7-194` | Rayquaza V    | holofoil | $262.00           | $262.00           | 2026-12-18 | match  |
| `base1-2`   | Blastoise     | holofoil | $188.00           | $188.00           | 2026-12-18 | match  |
| `swsh7-189` | Umbreon V     | holofoil | $148.00           | $148.00           | 2026-12-18 | match  |
| `base1-15`  | Venusaur      | holofoil | $142.00           | $142.00           | 2026-12-18 | match  |
| `swsh7-192` | Medicham V    | holofoil | $67.37            | $67.37            | 2026-12-18 | match  |
| `swsh7-198` | Gyarados V    | holofoil | $67.18            | $67.18            | 2026-12-18 | match  |
| `swsh7-170` | Gyarados V    | holofoil | $63.98            | $63.98            | 2026-12-18 | match  |
| `swsh7-168` | Pinsir V      | holofoil | $63.93            | $63.93            | 2026-12-18 | match  |
| `swsh7-190` | Jolteon V     | holofoil | $63.48            | $63.48            | 2026-12-18 | match  |
| `base1-1`   | Alakazam      | holofoil | $62.00            | $62.00            | 2026-12-18 | match  |
| `swsh7-177` | Swablu V      | holofoil | $61.45            | $61.45            | 2026-12-18 | match  |
| `swsh7-203` | Rayquaza V    | holofoil | $59.26            | $59.26            | 2026-12-18 | match  |
| `swsh7-211` | Garbodor VMAX | holofoil | $59.20            | $59.20            | 2026-12-18 | match  |
| `swsh7-216` | Medicham VMAX | holofoil | $58.56            | $58.56            | 2026-12-18 | match  |
| `swsh7-182` | Sylveon V     | holofoil | $57.31            | $57.31            | 2026-12-18 | match  |
| `swsh7-202` | Umbreon V     | holofoil | $54.96            | $54.96            | 2026-12-18 | match  |
| `swsh7-180` | Suicune V     | holofoil | $54.55            | $54.55            | 2026-12-18 | match  |
| `swsh7-186` | Smeargle V    | holofoil | $54.28            | $54.28            | 2026-12-18 | match  |
| `swsh7-196` | Pinsir V      | holofoil | $54.03            | $54.03            | 2026-12-18 | match  |

35 more rows not shown; mismatches among them: 0.

One Piece: compared 14 priced search results (of 14). 14 match the research headline in price and trace reference.

| Catalog id                                      | Name                      | Search list price | Research headline | Result |
| ----------------------------------------------- | ------------------------- | ----------------- | ----------------- | ------ |
| `OP-05::OP05-033::Monkey.D.Luffy`               | Monkey.D.Luffy            | $0.09             | $0.09             | match  |
| `OP-05::OP05-066::Monkey.D.Luffy`               | Monkey.D.Luffy            | $0.39             | $0.39             | match  |
| `OP-05::OP05-099::Monkey.D.Luffy`               | Monkey.D.Luffy            | $15.16            | $15.16            | match  |
| `OP-05::OP05-119::Monkey.D.Luffy`               | Monkey.D.Luffy            | $45.63            | $45.63            | match  |
| `OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)` | Monkey.D.Luffy (Parallel) | $319.38           | $319.38           | match  |
| `OP-05::OP05-119_p2::Monkey.D.Luffy (Parallel)` | Monkey.D.Luffy (Parallel) | $866.88           | $866.88           | match  |
| `OP-05::OP05-019::Roronoa Zoro`                 | Roronoa Zoro              | $4.15             | $4.15             | match  |
| `OP-05::OP05-052::Roronoa Zoro`                 | Roronoa Zoro              | $0.29             | $0.29             | match  |
| `OP-05::OP05-085::Roronoa Zoro`                 | Roronoa Zoro              | $0.74             | $0.74             | match  |
| `OP-05::OP05-118::Roronoa Zoro`                 | Roronoa Zoro              | $38.08            | $38.08            | match  |
| `OP-05::OP05-005::Nami`                         | Nami                      | $2.21             | $2.21             | match  |
| `OP-05::OP05-038::Nami`                         | Nami                      | $0.78             | $0.78             | match  |
