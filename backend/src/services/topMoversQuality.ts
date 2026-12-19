/**
 * Quality helpers for /top-movers — keep gradual market moves, drop data cliffs.
 */

export type MarketSource =
  | 'tcgdex'
  | 'tcgdex_ja'
  | 'cardmarket'
  | 'pricecharting_raw'
  | 'catalog_fallback'
  | 'tcgcsv'
  | string;

/** Prefer live TCGdex snapshots over catalog fallback / legacy tcgcsv. */
export const SOURCE_PRIORITY: MarketSource[] = [
  'tcgdex',
  'tcgdex_ja',
  'cardmarket',
  'pricecharting_raw',
  'catalog_fallback',
  'tcgcsv',
];

/** SQL fragment: lower rank is the preferred feed. Column must be a trusted identifier. */
export function sqlSourceRankCase(column: string): string {
  const whens = SOURCE_PRIORITY.map((source, index) => `WHEN '${source}' THEN ${index}`).join(' ');
  return `CASE ${column} ${whens} ELSE ${SOURCE_PRIORITY.length} END`;
}

export const DISPLAY_PRICE_SOURCE_SQL = SOURCE_PRIORITY.map((source) => `'${source}'`).join(', ');

/**
 * Feeds used to rank raw top movers, in preference order.
 * Both endpoints of a window must come from the SAME feed — never TCGdex-today
 * vs catalog-last-month (that is the Rayquaza -99% bug). TCGdex is last-resort
 * so 24h still has quotes when TCGPlayer catalog/csv did not move.
 */
export const MOVER_FEED_SOURCES = ['catalog_fallback', 'tcgcsv', 'tcgdex'] as const;
export type MoverFeedSource = (typeof MOVER_FEED_SOURCES)[number];

export interface PricePointLite {
  date: string;
  price: number;
}

export interface GradualMoveOptions {
  /** Max allowed |%| between consecutive quotes (e.g. 50). */
  cliffPct: number;
  /** Minimum quotes in the window (inclusive of endpoints). */
  minPoints: number;
}

export function sourceRank(source: string): number {
  const idx = SOURCE_PRIORITY.indexOf(source);
  return idx === -1 ? SOURCE_PRIORITY.length : idx;
}

/** Pick the highest-priority source row from a set sharing the same key. */
export function pickPreferredSourceRow<
  T extends {
    source: string;
    price?: number | null;
    marketPrice?: number | null;
    lowPrice?: number | null;
  },
>(rows: T[]): T | null {
  if (rows.length === 0) return null;
  return [...rows].sort(
    (a, b) =>
      Number(quoteContradictsOwnLow(a)) - Number(quoteContradictsOwnLow(b)) ||
      sourceRank(a.source) - sourceRank(b.source)
  )[0];
}

/**
 * A market under a third of the same quote's lowest listing means the feed
 * priced a different product. Such rows lose to any self-consistent source.
 */
export function quoteContradictsOwnLow(row: {
  price?: number | null;
  marketPrice?: number | null;
  lowPrice?: number | null;
}): boolean {
  const low = Number(row.lowPrice ?? 0);
  if (!(low > 0)) return false;
  const market = Number(row.marketPrice ?? row.price ?? 0);
  return market > 0 && market < low / 3;
}

/**
 * True when the series looks like a gradual move (no single discontinuous cliff).
 * Points are sorted by date; same-date duplicates keep the last price.
 */
export function isGradualMove(
  points: PricePointLite[],
  { cliffPct, minPoints }: GradualMoveOptions
): boolean {
  if (!points.length) return false;

  const byDate = new Map<string, number>();
  for (const p of points) {
    if (p.price <= 0) continue;
    byDate.set(p.date, p.price);
  }

  const sorted = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, price]) => ({ date, price }));

  if (sorted.length < minPoints) return false;

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1].price;
    if (prev <= 0) return false;
    const stepPct = (Math.abs(sorted[i].price - prev) / prev) * 100;
    if (stepPct > cliffPct) return false;
  }

  return true;
}

export function cliffPctForPeriod(days: number): number {
  return days <= 1 ? 75 : 50;
}

export function minPointsForPeriod(days: number): number {
  return days <= 1 ? 2 : 3;
}

/**
 * True when the last print is a one-day spike off a flat baseline.
 * 24h movers only have two endpoints, so a 61% TCGdex glitch looks "gradual"
 * under cliffPct=75 even though the chart (stable catalog/prior tcgdex) is flat.
 */
export function isIsolatedEndpointSpike(
  points: PricePointLite[],
  options?: { lookback?: number; stablePct?: number; spikePct?: number }
): boolean {
  const lookback = options?.lookback ?? 6;
  const stablePct = options?.stablePct ?? 20;
  const spikePct = options?.spikePct ?? 40;

  const byDate = new Map<string, number>();
  for (const p of points) {
    if (p.price > 0) byDate.set(p.date, p.price);
  }
  const sorted = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (sorted.length < 3) return false;

  const last = sorted[sorted.length - 1][1];
  const prev = sorted[sorted.length - 2][1];
  if (prev <= 0) return false;
  const endPct = (Math.abs(last - prev) / prev) * 100;
  if (endPct < spikePct) return false;

  const baseline = sorted.slice(Math.max(0, sorted.length - 1 - lookback), sorted.length - 1);
  if (baseline.length < 2) return false;
  for (let i = 1; i < baseline.length; i++) {
    const from = baseline[i - 1][1];
    const to = baseline[i][1];
    if (from <= 0) return false;
    if ((Math.abs(to - from) / from) * 100 > stablePct) return false;
  }
  return true;
}

/**
 * Soft ceiling on endpoint-to-endpoint |%| before path filtering.
 * Without this, the candidate pool fills with data-error cliffs (e.g. +100000%)
 * and gradual filtering rejects every gainer for 7d/30d windows.
 */
export function maxEndpointChangePctForPeriod(days: number): number {
  if (days <= 1) return 200;
  // Compound headroom under cliffPct with ~daily steps, hard-capped for sanity.
  const cliff = cliffPctForPeriod(days);
  const steps = Math.min(Math.max(days, minPointsForPeriod(days) - 1), 10);
  const compounded = (Math.pow(1 + cliff / 100, steps) - 1) * 100;
  return Math.min(compounded, 400);
}

export function calendarDaysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/** Require a real lookback so 30d is not just an 8-day window relabeled. */
export function minSpanDaysForPeriod(days: number): number {
  if (days <= 1) return 1;
  if (days <= 7) return 3;
  return Math.max(14, Math.floor(days * 0.5));
}

/** True when a print moved enough to be worth path-checking for data cliffs. */
export function isLoudMover(
  currentPrice: number,
  previousPrice: number,
  changePercent: number,
  opts: { absDollar: number; absPct: number }
): boolean {
  return (
    Math.abs(currentPrice - previousPrice) >= opts.absDollar ||
    Math.abs(changePercent) >= opts.absPct
  );
}

/** First feed that has a quote at both ends of the window. */
export function pickLockedFeedSource(
  currentSources: Iterable<string>,
  prevSources: Iterable<string>
): MoverFeedSource | null {
  const current = new Set(currentSources);
  const prev = new Set(prevSources);
  for (const source of MOVER_FEED_SOURCES) {
    if (current.has(source) && prev.has(source)) return source;
  }
  return null;
}

/** Cardmarket EUR finishes are a different series, not TCGPlayer USD. */
export function isUsdMoverFinish(
  subTypeName?: string | null,
  uniqueIdentifier?: string | null
): boolean {
  const subtype = (subTypeName || '').toLowerCase();
  if (subtype.includes('cardmarket')) return false;
  const uid = (uniqueIdentifier || '').toLowerCase();
  if (uid.endsWith('|cardmarket') || uid.endsWith('|cardmarketholo')) return false;
  return true;
}

/* ------------------------------------------------------------------------- *
 * Window tolerance
 * ------------------------------------------------------------------------- */

export interface WindowTolerance {
  /** Requested window in calendar days. */
  days: number;
  /** Shortest actual span that may still be shown under this window. */
  minElapsedDays: number;
  /** Longest actual span that may still be shown under this window. */
  maxElapsedDays: number;
  /** How many days a feed's as-of may trail the freshest feed and still be ranked beside it. */
  asOfLagDays: number;
}

/**
 * Feeds skip weekends, holidays and failed loads, so the baseline is the
 * eligible snapshot closest to "as-of minus N days" inside a stated band:
 *
 *   window   allowed elapsed   as-of lag between feeds
 *   24h      1 to 3 days       0
 *   7d       5 to 10 days      1
 *   30d      24 to 39 days     3
 *   90d      72 to 117 days    9
 *
 * (under = 20% of the window, over = 30% with a 2-day minimum.) The span
 * actually used is returned with every mover, never the requested label alone.
 */
export function windowToleranceForPeriod(days: number): WindowTolerance {
  const window = Math.max(1, Math.round(days));
  const under = window <= 1 ? 0 : Math.ceil(window * 0.2);
  const over = Math.max(2, Math.ceil(window * 0.3));
  return {
    days: window,
    minElapsedDays: Math.max(1, window - under),
    maxElapsedDays: window + over,
    asOfLagDays: window <= 1 ? 0 : Math.max(1, Math.floor(window / 10)),
  };
}

/* ------------------------------------------------------------------------- *
 * Snapshot days: complete, partial, carried forward, change of price basis
 * ------------------------------------------------------------------------- */

/** A day needs this share of the reference sample to count as a full load. */
export const SNAPSHOT_MIN_COVERAGE = 0.7;
/**
 * A day whose prices differ from an earlier day on fewer than this share of
 * overlapping prints is that earlier day copied forward, not a new observation.
 * Measured on production data: a copied day differs on 0 to 0.005% of prints,
 * the quietest genuine refresh on 0.5%.
 */
export const CARRY_FORWARD_MAX_CHANGED_RATIO = 0.002;
/** Earlier snapshot days each day is compared against when looking for a copy. */
export const CARRY_FORWARD_LOOKBACK = 6;
/**
 * Between two genuine snapshots of one feed, the share of prints (over $1)
 * moving more than 30% stays near 0.1% after a few days and 4% after a month.
 * A share far above that is not the market: the feed changed what it reports
 * (a backfill from another archive, a different price field). Days on either
 * side of such a break are never compared with each other.
 */
export const BASIS_BREAK_MOVE_RATIO = 0.3;
export const BASIS_BREAK_MIN_SHARE = 0.02;
export const BASIS_BREAK_SHARE_PER_DAY = 0.004;
/** Overlapping prints over $1 needed before a break is called. */
export const BASIS_BREAK_MIN_OVERLAP = 30;

export interface SnapshotDayVerdict {
  date: string;
  /** Share of the reference sample priced on this day (0 to 1). */
  coverage: number;
  complete: boolean;
  carriedForward: boolean;
  /** Earliest earlier day this one duplicates, when carried forward. */
  copyOf: string | null;
  /** Complete and a genuine observation: usable as a window endpoint. */
  eligible: boolean;
  /**
   * Days sharing a number report prices on the same basis and may be compared.
   * A copied day takes the number of the day it repeats.
   */
  regime: number;
  /** True on the first genuine day after the feed changed what it reports. */
  basisBreak: boolean;
}

function largeMoveShare(
  later: ReadonlyMap<string, number>,
  earlier: ReadonlyMap<string, number>
): { overlap: number; share: number } {
  let overlap = 0;
  let large = 0;
  for (const [key, cents] of later) {
    const before = earlier.get(key);
    if (before === undefined || before < 100 || cents < 100) continue;
    overlap += 1;
    if (Math.abs(cents - before) / before > BASIS_BREAK_MOVE_RATIO) large += 1;
  }
  return { overlap, share: overlap > 0 ? large / overlap : 0 };
}

function isBasisBreak(
  later: ReadonlyMap<string, number>,
  earlier: ReadonlyMap<string, number>,
  gapDays: number
): boolean {
  const { overlap, share } = largeMoveShare(later, earlier);
  if (overlap < BASIS_BREAK_MIN_OVERLAP) return false;
  return share > Math.max(BASIS_BREAK_MIN_SHARE, BASIS_BREAK_SHARE_PER_DAY * gapDays);
}

/**
 * Classify each day of one feed from a sample of its series.
 * `sampleByDate` maps a date to the sampled series priced that day (integer
 * cents); `sampleSize` is the number of sampled series.
 */
export function classifySnapshotDays(
  sampleByDate: ReadonlyMap<string, ReadonlyMap<string, number>>,
  sampleSize: number
): SnapshotDayVerdict[] {
  const dates = [...sampleByDate.keys()]
    .filter((date) => (sampleByDate.get(date)?.size ?? 0) > 0)
    .sort((a, b) => a.localeCompare(b));
  const verdicts: SnapshotDayVerdict[] = [];
  /** Last genuine day of each regime, newest regime last. */
  const regimeTails: Array<{ regime: number; date: string }> = [];
  let nextRegime = 0;

  for (let i = 0; i < dates.length; i++) {
    const date = dates[i];
    const today = sampleByDate.get(date)!;
    const coverage = sampleSize > 0 ? today.size / sampleSize : 0;

    let copyIndex = -1;
    for (let j = Math.max(0, i - CARRY_FORWARD_LOOKBACK); j < i; j++) {
      const earlier = sampleByDate.get(dates[j])!;
      let overlap = 0;
      let changed = 0;
      for (const [key, cents] of today) {
        const before = earlier.get(key);
        if (before === undefined) continue;
        overlap += 1;
        if (before !== cents) changed += 1;
      }
      if (overlap > 0 && changed / overlap < CARRY_FORWARD_MAX_CHANGED_RATIO) {
        copyIndex = j;
        break;
      }
    }

    const complete = coverage >= SNAPSHOT_MIN_COVERAGE;
    const carriedForward = copyIndex !== -1;
    let regime: number;
    let basisBreak = false;
    if (carriedForward) {
      regime = verdicts[copyIndex].regime;
    } else if (regimeTails.length === 0) {
      regime = nextRegime++;
      regimeTails.push({ regime, date });
    } else {
      const current = regimeTails[regimeTails.length - 1];
      const consistentWith = (tail: { date: string }) =>
        !isBasisBreak(today, sampleByDate.get(tail.date)!, calendarDaysBetween(tail.date, date));
      if (consistentWith(current)) {
        regime = current.regime;
        current.date = date;
      } else {
        basisBreak = true;
        // A feed that returns to an earlier basis rejoins it instead of starting a third.
        const earlier = [...regimeTails]
          .slice(0, -1)
          .reverse()
          .find((tail) => consistentWith(tail));
        if (earlier) {
          regime = earlier.regime;
          regimeTails.splice(regimeTails.indexOf(earlier), 1);
          regimeTails.push({ regime, date });
        } else {
          regime = nextRegime++;
          regimeTails.push({ regime, date });
        }
      }
    }

    verdicts.push({
      date,
      coverage: Math.round(coverage * 1000) / 1000,
      complete,
      carriedForward,
      // A copy of a copy points at the original observation.
      copyOf: carriedForward ? (verdicts[copyIndex].copyOf ?? dates[copyIndex]) : null,
      eligible: complete && !carriedForward,
      regime,
      basisBreak,
    });
  }
  return verdicts;
}

export type LatestDayIssue = 'carried_forward' | 'incomplete' | 'basis_break' | null;

export interface WindowSnapshotChoice {
  /**
   * Latest complete, genuinely observed day that has a comparable baseline for
   * this window; when no day has one, simply the latest such day.
   */
  asOfDate: string | null;
  /** Eligible baseline days inside the tolerance band and on the same price basis, best first. */
  baselineDates: string[];
  /** Latest day with any rows, even if unusable. */
  latestSeenDate: string | null;
  /** Why the latest seen day is not the as-of, when it is not. */
  latestDayIssue: LatestDayIssue;
  /** Days after the as-of that were only copies. */
  carriedForwardDays: number;
  /** Days after the as-of that were partial loads. */
  incompleteDays: number;
  /** Coverage of the newest partial load after the as-of, when there is one. */
  newestIncompleteCoverage: number | null;
  /** Genuine, complete days after the as-of that this window cannot compare yet. */
  uncomparableDays: number;
  /** First day after the as-of on a different price basis. */
  basisBreakDate: string | null;
  /** Nearest eligible day before the band, to explain a missing baseline. */
  nearestEarlierDate: string | null;
}

function baselinesFor(
  asOf: SnapshotDayVerdict,
  eligible: readonly SnapshotDayVerdict[],
  days: number
): string[] {
  const tolerance = windowToleranceForPeriod(days);
  const inBand = eligible
    .filter((v) => v.regime === asOf.regime)
    .map((v) => ({ date: v.date, elapsed: calendarDaysBetween(v.date, asOf.date) }))
    .filter((c) => c.elapsed >= tolerance.minElapsedDays && c.elapsed <= tolerance.maxElapsedDays);
  inBand.sort(
    (a, b) =>
      Math.abs(a.elapsed - tolerance.days) - Math.abs(b.elapsed - tolerance.days) ||
      b.elapsed - a.elapsed
  );
  return inBand.map((c) => c.date);
}

/** Pick one feed's endpoints for a window from its classified days. */
export function chooseWindowSnapshots(
  verdicts: readonly SnapshotDayVerdict[],
  days: number
): WindowSnapshotChoice {
  const sorted = [...verdicts].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.length ? sorted[sorted.length - 1] : null;
  const eligible = sorted.filter((v) => v.eligible);

  let asOf: SnapshotDayVerdict | null = null;
  let baselineDates: string[] = [];
  for (let i = eligible.length - 1; i >= 0; i--) {
    const dates = baselinesFor(eligible[i], eligible, days);
    if (dates.length > 0) {
      asOf = eligible[i];
      baselineDates = dates;
      break;
    }
  }
  if (!asOf && eligible.length) asOf = eligible[eligible.length - 1];

  const after = asOf ? sorted.filter((v) => v.date > asOf.date) : sorted;
  const incompleteAfter = after.filter((v) => !v.complete);
  const otherBasis = asOf ? after.find((v) => !v.carriedForward && v.regime !== asOf.regime) : null;
  const latestDayIssue: LatestDayIssue =
    !latest || (asOf && latest.date === asOf.date)
      ? null
      : latest.carriedForward
        ? 'carried_forward'
        : !latest.complete
          ? 'incomplete'
          : asOf && latest.regime !== asOf.regime
            ? 'basis_break'
            : null;

  const choice: WindowSnapshotChoice = {
    asOfDate: asOf?.date ?? null,
    baselineDates,
    latestSeenDate: latest?.date ?? null,
    latestDayIssue,
    carriedForwardDays: after.filter((v) => v.carriedForward).length,
    incompleteDays: incompleteAfter.length,
    newestIncompleteCoverage: incompleteAfter.length
      ? incompleteAfter[incompleteAfter.length - 1].coverage
      : null,
    uncomparableDays: after.filter((v) => v.eligible).length,
    basisBreakDate: otherBasis?.date ?? null,
    nearestEarlierDate: null,
  };
  if (asOf && baselineDates.length === 0) {
    const tolerance = windowToleranceForPeriod(days);
    const earlier = eligible.filter(
      (v) => calendarDaysBetween(v.date, asOf.date) > tolerance.maxElapsedDays
    );
    choice.nearestEarlierDate = earlier.length ? earlier[earlier.length - 1].date : null;
  }
  return choice;
}

/* ------------------------------------------------------------------------- *
 * Independent confirmation
 * ------------------------------------------------------------------------- */

export interface IndependentObservation {
  source: string;
  /** Same-feed change over the same endpoints, in percent. */
  changePercent: number;
}

/**
 * A sudden move is believable when a second feed, measured against its own
 * earlier quote, moved the same way by at least half as much. A copy of the
 * primary feed cannot confirm it, and neither can a feed that did not move.
 */
export function confirmingObservation(
  primarySource: string,
  primaryChangePercent: number,
  others: readonly IndependentObservation[]
): IndependentObservation | null {
  if (!Number.isFinite(primaryChangePercent) || primaryChangePercent === 0) return null;
  for (const other of others) {
    if (other.source === primarySource) continue;
    if (!Number.isFinite(other.changePercent)) continue;
    if (Math.sign(other.changePercent) !== Math.sign(primaryChangePercent)) continue;
    if (Math.abs(other.changePercent) >= Math.abs(primaryChangePercent) * 0.5) return other;
  }
  return null;
}
