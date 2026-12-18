/**
 * Per-series evidence counts for the data inventory. Pure: no I/O, no clock.
 *
 * A price table mostly repeats yesterday's mark, so row counts overstate what
 * was learned. These counts separate the rows from the information:
 *
 *   - independent price change: an observation whose price differs, to the
 *     cent, from the previous observation of the same series;
 *   - non-stale observation: an observation whose price changed (or first
 *     appeared) within the previous `STALE_AFTER_DAYS` days;
 *   - resolved window (horizon h): a decision observation whose forward label
 *     resolves under the shared forecast label policy, counted greedily
 *     without overlap (the next window starts at the previous outcome). This
 *     is the number of non-overlapping forward labels the series can supply;
 *   - moved window: a resolved window whose two prices differ.
 */

import { labelSeries } from '../labels/policy';

export const HORIZONS = [7, 30, 90, 180, 365] as const;
export type Horizon = (typeof HORIZONS)[number];
export const STALE_AFTER_DAYS = 7;

const DAY_MS = 86_400_000;

export interface Observation {
  /** Whole days since 1970-01-01 UTC. */
  day: number;
  /** Price in integer cents. */
  cents: number;
}

export interface SeriesStats {
  observations: number;
  firstDay: number;
  lastDay: number;
  priceChanges: number;
  nonStaleObservations: number;
  /** Observations divided by calendar days from first to last, inclusive. */
  coverage: number;
  medianCents: number;
  resolvedWindows: Record<Horizon, number>;
  movedWindows: Record<Horizon, number>;
}

export function dayNumber(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(ms) ? null : Math.floor(ms / DAY_MS);
}

export function isoDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function countWindows(
  points: Array<{ date: string; price: number }>,
  cents: number[],
  horizon: number
): { resolved: number; moved: number } {
  const labels = labelSeries(points, horizon);
  let resolved = 0;
  let moved = 0;
  let i = 0;
  while (i < labels.length) {
    const label = labels[i];
    if (label.status === 'resolved' && label.exitIndex > i) {
      resolved += 1;
      if (cents[label.exitIndex] !== cents[i]) moved += 1;
      i = label.exitIndex;
    } else {
      i += 1;
    }
  }
  return { resolved, moved };
}

/** `observations` must hold one usable price per day, sorted by day ascending. */
export function computeSeriesStats(observations: Observation[]): SeriesStats | null {
  if (observations.length === 0) return null;
  let priceChanges = 0;
  let nonStale = 0;
  let lastChangeDay = observations[0].day;
  for (let i = 0; i < observations.length; i++) {
    if (i > 0 && observations[i].cents !== observations[i - 1].cents) {
      priceChanges += 1;
      lastChangeDay = observations[i].day;
    }
    if (observations[i].day - lastChangeDay <= STALE_AFTER_DAYS) nonStale += 1;
  }
  const firstDay = observations[0].day;
  const lastDay = observations[observations.length - 1].day;
  const resolvedWindows = {} as Record<Horizon, number>;
  const movedWindows = {} as Record<Horizon, number>;
  const points = observations.map((o) => ({ date: isoDate(o.day), price: o.cents / 100 }));
  const cents = observations.map((o) => o.cents);
  for (const h of HORIZONS) {
    const { resolved, moved } = countWindows(points, cents, h);
    resolvedWindows[h] = resolved;
    movedWindows[h] = moved;
  }
  return {
    observations: observations.length,
    firstDay,
    lastDay,
    priceChanges,
    nonStaleObservations: nonStale,
    coverage: observations.length / (lastDay - firstDay + 1),
    medianCents: median(observations.map((o) => o.cents).sort((a, b) => a - b)),
    resolvedWindows,
    movedWindows,
  };
}

export const PRICE_TIERS = [
  'under $1',
  '$1 to $5',
  '$5 to $20',
  '$20 to $100',
  '$100 to $500',
  '$500 and up',
] as const;

/** Tier by the series' median price, with exact boundaries in cents. */
export function priceTier(medianCents: number): (typeof PRICE_TIERS)[number] {
  if (medianCents < 100) return PRICE_TIERS[0];
  if (medianCents < 500) return PRICE_TIERS[1];
  if (medianCents < 2000) return PRICE_TIERS[2];
  if (medianCents < 10000) return PRICE_TIERS[3];
  if (medianCents < 50000) return PRICE_TIERS[4];
  return PRICE_TIERS[5];
}

export const LIQUIDITY_PROXIES = [
  'single observation',
  'never changes',
  'changes on under 10% of observations',
  'changes on 10% to 50% of observations',
  'changes on over 50% of observations',
] as const;

/**
 * A stand-in for liquidity when no sales or volume are recorded: how often the
 * mark moves. It is a proxy for activity, not a count of sales.
 */
export function liquidityProxy(stats: SeriesStats): (typeof LIQUIDITY_PROXIES)[number] {
  if (stats.observations < 2) return LIQUIDITY_PROXIES[0];
  if (stats.priceChanges === 0) return LIQUIDITY_PROXIES[1];
  const rate = stats.priceChanges / (stats.observations - 1);
  if (rate < 0.1) return LIQUIDITY_PROXIES[2];
  if (rate <= 0.5) return LIQUIDITY_PROXIES[3];
  return LIQUIDITY_PROXIES[4];
}

export interface CohortRow {
  key: string;
  seriesSampled: number;
  /** Sampled count scaled by the sampling stride; equals the sample when nothing was sampled. */
  seriesEstimated: number;
  observationsSampled: number;
  observationsEstimated: number;
  firstDate: string;
  lastDate: string;
  independentPriceChanges: number;
  seriesWithAnyChange: number;
  nonStaleObservations: number;
  /** Non-stale observations as a share of all observations. */
  nonStaleShare: number;
  medianObservationsPerSeries: number;
  medianSpanDays: number;
  /** Share of series-days between each series' first and last date with no observation. */
  missingShare: number;
  effectiveSample: Array<{
    horizonDays: Horizon;
    /** Non-overlapping resolved windows summed over sampled series. */
    resolvedWindows: number;
    movedWindows: number;
    seriesWithWindow: number;
    /** Whole horizons that fit between the cohort's first and last date. */
    dateBlocks: number;
  }>;
}

interface CohortAccumulator {
  series: number;
  observations: number;
  firstDay: number;
  lastDay: number;
  changes: number;
  seriesWithChange: number;
  nonStale: number;
  spanDays: number;
  obsPerSeries: number[];
  spans: number[];
  resolved: Record<Horizon, number>;
  moved: Record<Horizon, number>;
  seriesWithWindow: Record<Horizon, number>;
}

function zeroByHorizon(): Record<Horizon, number> {
  return { 7: 0, 30: 0, 90: 0, 180: 0, 365: 0 };
}

/** Sums series stats into cohorts keyed by any label. */
export class CohortTable {
  private readonly cohorts = new Map<string, CohortAccumulator>();

  add(key: string, stats: SeriesStats): void {
    let c = this.cohorts.get(key);
    if (!c) {
      c = {
        series: 0,
        observations: 0,
        firstDay: stats.firstDay,
        lastDay: stats.lastDay,
        changes: 0,
        seriesWithChange: 0,
        nonStale: 0,
        spanDays: 0,
        obsPerSeries: [],
        spans: [],
        resolved: zeroByHorizon(),
        moved: zeroByHorizon(),
        seriesWithWindow: zeroByHorizon(),
      };
      this.cohorts.set(key, c);
    }
    c.series += 1;
    c.observations += stats.observations;
    c.firstDay = Math.min(c.firstDay, stats.firstDay);
    c.lastDay = Math.max(c.lastDay, stats.lastDay);
    c.changes += stats.priceChanges;
    if (stats.priceChanges > 0) c.seriesWithChange += 1;
    c.nonStale += stats.nonStaleObservations;
    const span = stats.lastDay - stats.firstDay + 1;
    c.spanDays += span;
    c.obsPerSeries.push(stats.observations);
    c.spans.push(span);
    for (const h of HORIZONS) {
      c.resolved[h] += stats.resolvedWindows[h];
      c.moved[h] += stats.movedWindows[h];
      if (stats.resolvedWindows[h] > 0) c.seriesWithWindow[h] += 1;
    }
  }

  /** `stride` is the sampling stride: 1 when every series was read. */
  rows(stride: number, order?: readonly string[]): CohortRow[] {
    const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
    const rows = [...this.cohorts.entries()].map(([key, c]): CohortRow => {
      const sortedObs = [...c.obsPerSeries].sort((a, b) => a - b);
      const sortedSpans = [...c.spans].sort((a, b) => a - b);
      return {
        key,
        seriesSampled: c.series,
        seriesEstimated: c.series * stride,
        observationsSampled: c.observations,
        observationsEstimated: c.observations * stride,
        firstDate: isoDate(c.firstDay),
        lastDate: isoDate(c.lastDay),
        independentPriceChanges: c.changes,
        seriesWithAnyChange: c.seriesWithChange,
        nonStaleObservations: c.nonStale,
        nonStaleShare: round4(c.nonStale / c.observations),
        medianObservationsPerSeries: median(sortedObs),
        medianSpanDays: median(sortedSpans),
        missingShare: round4(1 - c.observations / c.spanDays),
        effectiveSample: HORIZONS.map((h) => ({
          horizonDays: h,
          resolvedWindows: c.resolved[h],
          movedWindows: c.moved[h],
          seriesWithWindow: c.seriesWithWindow[h],
          dateBlocks: Math.floor((c.lastDay - c.firstDay) / h),
        })),
      };
    });
    const rank = (key: string) => {
      const i = order ? order.indexOf(key) : -1;
      return i === -1 ? Number.MAX_SAFE_INTEGER : i;
    };
    return rows.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
  }
}

/**
 * Deterministic systematic sample: every `stride`-th id of the sorted list,
 * starting at `seed % stride`. The same ids come back for the same inputs.
 */
export function systematicSample(
  sortedIds: string[],
  target: number,
  seed: number
): { ids: string[]; stride: number } {
  if (target <= 0 || sortedIds.length <= target) return { ids: sortedIds, stride: 1 };
  const stride = Math.ceil(sortedIds.length / target);
  const offset = ((seed % stride) + stride) % stride;
  const ids: string[] = [];
  for (let i = offset; i < sortedIds.length; i += stride) ids.push(sortedIds[i]);
  return { ids, stride };
}
