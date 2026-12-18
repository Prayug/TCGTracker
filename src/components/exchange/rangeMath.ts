/**
 * Pure arithmetic shared by the kit: money in integer cents, observed series,
 * the ruled range scale, the family log scale and decimation. Nothing here
 * reads a clock or a random source.
 */

export interface Obs {
  /** ISO day, YYYY-MM-DD (a time suffix is ignored). */
  date: string;
  /** Dollars, as the price service delivers them. */
  price: number;
  source?: string;
}

export type Condition = 'NM' | 'LP' | 'MP' | 'HP' | 'DMG';

export const CONDITIONS: Array<{ key: Condition; label: string }> = [
  { key: 'NM', label: 'Near Mint' },
  { key: 'LP', label: 'Lightly Played' },
  { key: 'MP', label: 'Moderately Played' },
  { key: 'HP', label: 'Heavily Played' },
  { key: 'DMG', label: 'Damaged' },
];

/** A quote within this share of the basis is the going price, not a deal or a premium. */
export const NEAR_BASIS = 0.03;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Dollars to cents. Missing, non-finite and non-positive prices are unknown, never zero. */
export function toCents(dollars: number | null | undefined): number | null {
  if (dollars == null || !Number.isFinite(dollars) || dollars <= 0) return null;
  return Math.round(dollars * 100);
}

/** Parse what a person types for a price ("1,900", "$1900.5") into cents. Empty or invalid is null. */
export function parseMoney(text: string): number | null {
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{0,2}))?$/.exec(text.trim());
  if (!m || (m[1] == null && !m[2])) return null;
  const whole = Number((m[1] ?? '0').replace(/,/g, ''));
  const frac = Number((m[2] ?? '').padEnd(2, '0') || '0');
  const cents = whole * 100 + frac;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Exact money from cents. Cents are always shown unless the figure is a whole amount of $10,000 or more. */
export function money(cents: number, opts: { signed?: boolean } = {}): string {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  const frac = abs % 100;
  const body =
    abs >= 1_000_000 && frac === 0 ? `$${whole}` : `$${whole}.${String(frac).padStart(2, '0')}`;
  if (!opts.signed) return body;
  return cents > 0 ? `+${body}` : cents < 0 ? `-${body}` : body;
}

/** Axis label: short, no cents once they stop mattering. */
export function axisMoney(cents: number): string {
  const d = cents / 100;
  if (d >= 10_000) return `$${(d / 1000).toFixed(d >= 100_000 || d % 1000 === 0 ? 0 : 1)}k`;
  if (d >= 100 || Number.isInteger(d)) return `$${Math.round(d).toLocaleString('en-US')}`;
  return `$${d.toFixed(2)}`;
}

export function isoDay(date: string): string {
  return date.slice(0, 10);
}

/** Whole days since the epoch for an ISO day; NaN when the date is not a day. */
export function dayNumber(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return Number.NaN;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
}

/** "Dec 18" or "Dec 18, 2026"; locale-independent so tests and screenshots agree. */
export function shortDate(date: string, withYear = false): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return date;
  const label = `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`;
  return withYear ? `${label}, ${m[1]}` : label;
}

/** Observations with a real day and a positive price, oldest first, one per day (last wins). */
export function cleanSeries(obs: Obs[]): Obs[] {
  const byDay = new Map<string, Obs>();
  for (const o of obs) {
    const day = isoDay(o.date);
    if (Number.isNaN(dayNumber(day)) || toCents(o.price) == null) continue;
    byDay.set(day, { ...o, date: day });
  }
  return [...byDay.values()].sort((a, b) => dayNumber(a.date) - dayNumber(b.date));
}

/** The trailing `days` of a clean series, measured back from its own last observation. */
export function windowSeries(series: Obs[], days: number | null): Obs[] {
  const last = series[series.length - 1];
  if (!last || days == null) return series;
  const from = dayNumber(last.date) - days;
  return series.filter((o) => dayNumber(o.date) >= from);
}

export interface Gap {
  from: string;
  to: string;
  days: number;
}

export interface SeriesStats {
  count: number;
  first: Obs;
  last: Obs;
  low: Obs;
  high: Obs;
  /** Distinct prices observed. 1 means the series is flat. */
  unique: number;
  spanDays: number;
  /** Stretches longer than `gapDays` with nothing observed. */
  gaps: Gap[];
  sources: string[];
}

export function seriesStats(series: Obs[], gapDays = 7): SeriesStats | null {
  if (series.length === 0) return null;
  let low = series[0];
  let high = series[0];
  const prices = new Set<number>();
  const sources = new Set<string>();
  const gaps: Gap[] = [];
  series.forEach((o, i) => {
    const c = toCents(o.price) as number;
    prices.add(c);
    if (o.source) sources.add(o.source);
    if (c < (toCents(low.price) as number)) low = o;
    if (c > (toCents(high.price) as number)) high = o;
    const prev = series[i - 1];
    if (prev) {
      const days = dayNumber(o.date) - dayNumber(prev.date);
      if (days > gapDays) gaps.push({ from: prev.date, to: o.date, days });
    }
  });
  const first = series[0];
  const last = series[series.length - 1];
  return {
    count: series.length,
    first,
    last,
    low,
    high,
    unique: prices.size,
    spanDays: dayNumber(last.date) - dayNumber(first.date),
    gaps,
    sources: [...sources],
  };
}

export type VerdictKind =
  | 'none'
  | 'no-basis'
  | 'under-range'
  | 'under'
  | 'at'
  | 'over'
  | 'over-range';

export interface Verdict {
  kind: VerdictKind;
  /** Quote plus shipping. */
  totalCents: number | null;
  diffCents: number | null;
  /** Signed share of the basis, e.g. -0.114. */
  pct: number | null;
  observed: number;
  /** Observed days priced above / below the total. */
  daysAbove: number;
  daysBelow: number;
  /** The quote alone beats the basis but the shipped total does not. */
  shippingErasesDiscount: boolean;
}

export function judge(input: {
  askCents: number | null;
  shippingCents: number | null;
  basisCents: number | null;
  observedCents: number[];
}): Verdict {
  const { askCents, basisCents, observedCents } = input;
  const shipping = input.shippingCents ?? 0;
  const blank: Verdict = {
    kind: 'none',
    totalCents: null,
    diffCents: null,
    pct: null,
    observed: observedCents.length,
    daysAbove: 0,
    daysBelow: 0,
    shippingErasesDiscount: false,
  };
  if (askCents == null || askCents <= 0) return blank;
  const total = askCents + shipping;
  const daysAbove = observedCents.filter((c) => c > total).length;
  const daysBelow = observedCents.filter((c) => c < total).length;
  if (basisCents == null)
    return { ...blank, kind: 'no-basis', totalCents: total, daysAbove, daysBelow };
  const diff = total - basisCents;
  const pct = diff / basisCents;
  const n = observedCents.length;
  // Two different observed prices are the least that makes "the range" mean anything.
  const ranged = new Set(observedCents).size >= 2;
  let kind: VerdictKind;
  if (ranged && daysAbove === n) kind = 'under-range';
  else if (ranged && daysBelow === n) kind = 'over-range';
  else if (Math.abs(pct) <= NEAR_BASIS) kind = 'at';
  else kind = pct < 0 ? 'under' : 'over';
  return {
    kind,
    totalCents: total,
    diffCents: diff,
    pct,
    observed: n,
    daysAbove,
    daysBelow,
    shippingErasesDiscount: shipping > 0 && askCents < basisCents && total >= basisCents,
  };
}

export function pctLabel(pct: number): string {
  const v = Math.abs(pct * 100);
  return `${v >= 100 ? Math.round(v).toLocaleString('en-US') : v.toFixed(1)}%`;
}

export interface VerdictCopy {
  headline: string;
  lines: string[];
}

/** The answer in words. Every clause is backed by a number in the verdict. */
export function verdictCopy(
  v: Verdict,
  ctx: {
    basisCents: number | null;
    basisDate: string | null;
    low: Obs | null;
    high: Obs | null;
    condition: Condition;
    shippingCents: number | null;
  }
): VerdictCopy {
  if (v.kind === 'none' || v.totalCents == null) {
    return { headline: 'Is the seller’s price good for this copy?', lines: [] };
  }
  const total = money(v.totalCents);
  const shipped = (ctx.shippingCents ?? 0) > 0 ? `${total} shipped` : total;
  if (v.kind === 'no-basis' || ctx.basisCents == null || v.pct == null || v.diffCents == null) {
    return {
      headline: `Nothing on file to hold ${shipped} against`,
      lines: [
        'This print has no market price here yet, so there is no honest answer. Unknown is not $0.',
      ],
    };
  }
  const basis = `${money(ctx.basisCents)}${ctx.basisDate ? ` basis of ${shortDate(ctx.basisDate)}` : ' basis'}`;
  const gap = `${money(Math.abs(v.diffCents))} (${pctLabel(v.pct)})`;
  const lines: string[] = [];
  let headline: string;
  switch (v.kind) {
    case 'under-range':
      headline = `${shipped} is under every price observed here`;
      lines.push(
        `${gap} below the ${basis}${ctx.low ? `; the lowest of ${v.observed} observed days was ${money(toCents(ctx.low.price) as number)} on ${shortDate(ctx.low.date)}` : ''}.`,
        'Confirm it is this exact print and finish before you pay.'
      );
      break;
    case 'over-range':
      headline = `${shipped} is above every price observed here`;
      lines.push(
        `${gap} over the ${basis}${ctx.high ? `; the highest of ${v.observed} observed days was ${money(toCents(ctx.high.price) as number)} on ${shortDate(ctx.high.date)}` : ''}.`
      );
      break;
    case 'under':
      headline = `${shipped} is ${pctLabel(v.pct)} under the basis`;
      lines.push(
        `${money(Math.abs(v.diffCents))} below the ${basis}. The price was higher on ${v.daysAbove} of ${v.observed} observed days.`
      );
      break;
    case 'over':
      headline = `${shipped} is ${pctLabel(v.pct)} over the basis`;
      lines.push(
        `${money(Math.abs(v.diffCents))} above the ${basis}. The price was lower on ${v.daysBelow} of ${v.observed} observed days.`
      );
      break;
    default:
      headline = `${shipped} is the going price`;
      lines.push(
        `Within ${Math.round(NEAR_BASIS * 100)}% of the ${basis} (${money(v.diffCents, { signed: true })}).`
      );
  }
  if (v.shippingErasesDiscount) {
    lines.push(`The discount disappears after ${money(ctx.shippingCents ?? 0)} shipping.`);
  }
  if (ctx.condition !== 'NM') {
    const label = CONDITIONS.find((c) => c.key === ctx.condition)?.label ?? ctx.condition;
    const share = Math.round((v.totalCents / ctx.basisCents) * 100);
    lines.push(
      `The basis is a Near Mint price and no ${label} prices are on file for this print: this asks ${share}% of Near Mint, and the wear is yours to judge.`
    );
  }
  return { headline, lines };
}

export interface Scale {
  min: number;
  max: number;
  /** Labelled ticks, in cents. */
  ticks: number[];
  /** Spacing of the unlabelled ruler marks, in cents. */
  minor: number;
  /** Every value is the same: there is no range to draw. */
  collapsed: boolean;
}

/** A ruler that contains every value, with round labelled ticks. Null when there is nothing to place. */
export function buildScale(
  valuesCents: Array<number | null | undefined>,
  targetTicks = 5
): Scale | null {
  const values = valuesCents.filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  if (values.length === 0) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (lo === hi) return { min: lo, max: hi, ticks: [lo], minor: 0, collapsed: true };
  const raw = (hi - lo) / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = Math.max(1, Math.round((norm > 5 ? 10 : norm > 2 ? 5 : norm > 1 ? 2 : 1) * mag));
  const pad = (hi - lo) * 0.06;
  const min = Math.max(0, Math.floor((lo - pad) / step) * step);
  const max = Math.ceil((hi + pad) / step) * step;
  const ticks: number[] = [];
  for (let t = min; t <= max; t += step) ticks.push(t);
  return { min, max, ticks, minor: step / 5, collapsed: false };
}

/** Position of a value on the scale, 0 to 100. A collapsed scale puts everything in the middle. */
export function scalePct(scale: Scale, cents: number): number {
  if (scale.collapsed || scale.max === scale.min) return 50;
  return Math.min(100, Math.max(0, ((cents - scale.min) / (scale.max - scale.min)) * 100));
}

/**
 * Stack marker labels so none overlap: each label goes on the lowest row where it
 * clears the labels already there. Returns the row per key (0 is nearest the rule).
 */
export function stackLabels(
  labels: Array<{ key: string; center: number; width: number }>,
  gap = 8
): Record<string, number> {
  const rows: Array<Array<[number, number]>> = [];
  const out: Record<string, number> = {};
  for (const l of labels) {
    const from = l.center - l.width / 2 - gap / 2;
    const to = l.center + l.width / 2 + gap / 2;
    let row = 0;
    while (rows[row]?.some(([a, b]) => from < b && to > a)) row += 1;
    (rows[row] ??= []).push([from, to]);
    out[l.key] = row;
  }
  return out;
}

export type MarkTone = 'basis' | 'ask' | 'paid' | 'target' | 'comp';

/** A figure placed on the rule (and drawn as a level on the chart). */
export interface Mark {
  key: string;
  /** Short word on the flag. */
  label: string;
  cents: number;
  tone: MarkTone;
  /** One sentence shown when the flag is focused or hovered. */
  detail: string;
}

/* ───────────────────────── Family scale ───────────────────────── */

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

/** Two-digit frame number, as printed on a film edge. */
export function frameNo(index: number): string {
  return String(index + 1).padStart(2, '0');
}

/**
 * Where a sideways strip should scroll so that `range` (content pixels from
 * the strip's start) is fully in view, moving as little as possible; null when
 * it already is. When the range is wider than the view, its start wins. The
 * result is clamped to [0, maxScroll].
 */
export function revealScroll(
  view: { scrollLeft: number; width: number },
  range: { start: number; end: number },
  maxScroll = Number.POSITIVE_INFINITY
): number | null {
  let next: number | null = null;
  if (range.start < view.scrollLeft) next = range.start;
  else if (range.end > view.scrollLeft + view.width)
    next = Math.min(range.start, range.end - view.width);
  if (next == null) return null;
  next = Math.max(0, Math.min(maxScroll, Math.round(next)));
  return Math.abs(next - view.scrollLeft) < 1 ? null : next;
}

/* ───────────────────────── Decimation ───────────────────────── */

/**
 * Thin a clean series (oldest first) to about `maxPoints` for drawing without
 * changing what it says: the first and last observation, the global low and
 * high, both edges of every gap longer than `gapDays`, and each time bucket's
 * first, lowest, highest and last observation are always kept.
 */
export function decimate<T extends Obs>(series: T[], maxPoints: number, gapDays = 7): T[] {
  if (maxPoints < 4 || series.length <= maxPoints) return series;
  const keep = new Set<number>([0, series.length - 1]);
  const t0 = dayNumber(series[0].date);
  const span = Math.max(1, dayNumber(series[series.length - 1].date) - t0);
  const buckets = Math.max(1, Math.floor(maxPoints / 4));
  let lo = 0;
  let hi = 0;
  const seen = new Map<number, { first: number; last: number; min: number; max: number }>();
  series.forEach((p, i) => {
    if (p.price < series[lo].price) lo = i;
    if (p.price > series[hi].price) hi = i;
    const day = dayNumber(p.date);
    if (i > 0 && day - dayNumber(series[i - 1].date) > gapDays) {
      keep.add(i - 1);
      keep.add(i);
    }
    const b = Math.min(buckets - 1, Math.floor(((day - t0) / span) * buckets));
    const cur = seen.get(b);
    if (!cur) seen.set(b, { first: i, last: i, min: i, max: i });
    else {
      cur.last = i;
      if (p.price < series[cur.min].price) cur.min = i;
      if (p.price > series[cur.max].price) cur.max = i;
    }
  });
  keep.add(lo);
  keep.add(hi);
  for (const b of seen.values()) [b.first, b.last, b.min, b.max].forEach((i) => keep.add(i));
  return [...keep].sort((a, b) => a - b).map((i) => series[i]);
}

/** Roman numerals for plate and shelf numbers (1 to 3999); anything else is printed as digits. */
export function toRoman(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 3999) return String(n);
  const table: Array<[number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rest = n;
  let out = '';
  for (const [value, mark] of table) {
    while (rest >= value) {
      out += mark;
      rest -= value;
    }
  }
  return out;
}
