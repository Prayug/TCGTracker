/**
 * Pure logic for the "annual plate" composition. Nothing here reads a clock,
 * the network or the DOM: callers pass observations and `now` in.
 * Money is integer cents throughout; dollars only appear at the edges.
 */

import { formatCurrency } from '../../../utils/cardDisplay';

const DAY = 86_400_000;

export interface Observation {
  date: string;
  price: number;
  source?: string;
}

export interface Point {
  /** Noon UTC of the observation day, so a date never shifts across time zones. */
  t: number;
  date: string;
  cents: number;
  source?: string;
}

export const toCents = (dollars: number): number => Math.round(dollars * 100);
export const fromCents = (cents: number): number => cents / 100;

/** A row as the price-history endpoint returns it; only the fields this page reads. */
export interface FeedRow {
  date: string;
  source?: string;
  /** True when a feed repeated an earlier day's price instead of observing a new one. */
  carriedForward?: boolean | null;
}

export interface Excluded {
  /** Rows a feed carried forward from an earlier day. */
  carriedRows: number;
  /** Days on which every row was carried forward, so nothing was observed. */
  silentDays: number;
}

/**
 * Keep only rows a feed actually observed on their day. A carried-forward row
 * restates an older price under a new date; drawing it would extend the line
 * across days nobody looked.
 */
export function observedOnly<T extends FeedRow>(rows: T[]): { rows: T[]; excluded: Excluded } {
  const kept: T[] = [];
  const carriedDays = new Set<string>();
  const observedDays = new Set<string>();
  let carriedRows = 0;
  for (const row of rows) {
    if (!row || !row.date) continue;
    const day = dayOf(row.date);
    if (row.carriedForward === true) {
      carriedRows += 1;
      carriedDays.add(day);
    } else {
      observedDays.add(day);
      kept.push(row);
    }
  }
  let silentDays = 0;
  for (const day of carriedDays) if (!observedDays.has(day)) silentDays += 1;
  return { rows: kept, excluded: { carriedRows, silentDays } };
}

/** Source key for a row that restates the catalog's current price under today's date. */
export const CATALOG_READ = 'catalog_read';

/**
 * The One Piece history endpoint appends the catalog's current price as a row
 * dated the day of the request. It is the catalog record read today, not a
 * dated market observation, so it is labelled as such.
 */
export function markCatalogRead<T extends Observation>(
  history: T[],
  catalogCents: number | null,
  now: Date
): T[] {
  const last = history[history.length - 1];
  if (!last || catalogCents == null || toCents(last.price) !== catalogCents) return history;
  const t = Date.parse(`${dayOf(last.date)}T12:00:00Z`);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  // The server stamps its own calendar day, which can be one off the reader's.
  if (!Number.isFinite(t) || Math.abs(today - t) > DAY) return history;
  return [...history.slice(0, -1), { ...last, source: CATALOG_READ }];
}

/** "$1,850", "1850.5", ".99" → cents. Anything else (empty, negative, text) → null. */
export function parseMoney(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, '');
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.split('.');
  return Number(whole || '0') * 100 + Number(`${frac}00`.slice(0, 2));
}

function dayOf(date: string): string {
  return date.includes('T') ? date.split('T')[0] : date;
}

export interface SeriesFacts {
  points: Point[];
  first: Point | null;
  last: Point | null;
  /** Most recent observation at the lowest / highest price. */
  low: Point | null;
  high: Point | null;
  /** Number of different prices seen. */
  distinct: number;
  /** Two or more observations that all carry the same price. */
  flat: boolean;
  spanDays: number;
  /** A silence longer than this many days breaks the line. */
  gapDays: number;
  gaps: Array<{ from: Point; to: Point; days: number }>;
  changeCents: number | null;
  changePct: number | null;
  sources: Array<{ source: string; count: number }>;
}

/**
 * What was actually observed. Invalid rows (no date, non-positive price) are
 * dropped, one row is kept per day, and gaps are measured against the
 * series' own rhythm: a daily series breaks after a week of silence, a
 * weekly one after a month.
 */
export function seriesFacts(history: Observation[]): SeriesFacts {
  const byDay = new Map<string, Point>();
  for (const row of history) {
    if (!row || !(row.price > 0) || !row.date) continue;
    const date = dayOf(row.date);
    const t = Date.parse(`${date}T12:00:00Z`);
    if (!Number.isFinite(t)) continue;
    byDay.set(date, { t, date, cents: toCents(row.price), source: row.source });
  }
  const points = [...byDay.values()].sort((a, b) => a.t - b.t);
  const first = points[0] ?? null;
  const last = points[points.length - 1] ?? null;

  let low: Point | null = null;
  let high: Point | null = null;
  for (const p of points) {
    if (!low || p.cents <= low.cents) low = p;
    if (!high || p.cents >= high.cents) high = p;
  }

  const intervals: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    intervals.push(Math.round((points[i].t - points[i - 1].t) / DAY));
  }
  const sorted = [...intervals].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 1;
  const gapDays = Math.max(7, median * 4);
  const gaps: SeriesFacts['gaps'] = [];
  intervals.forEach((days, i) => {
    if (days > gapDays) gaps.push({ from: points[i], to: points[i + 1], days });
  });

  const distinct = new Set(points.map((p) => p.cents)).size;
  const changeCents = first && last && points.length > 1 ? last.cents - first.cents : null;
  const counts = new Map<string, number>();
  for (const p of points) {
    const key = p.source ?? 'unknown';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return {
    points,
    first,
    last,
    low,
    high,
    distinct,
    flat: points.length > 1 && distinct === 1,
    spanDays: first && last ? Math.round((last.t - first.t) / DAY) : 0,
    gapDays,
    gaps,
    changeCents,
    changePct:
      changeCents != null && first && first.cents > 0 ? (changeCents / first.cents) * 100 : null,
    sources: [...counts.entries()]
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source)),
  };
}

export interface StepGeometry {
  /** One SVG path per unbroken run of observations. */
  runs: string[];
  /** Every observation, in the same coordinate space. `lone` marks one no line touches. */
  dots: Array<{ x: number; y: number; lone: boolean }>;
  /** Horizontal extents with no observations. Nothing is drawn through them. */
  gaps: Array<{ x1: number; x2: number }>;
}

/**
 * Step-after geometry: a price holds until the next observation, then moves
 * vertically. A gap ends the run; the next observation starts a new one, so
 * no line ever crosses a stretch nobody observed. A flat series sits on the
 * centre line instead of collapsing onto an edge.
 */
export function stepGeometry(
  facts: SeriesFacts,
  box: { width: number; height: number; padX?: number; padY?: number }
): StepGeometry {
  const { points, first, last, low, high } = facts;
  if (!first || !last || !low || !high) return { runs: [], dots: [], gaps: [] };
  const padX = box.padX ?? 0;
  const padY = box.padY ?? 0;
  const iw = Math.max(1, box.width - padX * 2);
  const ih = Math.max(1, box.height - padY * 2);
  const tSpan = last.t - first.t;
  const cSpan = high.cents - low.cents;
  const r = (n: number) => Math.round(n * 100) / 100;
  const x = (t: number) => r(padX + (tSpan > 0 ? ((t - first.t) / tSpan) * iw : iw / 2));
  const y = (c: number) => r(padY + (cSpan > 0 ? ih - ((c - low.cents) / cSpan) * ih : ih / 2));

  const gapStarts = new Set(facts.gaps.map((g) => g.from.t));
  const runs: string[] = [];
  const lone = new Set<number>();
  let current = '';
  let runLength = 0;
  points.forEach((p, i) => {
    if (runLength === 0) {
      current = `M${x(p.t)},${y(p.cents)}`;
    } else {
      current += `H${x(p.t)}V${y(p.cents)}`;
    }
    runLength += 1;
    if (gapStarts.has(p.t) || i === points.length - 1) {
      if (runLength > 1) runs.push(current);
      else lone.add(p.t);
      current = '';
      runLength = 0;
    }
  });

  return {
    runs,
    dots: points.map((p) => ({ x: x(p.t), y: y(p.cents), lone: lone.has(p.t) })),
    gaps: facts.gaps.map((g) => ({ x1: x(g.from.t), x2: x(g.to.t) })),
  };
}

/** Index of the observation nearest a horizontal fraction (0..1) of the plot. */
export function nearestIndex(facts: SeriesFacts, fraction: number): number | null {
  const { points, first, last } = facts;
  if (!first || !last) return null;
  const span = last.t - first.t;
  if (span <= 0) return points.length - 1;
  const target = first.t + Math.min(1, Math.max(0, fraction)) * span;
  let best = 0;
  for (let i = 1; i < points.length; i += 1) {
    if (Math.abs(points[i].t - target) < Math.abs(points[best].t - target)) best = i;
  }
  return best;
}

/* ───────────────────────── Range marker ───────────────────────── */

export type MarkKey = 'low' | 'high' | 'current' | 'paid' | 'target' | 'offer';

export interface RangeInput {
  lowCents: number | null;
  highCents: number | null;
  currentCents: number | null;
  paidCents: number | null;
  targetCents: number | null;
  offerCents: number | null;
}

export interface RangeMark {
  key: MarkKey;
  cents: number;
  /** 0..1 along the common scale. */
  pos: number;
}

export type RangeScale =
  | { kind: 'empty' }
  | { kind: 'single'; cents: number; keys: MarkKey[] }
  | {
      kind: 'scale';
      minCents: number;
      maxCents: number;
      marks: RangeMark[];
      /** Observed low..high as positions, when both exist. */
      band: { from: number; to: number } | null;
    };

/**
 * Put every known figure on one scale. With no figures there is nothing to
 * draw; with a single distinct value there is no range, so it collapses to
 * that value and the names that share it.
 */
export function rangeScale(input: RangeInput): RangeScale {
  const entries: Array<[MarkKey, number | null]> = [
    ['low', input.lowCents],
    ['high', input.highCents],
    ['current', input.currentCents],
    ['paid', input.paidCents],
    ['target', input.targetCents],
    ['offer', input.offerCents],
  ];
  const present = entries.filter((e): e is [MarkKey, number] => e[1] != null && e[1] > 0);
  if (present.length === 0) return { kind: 'empty' };
  const values = present.map(([, c]) => c);
  const minCents = Math.min(...values);
  const maxCents = Math.max(...values);
  if (minCents === maxCents) {
    return { kind: 'single', cents: minCents, keys: present.map(([k]) => k) };
  }
  const pos = (c: number) => (c - minCents) / (maxCents - minCents);
  const { lowCents, highCents } = input;
  return {
    kind: 'scale',
    minCents,
    maxCents,
    marks: present
      .map(([key, cents]) => ({ key, cents, pos: pos(cents) }))
      .sort((a, b) => a.cents - b.cents),
    band:
      lowCents != null && highCents != null && lowCents > 0 && highCents > 0
        ? { from: pos(lowCents), to: pos(highCents) }
        : null,
  };
}

/* ───────────────────────── Seller's price ───────────────────────── */

export const CONDITIONS = [
  { key: 'NM', label: 'Near Mint' },
  { key: 'LP', label: 'Lightly Played' },
  { key: 'MP', label: 'Moderately Played' },
  { key: 'HP', label: 'Heavily Played' },
  { key: 'DMG', label: 'Damaged' },
] as const;

export type Condition = (typeof CONDITIONS)[number]['key'];

export function isCondition(value: string | null | undefined): value is Condition {
  return CONDITIONS.some((c) => c.key === value);
}

/** A quote within this share of the estimate is called fair, not good or high. */
export const NEAR_PCT = 3;

export interface OfferInput {
  askCents: number | null;
  shippingCents: number;
  condition: Condition;
  /** The Near Mint market estimate. The only condition the data covers. */
  basisCents: number | null;
  basisStale: boolean;
  lowCents: number | null;
  highCents: number | null;
  observations: number;
  /** Sold average for ungraded copies in any condition, when a guide has one. */
  anyConditionCents?: number | null;
}

export interface OfferVerdict {
  kind: 'need-quote' | 'no-basis' | 'under' | 'near' | 'over';
  /** False when the data cannot settle the question for this condition. */
  decided: boolean;
  allInCents: number | null;
  diffCents: number | null;
  diffPct: number | null;
  headline: string;
  notes: string[];
}

/** Cents as the app prints money everywhere else. */
export function money(cents: number): string {
  return formatCurrency(Math.abs(cents) / 100);
}

function band(diffCents: number, basisCents: number): 'under' | 'near' | 'over' {
  if (Math.abs(diffCents) * 100 <= NEAR_PCT * basisCents) return 'near';
  return diffCents < 0 ? 'under' : 'over';
}

/**
 * "Is the seller's price good for this copy?" answered only from what exists:
 * a Near Mint market estimate and the observed range. For a played copy the
 * data can prove an overpayment (a Near Mint price for a lesser card) but it
 * cannot prove a bargain, so that case is reported as undecided.
 */
export function judgeOffer(input: OfferInput): OfferVerdict {
  const { askCents, shippingCents, basisCents } = input;
  const label = CONDITIONS.find((c) => c.key === input.condition)?.label ?? 'Near Mint';
  if (askCents == null || askCents <= 0) {
    return {
      kind: 'need-quote',
      decided: false,
      allInCents: null,
      diffCents: null,
      diffPct: null,
      headline: 'Enter the seller’s price to set it, shipping included, against the estimate.',
      notes: [],
    };
  }
  const allInCents = askCents + Math.max(0, shippingCents);
  if (basisCents == null || basisCents <= 0) {
    return {
      kind: 'no-basis',
      decided: false,
      allInCents,
      diffCents: null,
      diffPct: null,
      headline: `No market price is on file for this print, so ${money(allInCents)} all in cannot be judged here.`,
      notes: [],
    };
  }

  const diffCents = allInCents - basisCents;
  const diffPct = (diffCents / basisCents) * 100;
  const kind = band(diffCents, basisCents);
  const pct = `${Math.abs(diffPct).toFixed(1)}%`;
  const gap = `${money(diffCents)} (${pct})`;
  const allIn = `${money(allInCents)} all in`;
  const nearMint = input.condition === 'NM';

  let headline: string;
  let decided = true;
  if (nearMint) {
    headline =
      kind === 'under'
        ? `Good for a Near Mint copy: ${allIn} is ${gap} under the estimate.`
        : kind === 'near'
          ? `Fair for a Near Mint copy: ${allIn} is within ${NEAR_PCT}% of the estimate.`
          : `High for a Near Mint copy: ${allIn} is ${gap} over the estimate.`;
  } else if (kind === 'under') {
    decided = false;
    headline = `No call: ${allIn} is ${gap} under Near Mint, and no ${label} prices are on file to say whether that discount is enough.`;
  } else {
    headline =
      kind === 'near'
        ? `Too much for a ${label} copy: ${allIn} is a Near Mint price.`
        : `Too much for a ${label} copy: ${allIn} is ${gap} over the Near Mint estimate.`;
  }

  const notes: string[] = [];
  if (
    shippingCents > 0 &&
    band(askCents - basisCents, basisCents) === 'under' &&
    kind !== 'under'
  ) {
    notes.push(`The apparent discount disappears after ${money(shippingCents)} shipping.`);
  }
  if (input.lowCents != null && allInCents < input.lowCents) {
    notes.push(
      `That is below every price observed for this print (low ${money(input.lowCents)}). Look closely at the copy before paying.`
    );
  } else if (input.highCents != null && allInCents > input.highCents) {
    notes.push(
      `That is above every price observed for this print (high ${money(input.highCents)}).`
    );
  }
  if (input.basisStale) notes.push('The estimate is more than 14 days old.');
  if (input.observations > 0 && input.observations < 5) {
    notes.push(
      `Only ${input.observations} observation${input.observations === 1 ? '' : 's'} on file, so the estimate is thin.`
    );
  }
  if (nearMint && kind === 'under') {
    notes.push('The discount only holds if the copy really is Near Mint.');
  }
  if (!nearMint && input.anyConditionCents != null && input.anyConditionCents > 0) {
    const side = allInCents <= input.anyConditionCents ? 'at or under' : 'over';
    notes.push(
      `Ungraded copies in any condition have sold for ${money(input.anyConditionCents)} on average; this quote is ${side} that. It is a guide, not a ${label} price.`
    );
  }

  return { kind, decided, allInCents, diffCents, diffPct, headline, notes };
}

/* ───────────────────────── Catalogue entry ───────────────────────── */

/** Feed names as stored, mapped to what a collector would recognise. */
export function sourceLabel(source: string | null | undefined): string {
  const map: Record<string, string> = {
    tcgcsv: 'TCGplayer daily file',
    tcgplayer: 'TCGplayer',
    tcgdex: 'TCGdex',
    catalog_fallback: 'Catalog snapshot',
    optcg: 'OPTCG',
    [CATALOG_READ]: 'Catalog price, read today',
    pricecharting_sold: 'PriceCharting sold',
  };
  if (!source || source === 'unknown') return 'Source not recorded';
  return map[source] ?? source.replace(/_/g, ' ');
}

/**
 * One Piece product names carry the print treatment in brackets:
 * "Monkey.D.Luffy (119) (Alternate Art) (Manga)". Split the character name
 * from the treatments and drop bracketed repeats of the card number.
 */
export function splitPrintName(name: string): { title: string; treatments: string[] } {
  const treatments: string[] = [];
  const isNumber = (s: string) => /^\d+$/.test(s) || /^[A-Z]{1,4}\d{0,2}-\d+$/i.test(s);
  let title = name.replace(/[([]([^)\]]*)[)\]]/g, (_, inner: string) => {
    const text = inner.trim();
    if (text && !isNumber(text)) treatments.push(text);
    return ' ';
  });
  title = title
    .replace(/\s+-\s+[A-Z]{1,4}\d{0,2}-\d+\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { title: title || name.trim(), treatments };
}

export interface PrintLike {
  name: string;
  number?: string | null;
  rarity?: string | null;
  language?: 'en' | 'ja';
  set?: { id?: string | null; name?: string | null; releaseDate?: string | null } | null;
}

export interface CatalogueEntry {
  title: string;
  setName: string | null;
  /** Set code as printed in catalogues: SWSH7, OP-05. */
  setCode: string | null;
  number: string | null;
  finish: string;
  edition: string | null;
  /** The caption after the title: set, number, finish, edition. */
  line: string[];
}

/** The caption under a plate, in the order a catalogue lists a print. */
export function catalogueEntry(
  card: PrintLike,
  opts: { onePiece: boolean; finishLabel?: string | null }
): CatalogueEntry {
  const setName = card.set?.name?.trim() || null;
  const setCode = card.set?.id ? card.set.id.toUpperCase() : null;
  const number = card.number?.trim() || null;
  if (opts.onePiece) {
    const { title, treatments } = splitPrintName(card.name);
    const finish = treatments.length ? treatments.join(', ') : 'Standard print';
    const edition = card.rarity ? `Rarity ${card.rarity}` : null;
    return {
      title,
      setName,
      setCode,
      number,
      finish,
      edition,
      line: [setName, number, finish, edition].filter((s): s is string => Boolean(s)),
    };
  }
  const raw = opts.finishLabel?.trim() || 'Standard';
  const first = /^1st edition/i.test(raw);
  const unlimited = /^unlimited/i.test(raw);
  const finish = raw.replace(/^(1st edition|unlimited)\s*/i, '').trim() || 'Standard';
  const year = card.set?.releaseDate?.slice(0, 4);
  const language = card.language === 'ja' ? 'Japanese' : 'English';
  const edition = [
    first ? '1st Edition' : unlimited ? 'Unlimited' : null,
    year && /^\d{4}$/.test(year) ? `${language}, ${year}` : language,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title: card.name.trim(),
    setName,
    setCode,
    number,
    finish,
    edition,
    line: [setName, number ? `No. ${number}` : null, finish, edition].filter((s): s is string =>
      Boolean(s)
    ),
  };
}

/** Which shelf plate is today's. Stable for a calendar day, in the reader's own time zone. */
export function plateOfDay(count: number, now: Date): number {
  if (count <= 0) return 0;
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY);
  return ((day % count) + count) % count;
}

export function toRoman(n: number): string {
  const table: Array<[number, string]> = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rest = Math.max(1, Math.floor(n));
  let out = '';
  for (const [value, glyph] of table) {
    while (rest >= value) {
      out += glyph;
      rest -= value;
    }
  }
  return out;
}

/** Small deterministic hash, used only to vary the fallback plate's geometry per print. */
export function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function shortDate(date: string | number, withYear = false): string {
  const t = typeof date === 'number' ? date : Date.parse(`${dayOf(date)}T12:00:00Z`);
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: withYear ? 'numeric' : undefined,
    timeZone: 'UTC',
  });
}
