# The Collector's Exchange: design system

This is the source of truth for the TCGTracker interface. The chosen visual direction is **C, "the contact sheet"**. Code lives in `src/index.css` (tokens and component CSS), `tailwind.config.js` (scale), `src/components/exchange/` (the kit) and `src/features/print-family/` (the print family behind the contact strip). In development builds, `/dev/specimen` renders every kit component with live data (add `?card=ID` for another print), and `/dev/compose/c/home` and `/dev/compose/c/card/:id` are the reference page designs. Production code never imports from `src/dev`.

## 1. The direction

- **A card is filed like a print on a contact sheet.** A numbered strip of its siblings (other finishes, other prints and graded holders of the same card), the selected print enlarged above it, all filed under a set-code spine band.
- **Every priced frame sits on one scale**, a log scale once the family spans more than about 10×, so a $30 parallel and a $3,500 slab are read on the same ruler instead of compared by eye.
- **Colour comes only from card art and set marks.** The interface itself is ink on paper: a warm paper light theme and a deep slate dark theme.
- **An editorial catalogue caption** names a print: a serif card name, sans metadata on a dotted line, and the headline price in tabular mono with superscript cents and a basis line under it.
- **Receipts are a dashed slip**: one line at rest that opens in place to the source, kind of price, print, observed date, amount, coverage, why this reading was chosen and what was left out.
- **The first decision on card research** is "Is the seller's price good for this copy?", answered on a ruled range marker with a plain-language verdict that is withheld when the evidence does not support one.

### How the direction was chosen

Three materially different compositions of Home and card research were built on the synthetic seed and compared from screenshots at 390x844 and 1440x900, light and dark, with the phone weighted most: A, "the annual plate" (an editorial catalogue page), B, "the dealer counter" (a dense counter-side tool), and C, "the contact sheet". The criteria were the brief's: time to first useful answer, how unmistakable the exact print is, readability of the price and its basis at arm's length, originality, and rendering cost. The comparison was a judgement from the screenshots, not a numeric scorecard. C won on print identity (the numbered strip makes the exact finish, print and grade unmistakable) and on reaching a price decision in the first screen. From B it takes the ruled price range and the seller's-price check; from A, the editorial caption and the "On the shelf" list. A and B were deleted once C was carried into the kit. The screenshots stay outside the repository with the other local evidence.

## 2. Principles

1. **Frame the artwork; never fake it.** Art is shown whole at 63:88 and nothing is drawn over it. When no image loads, the frame becomes a plate drawn from the print's real number, set code and name, never a similar card's art.
2. **One print, one number, one basis.** Every headline figure says what kind of price it is, where it came from and when. Two amounts with different bases are reconciled side by side, never subtracted silently.
3. **One ruler per family.** Prices of related prints are compared on a shared scale with numbered frames.
4. **Rules before boxes.** Hairlines, alignment and bands separate content. A box needs a reason: a slip, a dialog, a selected row.
5. **Colour is earned.** Chrome is ink and paper. Accent marks the one primary action, links and the seller's mark; gain and loss appear only on signed changes and always with a sign or arrow; gold marks owned and paid.
6. **Honest states.** Unknown is shown as unknown, never $0. Loading, empty and error states are designed, dated where it matters, and say what to do next.
7. **Still by default.** Motion only explains a change of place.

## 3. Page patterns

**Home.** One question, the search and Scan on the left; on the right a featured print enlarged out of its own strip, with its price, receipt and observed history (`FeaturedPrint`). An "On the shelf" list (`ShelfList`) of reference prints swaps the featured print; a moving-this-week list can carry each print's move. The market sits beneath.

**Card research.** The selected frame's art and identity stay put; the reading beside them is always for that frame, and the contact strip is the switcher (the URL keeps the frame). The first block is the seller-price check: ask and shipping (`MoneyField`), condition (`ConditionPicker`), the ruled range (`RangeMarker`) and the verdict. The observed history (`StepPriceChart`), receipts and the family scale (`FamilyScale`) follow as anchored sections, not tabs.

**Other pages** (catalog, vault, sets, binders, wishlist, trade, deals, tools) keep the structure in section 8 and use the components and tokens below.

## 4. Components and when to use each

All in `src/components/exchange/` unless noted. Each has explicit TypeScript props in its file.

| Component                                                  | Use it for                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Artwork` (`ArtPlate`)                                     | Every card image. Correct proportions, walks the card's own image URLs, then the plate. Never draw a card face yourself.                                                                                                                                                                                                                   |
| `PrintStrip`                                               | The contact strip of a card's siblings. The parent owns `selectedKey`; ←/→/Home/End walk the frames; hover and focus preview. On phones it is one row that scrolls inside itself, resting on the first spine and frame, with 44px arrows and "swipe for more"; it keeps the selected frame in view and never snaps. From `sm` up it wraps. |
| `FamilyScale`                                              | Every priced frame of a family on one log scale with the strip's frame numbers and one explanatory sentence. One price, or none, is said in words.                                                                                                                                                                                         |
| `SpineBand`                                                | The set label heading a page or a group: logo or set code, name, era, release date.                                                                                                                                                                                                                                                        |
| `FeaturedPrint`, `EditionCaption`                          | The enlarged print (art, caption, headline price, change, basis, receipt slot, observed series, one action, strip beneath). `EditionCaption` alone wherever a print is named as a heading.                                                                                                                                                 |
| `PriceReceipt`, `ReceiptReconcile`                         | The dashed slip under every headline price; the reconciliation whenever two amounts with a different basis appear together. The receipt uses the page's name for a finish only when the figure prices that finish.                                                                                                                         |
| `RangeMarker`                                              | "Is the seller's price good for this copy?": the observed band (low and high with dates) and marks for basis, ask, paid, target and comps; a click on the rule sets a target. The verdict comes from `judge` and `verdictCopy` in `rangeMath`.                                                                                             |
| `MoneyField`, `ConditionPicker`                            | A labelled dollar input (read it with `parseMoney`, which gives integer cents); raw condition as one-press NM/LP/MP/HP/DMG.                                                                                                                                                                                                                |
| `CardRow`, `CardRowList`                                   | Any list of prints (results, vault, wishlist): art, identity, price and basis, change, owned count, pocket, one action and an expandable detail. Two lines on a phone; a gallery layout; ↑/↓ move between rows.                                                                                                                            |
| `ShelfList`                                                | A short numbered list of reference prints that swaps the featured print, optionally with each print's move.                                                                                                                                                                                                                                |
| `StepPriceChart`                                           | Observed-price history: step lines (nothing interpolated), a point per observation, gaps longer than `gapDays` (7 days unless a sparse series such as slab sales passes its own) dashed and ticked, asks dashed and labelled as asks, an optional shared cursor, dated markers, keyboard reading and a data table.                         |
| `MiniSeries`                                               | Compact observed history inside captions and rows; flat and single-observation series are described in words.                                                                                                                                                                                                                              |
| `EvidenceSnippet`                                          | A contextual sentence that renders only when every placeholder is supported, linked to the rows behind it.                                                                                                                                                                                                                                 |
| `Price`, `Delta` (`Change`), `Basis`, `Unavailable`        | Every number, change, provenance line and missing value.                                                                                                                                                                                                                                                                                   |
| `Section`, `SectionHeader`, `LinkRow`, `States`            | Section titles on a hairline with one quiet action; loading rows and tiles, empty and error states.                                                                                                                                                                                                                                        |
| `FilterChip` (`components/layout/PageShell`), `.segmented` | Filters and modes. The only pill shape is the filter chip.                                                                                                                                                                                                                                                                                 |

Older pieces (`CardArt`, `CardTile`, `DataTable`, `Sparkline`, `CoverageMeter`, `AllocationBars`) remain for existing screens; prefer the components above in new work. Logic lives in plain modules with tests: `rangeMath` (money in integer cents, series, the ruled scale, the family log scale, the verdict, decimation), `receiptText`, `snippet`, `timeAxis`, `artInk` (contrast-safe ink from art), `motion`, `useStableSelection` (a selected frame that survives re-ordering and reloads) and `paths.cardPath`. The print family (`useFamily`, `toPrintFrame`, `artOf`) comes from `src/features/print-family`.

## 5. Tokens

Use semantic tokens only: no hex in class strings, no gradients, no glows.

| Token                            | Light     | Dark      | Tailwind                                          | Use                                              |
| -------------------------------- | --------- | --------- | ------------------------------------------------- | ------------------------------------------------ |
| `--surface-base`                 | `#F5F2EA` | `#171D21` | `bg-surface-base`                                 | page                                             |
| `--surface-raised`               | `#FFFEFB` | `#1E262A` | `bg-surface-raised`                               | slips, sheets, holders                           |
| `--surface-inset`                | `#ECE7DB` | `#12171A` | `bg-surface-inset`                                | wells, inputs, spine bands                       |
| `--surface-overlay`              | `#FFFEFB` | `#242C30` | `bg-surface-overlay`                              | popovers, dialogs                                |
| `--surface-hover`                | `#EBE6DA` | `#28323A` | `bg-surface-hover`                                | hovered rows                                     |
| `--surface-selected`             | `#E3DED1` | `#2C3640` | `bg-surface-selected`                             | the selected row or print                        |
| `--ink-primary`                  | `#20272B` | `#ECE9E1` | `text-ink-primary`                                | text                                             |
| `--ink-secondary`                | `#4E575C` | `#A9AFA9` | `text-ink-secondary`                              | supporting text                                  |
| `--ink-muted`                    | `#5F666A` | `#959C9E` | `text-ink-muted`                                  | metadata                                         |
| `--ink-faint`                    | `#A3A59F` | `#5B6366` | `text-ink-faint`                                  | decoration only, never text that must be read    |
| `--ink-disabled`                 | `#8B8E88` | `#6B7376` | `text-ink-disabled`                               | disabled controls                                |
| `--rule`, `--rule-strong`        |           |           | `border-rule`, `border-rule-strong`               | hairlines; strong rules head sections and bands  |
| `--border-*`, `--control-border` |           |           | `border-border`, `-subtle`, `-strong`, `-control` | edges of slips, holders and controls             |
| `--accent`                       | `#3559B7` | `#8EA8F0` | `text-accent`, `bg-accent`                        | links, the one primary action, the seller's mark |
| `--gold`                         | `#735422` | `#D2AE6D` | `text-gold`                                       | owned, paid                                      |
| `--gain`                         | `#11645A` | `#4FBFA9` | `text-gain`                                       | signed changes only, with a sign or arrow        |
| `--loss`                         | `#973C2A` | `#EE8670` | `text-loss`                                       | signed changes only, with a sign or arrow        |
| `--warn`                         | `#7D560B` | `#E0B354` | `text-warn`                                       | stale, low confidence                            |
| `--chart-grid`, `-tick`, `-axis` |           |           | colours `chart-grid`, `-tick`, `-axis`            | chart furniture                                  |
| `--focus-ring`                   | `#3559B7` | `#A9BDF5` | `outline-[var(--focus-ring)]`                     | keyboard focus                                   |

Every variable colour takes an opacity modifier (`bg-accent/15`, `border-loss/30`): `tailwind.config.js` mixes the variable with transparent (`color-mix`). Before, such classes generated no CSS and rendered transparent. `border-neon-*` and `border-border-*` still generate nothing, because the border palette's own `neon` and `border` keys shadow the colour groups of those names: use `border-subtle`, `border-strong` or `border-rule` instead.

The dark theme is `[data-theme="dark"]` on the root. Art inks (`artInk`) are a hue sampled from the card art, or derived from its set and number, walked to at least 4.5:1 on paper and on slate; they reach the page through the `.art-ink` and `.art-ink-rule` classes. The legacy `neon-*`, `foil`, `glow-*`, `stage-*` and `tier-*` names remain only so older and fixed-dark screens render; new work uses the names above.

**Type.**

| Role                        | Face                   | Size / line  | Class                                 |
| --------------------------- | ---------------------- | ------------ | ------------------------------------- |
| Card name, page title       | Newsreader             | 26–30 / 1.15 | `font-display` (alias `font-serif`)   |
| Section heading             | IBM Plex Sans 600      | 17 / 1.3     | `text-h2`                             |
| Sub-heading                 | IBM Plex Sans 600      | 14 / 1.4     | `text-h3`                             |
| Body                        | IBM Plex Sans 400      | 14 / 1.5     | default                               |
| Metadata                    | IBM Plex Sans 400      | 12.5 / 1.4   | `text-meta`                           |
| Price, %, grade, set number | IBM Plex Mono, tabular | context      | `<Price>` or `font-mono tabular-nums` |

Sentence case everywhere. No letter-spaced uppercase labels; the only uppercase is set codes and grader names that are uppercase by nature.

**Space and shape.** 4px base; spacing scale 4/8/12/16/24/32/40; page gutter 16/24/32. Radius: controls 6px (`rounded-md`), sheets 8–9px, card art 4.5% of its width, pills only for filter chips. Text measure at most 68ch.

## 6. Motion

- 120–220 ms, transform and opacity only, ease-out `cubic-bezier(0.23, 1, 0.32, 1)` (`MOTION.quick` 160 ms, `MOTION.travel` 220 ms).
- Motion only explains a change of place: a print travelling to its detail (`flyBetween`), a card settling into a pocket (`settleInto`), a receipt opening, the strip paging to more frames.
- Never on load, never looping, never following the pointer, never delaying data or blocking input. No page transitions.
- Reduced motion is honoured everywhere (`prefersReducedMotion()`): travel and settle are skipped and the strip jumps instead of scrolling smoothly.

## 7. Accessibility

- **Contrast.** Text inks (primary, secondary, muted, chart ticks, accent) are at least 4.5:1 on every surface in both themes; control edges, chart axes and focus rings at least 3:1. Tests guard these values.
- **Colour is never the only cue.** Changes carry a sign and an arrow; asks are dashed with hollow points; the selected frame is outlined, marked ● and `aria-pressed`.
- **Touch targets are at least 44px** on phones: segmented controls and filter chips (also on any touch screen), the strip's arrows, the condition picker, money fields, row actions, primary actions and dialog close buttons. Sections reached from in-page navigation land below the sticky header (`scroll-mt-40` on phones).
- **Keyboard.** Frames and scale marks are buttons (←/→/Home/End walk the strip); charts take focus and read each observation with ←/→ (Escape clears the cursor); rows move with ↑/↓; focus is a visible 2px ring.
- **Names.** Each frame says its number, print, kind, detail and price ("Frame 02, PSA 10 graded holder, 32 sold, $3,505.47"). Charts have a text summary and a data table; the plate names the print and says there is no artwork on file.
- **Layout.** No horizontal page scroll from 320px up; only the contact strip scrolls sideways, inside itself, and figures shrink to their column. Loading more frames is announced politely; the kit's dialogs are native `<dialog>`.

## 8. Product structure

```
Home ............ featured print, on the shelf, search and Scan, market beneath
Discover ........ Catalog /browse · Sets /sets · Deals /deals
Collection ...... Vault /vault · Binders /binders · Wishlist /wishlist · Journal /journal (and Market replay /replay/:id)
Market .......... Overview /money-flow · Slabs /prices · Insights /market-insights · Investments /investments
Tools ........... Card show /show (seller's link /show/offer/:token) · Trade /trade · Scan /scanner · Grade /grading · Pack shop /packs · OP boosters /open
Card research ... /card/:id (deep link; back returns to the origin with its scroll restored)
Account ......... Settings /settings via the account menu
```

The shell is a labelled icon rail on desktop and a bottom bar on phones, with search, the game switch (Pokémon / One Piece), alerts and account in the header. Navigation is immediate.

- **Catalog**: compact header (title, search, count, language, sort, layout), quick filters, collapsible filter rail, collector grid or research list.
- **Vault**: value, known-basis P/L and coverage; portfolio, gallery and sets modes; allocation figures instead of synthetic history.
- **Sets**: era-grouped index with owned progress; set detail with completion, priced coverage and cost to complete (unpriced cards named, not counted).
- **Binders**: albums of 2×2, 3×3 or 3×4 pockets; facing pages on wide screens, one page with sideways swipe on phones; drag, tap-then-tap or keyboard (Enter, arrows, Escape) to move cards, announced in a live region. Each vault copy fills one pocket, and a sold copy leaves its pocket open. The planner fills a page from a prompt within a budget, from priced prints only.
- **Wishlist**: today's price per card, or the saved price labelled as saved; a missing price is never "at target".
- **Trade**: both sides in one layout with unit price and basis; unpriced cards are named as left out.
- **Deals**: asking price (all in) or bid beside the market estimate with its source and date; match confidence in words.
- **Tools**: Scan never silently adds a different print; grading is a "photo grade estimate"; packs are labelled simulated.

## 9. Data rules in the UI

- A missing price renders as an explicit unavailable mark, never $0, and is left out of totals with a count of what was left out. Kit maths works in integer cents.
- Asking prices and bids are labelled as such and never called sales. Estimates (photo grades, forecasts, market estimates) say so.
- Every headline figure carries its basis: source, kind and date, or "saved when added".
- Unknown values sort last in both directions.
- View state (filters, sort, mode, selected frame, open binder) lives in the URL.

## 10. Guard rails

ESLint (`no-restricted-syntax` in `eslint.config.js`) rejects arbitrary hex colours in class strings, `rounded-2xl`/`rounded-3xl` and letter-spaced uppercase eyebrows. Beyond the linter: no gradients or glows, no fake card faces, no uppercase micro-labels, no new pill shapes, and no motion outside section 6.
