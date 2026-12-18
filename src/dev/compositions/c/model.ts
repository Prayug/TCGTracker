/**
 * Pure logic for the contact-sheet composition: who a print's siblings are,
 * where each price sits on a shared scale, what a series actually observed,
 * and how a seller's quote compares. No clocks, no randomness, no fetching.
 * Money that is compared or subtracted is handled in integer cents.
 */
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import type { GradedPriceEntry } from '../../../services/gradedPricesApi';
import {
  finishOptions,
  gradeLabel,
  sortGraded,
} from '../../../features/card-research/useCardResearch';

export type AnyCard = PokemonCard | OnePieceCard;

export interface Obs {
  date: string;
  price: number;
  source?: string;
}

export type SiblingKind = 'finish' | 'grade' | 'print';

/** One frame on the sheet: a finish, a graded holder, or another print of the same card. */
export interface Sibling {
  key: string;
  kind: SiblingKind;
  /** Set the frame is filed under; frames are banded by set like spines on a shelf. */
  band: { id: string; name: string; releaseDate: string | null };
  /** The card whose art is shown and whose series is read. */
  card: AnyCard;
  isOnePiece: boolean;
  /** Short caption under the frame. */
  label: string;
  /** Full print line for the reading. */
  printLine: string;
  price: number | null;
  priceKind: 'Market estimate' | 'Sold average';
  finishKey?: string;
  graded?: GradedPriceEntry;
}

export function positive(v: number | null | undefined): number | null {
  return v != null && Number.isFinite(v) && v > 0 ? v : null;
}

const nameKey = (c: { name: string; matchName?: string }) =>
  (c.matchName || c.name).trim().toLowerCase();

function pokemonPrice(card: PokemonCard): number | null {
  const direct = positive(card.marketPrice);
  if (direct) return direct;
  const best = finishOptions(card, false)
    .map((f) => f.market)
    .filter((v): v is number => v != null)
    .sort((a, b) => b - a)[0];
  return best ?? null;
}

function pokemonBand(card: PokemonCard): Sibling['band'] {
  return { id: card.set.id, name: card.set.name, releaseDate: card.set.releaseDate || null };
}

/**
 * Pokémon family: this print's quoted finishes, its graded holders, then
 * every other print that carries the same card name (other numbers, other
 * sets, other languages), filed by set in release order.
 */
export function pokemonFamily(
  anchor: PokemonCard,
  sameName: PokemonCard[],
  graded: GradedPriceEntry[]
): Sibling[] {
  const band = pokemonBand(anchor);
  const language = anchor.language === 'ja' ? 'Japanese' : 'English';
  const options = finishOptions(anchor, false);
  const preferred = anchor.preferredVariant?.toLowerCase();
  const finishes = [...options].sort((a, b) => {
    const pa = a.key.toLowerCase() === preferred ? 0 : 1;
    const pb = b.key.toLowerCase() === preferred ? 0 : 1;
    return pa - pb || (b.market ?? 0) - (a.market ?? 0);
  });
  const out: Sibling[] = finishes.map((f) => ({
    key: `finish:${anchor.id}:${f.key}`,
    kind: 'finish',
    band,
    card: anchor,
    isOnePiece: false,
    label: `${f.label}, raw`,
    printLine: `${anchor.set.name} · No. ${anchor.number} · ${f.label} · ${language}`,
    price: f.market ?? (finishes.length === 1 ? positive(anchor.marketPrice) : null),
    priceKind: 'Market estimate',
    finishKey: f.key,
  }));

  const mainFinish = finishes[0];
  for (const g of graded
    .filter((p) => p.grader !== 'ungraded' && p.grader !== 'generic' && positive(p.price))
    .sort(sortGraded)) {
    out.push({
      key: `grade:${anchor.id}:${g.grader}:${g.grade}`,
      kind: 'grade',
      band,
      card: anchor,
      isOnePiece: false,
      label: gradeLabel(g),
      printLine: `${anchor.set.name} · No. ${anchor.number} · ${gradeLabel(g)} holder`,
      price: positive(g.price),
      priceKind: 'Sold average',
      finishKey: mainFinish?.key,
      graded: g,
    });
  }

  const key = nameKey(anchor);
  const seen = new Set<string>([anchor.id]);
  const others = sameName
    .filter((c) => {
      if (seen.has(c.id) || nameKey(c) !== key) return false;
      seen.add(c.id);
      return true;
    })
    .sort(
      (a, b) =>
        (a.set.releaseDate || '9999').localeCompare(b.set.releaseDate || '9999') ||
        a.number.localeCompare(b.number, 'en', { numeric: true })
    );
  for (const c of others) {
    const finish = finishOptions(c, false).sort((a, b) => (b.market ?? 0) - (a.market ?? 0))[0];
    const pref = c.preferredVariant ?? finish?.key;
    out.push({
      key: `print:${c.id}`,
      kind: 'print',
      band: pokemonBand(c),
      card: c,
      isOnePiece: false,
      label: `No. ${c.number}${c.language === 'ja' ? ' · JP' : ''}`,
      printLine: [
        c.set.name,
        `No. ${c.number}`,
        c.rarity,
        c.language === 'ja' ? 'Japanese' : 'English',
      ]
        .filter(Boolean)
        .join(' · '),
      price: pokemonPrice(c),
      priceKind: 'Market estimate',
      finishKey: pref,
    });
  }
  return out;
}

/** "Monkey.D.Luffy (119) (Alternate Art) (Manga)" → "Monkey.D.Luffy". */
export function onePieceBaseName(name: string): string {
  return (
    name
      .replace(/\s*[([][^)\]]*[)\]]/g, '')
      .replace(/\s+-\s+[A-Z]{1,4}\d*-\d+.*$/, '')
      .trim() || name
  );
}

/** The parenthetical qualifiers that tell parallels apart, minus the bare number. */
export function onePieceQualifiers(name: string, number: string): string[] {
  const tail = number.split('-').pop() ?? number;
  const out: string[] = [];
  for (const m of name.matchAll(/[([]([^)\]]+)[)\]]/g)) {
    const q = m[1].trim();
    if (!q || q === number || q === tail || q.replace(/^0+/, '') === tail.replace(/^0+/, '')) {
      continue;
    }
    if (!out.includes(q)) out.push(q);
  }
  return out;
}

/** Card number shared by every parallel: from a catalog id's image part, or the id itself. */
export function onePieceNumberFromId(id: string): string {
  const parts = id.split('::');
  const image = parts.length >= 2 ? parts[1] : id;
  return image.replace(/_[a-z]\d+$/i, '');
}

function onePieceSibling(c: OnePieceCard): Sibling {
  const quals = onePieceQualifiers(c.name, c.number);
  return {
    key: `print:${c.id}`,
    kind: 'print',
    band: { id: c.set.id, name: c.set.name, releaseDate: null },
    card: c,
    isOnePiece: true,
    label: quals.length ? quals.join(' · ') : 'Base print',
    printLine: [c.set.name, c.number, quals.length ? quals.join(' · ') : 'Base print', c.rarity]
      .filter(Boolean)
      .join(' · '),
    price: positive(c.marketPrice),
    priceKind: 'Market estimate',
  };
}

/**
 * One Piece family: every catalog entry that shares the card number (base,
 * parallels, reprints, promos). The anchor's set is filed first with the
 * anchor leading it; the rest follow by set code, cheapest first.
 */
export function onePieceFamily(
  anchorId: string,
  cards: OnePieceCard[],
  graded: GradedPriceEntry[]
): { anchor: OnePieceCard | null; siblings: Sibling[] } {
  const number = onePieceNumberFromId(anchorId);
  const seen = new Set<string>();
  const family = cards.filter((c) => {
    if (c.number !== number || seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  if (family.length === 0) return { anchor: null, siblings: [] };
  const plain = (c: OnePieceCard) => onePieceQualifiers(c.name, c.number).length;
  const anchor =
    family.find((c) => c.id === anchorId) ??
    [...family].sort(
      (a, b) => plain(a) - plain(b) || a.set.id.localeCompare(b.set.id) || a.id.localeCompare(b.id)
    )[0];
  const byPrice = (a: OnePieceCard, b: OnePieceCard) =>
    (positive(a.marketPrice) ?? Infinity) - (positive(b.marketPrice) ?? Infinity) ||
    a.id.localeCompare(b.id);
  const home = family.filter((c) => c.set.id === anchor.set.id && c.id !== anchor.id).sort(byPrice);
  const away = family
    .filter((c) => c.set.id !== anchor.set.id)
    .sort((a, b) => a.set.id.localeCompare(b.set.id) || byPrice(a, b));

  const first = onePieceSibling(anchor);
  const siblings: Sibling[] = [first];
  for (const g of graded
    .filter((p) => p.grader !== 'ungraded' && p.grader !== 'generic' && positive(p.price))
    .sort(sortGraded)) {
    siblings.push({
      ...first,
      key: `grade:${anchor.id}:${g.grader}:${g.grade}`,
      kind: 'grade',
      label: gradeLabel(g),
      printLine: `${anchor.set.name} · ${anchor.number} · ${gradeLabel(g)} holder`,
      price: positive(g.price),
      priceKind: 'Sold average',
      graded: g,
    });
  }
  for (const c of [...home, ...away]) siblings.push(onePieceSibling(c));
  return { anchor, siblings };
}

/** Consecutive runs of frames filed under the same set. */
export function bandRuns(siblings: Sibling[]): Array<{ band: Sibling['band']; items: Sibling[] }> {
  const runs: Array<{ band: Sibling['band']; items: Sibling[] }> = [];
  for (const s of siblings) {
    const last = runs[runs.length - 1];
    if (last && last.band.id === s.band.id) last.items.push(s);
    else runs.push({ band: s.band, items: [s] });
  }
  return runs;
}

/* ───────────────────────── Scales ───────────────────────── */

export interface LogScale {
  lo: number;
  hi: number;
  /** One distinct value: there is nothing to compare, so no axis is drawn. */
  collapsed: boolean;
  pos: (v: number) => number;
  /** Powers of ten inside the domain, for gridlines. */
  decades: number[];
  /** hi/lo of the actual values, e.g. 1044 for "$26 to $27k". */
  spread: number;
}

/** A shared log scale: equal distances are equal ratios, so $26 and $27,000 both stay readable. */
export function logScale(values: number[]): LogScale {
  const vals = values.filter((v) => Number.isFinite(v) && v > 0);
  const cents = new Set(vals.map((v) => Math.round(v * 100)));
  const min = vals.length ? Math.min(...vals) : 1;
  const max = vals.length ? Math.max(...vals) : 1;
  const collapsed = cents.size <= 1;
  const pad = collapsed ? 2 : Math.max(1.12, (max / min) ** 0.05);
  const lo = min / pad;
  const hi = max * pad;
  const span = Math.log(hi) - Math.log(lo);
  const decades: number[] = [];
  for (let e = Math.ceil(Math.log10(lo)); 10 ** e <= hi; e += 1) decades.push(10 ** e);
  return {
    lo,
    hi,
    collapsed,
    pos: (v) => (v > 0 ? Math.min(1, Math.max(0, (Math.log(v) - Math.log(lo)) / span)) : 0),
    decades,
    spread: max / min,
  };
}

export interface LinearScale {
  lo: number;
  hi: number;
  collapsed: boolean;
  pos: (cents: number) => number;
  /** Inverse of pos, clamped to the domain, rounded to a whole cent. */
  at: (fraction: number) => number;
}

/** Linear cents scale for the range marker; collapses when every mark is the same cent. */
export function centsScale(marks: number[]): LinearScale {
  const vals = marks.filter((v) => Number.isFinite(v) && v >= 0);
  const min = vals.length ? Math.min(...vals) : 0;
  const max = vals.length ? Math.max(...vals) : 0;
  const collapsed = new Set(vals).size <= 1;
  const pad = collapsed ? Math.max(1, Math.round(max * 0.1)) : Math.round((max - min) * 0.08);
  const lo = Math.max(0, min - pad);
  const hi = max + pad;
  const span = hi - lo || 1;
  return {
    lo,
    hi,
    collapsed,
    pos: (c) => Math.min(1, Math.max(0, (c - lo) / span)),
    at: (f) => Math.round(lo + Math.min(1, Math.max(0, f)) * span),
  };
}

/**
 * Greedy label lanes: walk left to right and drop each label into the first
 * lane whose previous label ends at least `gap` before it. Returns the lane
 * index per input position, in input order.
 */
export function assignLanes(xs: number[], gap: number): number[] {
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x || a.i - b.i);
  const lastInLane: number[] = [];
  const lanes = new Array<number>(xs.length).fill(0);
  for (const { x, i } of order) {
    let lane = lastInLane.findIndex((last) => x - last >= gap);
    if (lane === -1) lane = lastInLane.length;
    lastInLane[lane] = x;
    lanes[i] = lane;
  }
  return lanes;
}

/* ───────────────────────── Observed series ───────────────────────── */

const DAY = 86_400_000;

export function dayMs(date: string): number {
  return Date.parse(`${date.slice(0, 10)}T12:00:00Z`);
}

export interface SeriesStats {
  n: number;
  first: Obs | null;
  last: Obs | null;
  low: Obs | null;
  high: Obs | null;
  /** Distinct prices to the cent. */
  unique: number;
  /** More than one observation and every one the same price. */
  flat: boolean;
  changeCents: number | null;
  changePct: number | null;
  spanDays: number;
  /** Stretches longer than `gapDays` with no observation. */
  gaps: number;
}

export function seriesStats(points: Obs[], gapDays = 21): SeriesStats {
  const pts = points
    .filter((p) => p.price > 0 && Number.isFinite(dayMs(p.date)))
    .sort((a, b) => dayMs(a.date) - dayMs(b.date));
  if (pts.length === 0) {
    return {
      n: 0,
      first: null,
      last: null,
      low: null,
      high: null,
      unique: 0,
      flat: false,
      changeCents: null,
      changePct: null,
      spanDays: 0,
      gaps: 0,
    };
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  let low = first;
  let high = first;
  let gaps = 0;
  const unique = new Set<number>();
  pts.forEach((p, i) => {
    if (p.price < low.price) low = p;
    if (p.price > high.price) high = p;
    unique.add(toCents(p.price));
    if (i > 0 && (dayMs(p.date) - dayMs(pts[i - 1].date)) / DAY > gapDays) gaps += 1;
  });
  const changeCents = pts.length > 1 ? toCents(last.price) - toCents(first.price) : null;
  return {
    n: pts.length,
    first,
    last,
    low,
    high,
    unique: unique.size,
    flat: pts.length > 1 && unique.size === 1,
    changeCents,
    changePct:
      changeCents != null ? Math.round((changeCents * 1000) / toCents(first.price)) / 10 : null,
    spanDays: Math.round((dayMs(last.date) - dayMs(first.date)) / DAY),
    gaps,
  };
}

/* ───────────────────────── Money and the seller's quote ───────────────────────── */

export function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

/** "$1,900.5" → 190050. Empty, negative or malformed input is null, never 0. */
export function parseMoneyToCents(input: string): number | null {
  const cleaned = input.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

export type QuoteStatus =
  | 'need-quote'
  | 'no-reference'
  | 'below'
  | 'near'
  | 'above'
  | 'under-ceiling'
  | 'over-ceiling';

export interface QuoteCheckInput {
  quoteCents: number | null;
  /** null = the collector has not said; treated as 0 and reported as unknown. */
  shippingCents: number | null;
  referenceCents: number | null;
  /**
   * `exact`: the reference describes this copy (same print, same condition or holder).
   * `ceiling`: only better-condition evidence exists, so the reference is an upper bound.
   */
  evidence: 'exact' | 'ceiling';
  observedLowCents?: number | null;
  observedHighCents?: number | null;
  lowestAskCents?: number | null;
  /** How close counts as "about market", in percent of the reference. */
  nearPct?: number;
}

export interface QuoteCheck {
  status: QuoteStatus;
  allInCents: number | null;
  diffCents: number | null;
  /** Signed, one decimal, relative to the reference. */
  diffPct: number | null;
  shippingKnown: boolean;
  /** The quote alone beats the reference, but not once shipping is added. */
  discountGoneAfterShipping: boolean;
  belowObserved: boolean;
  aboveObserved: boolean;
  cheaperAskCents: number | null;
}

export function checkQuote(input: QuoteCheckInput): QuoteCheck {
  const shippingKnown = input.shippingCents != null;
  const base: QuoteCheck = {
    status: 'need-quote',
    allInCents: null,
    diffCents: null,
    diffPct: null,
    shippingKnown,
    discountGoneAfterShipping: false,
    belowObserved: false,
    aboveObserved: false,
    cheaperAskCents: null,
  };
  if (input.quoteCents == null) return base;
  const allIn = input.quoteCents + (input.shippingCents ?? 0);
  const ref = input.referenceCents;
  if (ref == null || ref <= 0) return { ...base, status: 'no-reference', allInCents: allIn };
  const diff = allIn - ref;
  const diffPct = Math.round((diff * 1000) / ref) / 10;
  const near = input.nearPct ?? 5;
  let status: QuoteStatus;
  if (input.evidence === 'ceiling') status = diff >= 0 ? 'over-ceiling' : 'under-ceiling';
  else if (Math.abs(diff) * 100 <= near * ref) status = 'near';
  else status = diff < 0 ? 'below' : 'above';
  const exact = input.evidence === 'exact';
  return {
    status,
    allInCents: allIn,
    diffCents: diff,
    diffPct,
    shippingKnown,
    discountGoneAfterShipping: input.quoteCents < ref && allIn >= ref,
    belowObserved: exact && input.observedLowCents != null && allIn < input.observedLowCents,
    aboveObserved: exact && input.observedHighCents != null && allIn > input.observedHighCents,
    cheaperAskCents:
      exact && input.lowestAskCents != null && input.lowestAskCents < allIn
        ? input.lowestAskCents
        : null,
  };
}

/* ───────────────────────── Words ───────────────────────── */

const SOURCE_LABELS: Record<string, string> = {
  tcgcsv: 'TCGplayer market price, daily file',
  tcgdex: 'TCGplayer market price, via TCGdex',
  catalog_fallback: 'TCGplayer listing snapshot from the catalog',
  pricecharting_sold: 'PriceCharting completed sales',
  pricecharting: 'PriceCharting',
  optcg: 'OPTCG market price',
  tcgplayer: 'TCGplayer market price',
};

export function sourceLabel(source: string | null | undefined, isOnePiece: boolean): string {
  if (source && SOURCE_LABELS[source]) return SOURCE_LABELS[source];
  if (source) return source.replace(/_/g, ' ');
  return isOnePiece ? 'OPTCG market price' : 'TCGplayer market price';
}

/** "Dec 18", with the year only when it differs from `now`'s. Dates are read as UTC days. */
export function formatDay(date: string | null | undefined, now: Date): string | null {
  if (!date) return null;
  const t = dayMs(date);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: d.getUTCFullYear() === now.getUTCFullYear() ? undefined : 'numeric',
    timeZone: 'UTC',
  });
}

/** Two-digit frame number, as printed on a film edge. */
export function frameNo(index: number): string {
  return String(index + 1).padStart(2, '0');
}
