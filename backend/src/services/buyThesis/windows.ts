/**
 * Calendar-window measurements over a quote series, anchored at a cutoff day.
 *
 * Every window here is a span of calendar days ending on the cutoff, never
 * "the last N rows": a card quoted weekly and a card quoted daily get the same
 * 90 days. A change is reported only when two different quotes sit close enough
 * to both ends of the window; otherwise it is unknown.
 */

import {
  computeVolatility,
  type MovingAverages,
  type PriceChanges,
  type RecoveryMetrics,
  type VolatilityMetrics,
} from '../marketAnalyzer';
import { dayToIsoDate } from './clock';
import { mad, percentile, round2 } from './stats';

export interface DailyQuote {
  /** Whole days since 1970-01-01 UTC. */
  day: number;
  date: string;
  price: number;
  volume: number | null;
}

export interface Dispersion {
  min: number;
  max: number;
  /** Interquartile range in dollars. */
  iqr: number;
  /** Median absolute deviation in dollars. */
  mad: number;
  /** Standard deviation as a percentage of the mean. */
  coefficientOfVariationPct: number;
}

export interface WindowEvidence {
  windowDays: number;
  startDate: string;
  endDate: string;
  /** Quotes inside the window that were known by the cutoff. */
  observations: number;
  /**
   * Separate price levels in sequence: one for the first quote plus one for
   * each quote that differs from the one before it. A price repeated for 40
   * days is one independent observation, not 40.
   */
  independentObservations: number;
  distinctPrices: number;
  firstObservationDate: string | null;
  lastObservationDate: string | null;
  dispersion: Dispersion | null;
  /** The 10th and 90th percentiles are the same price to the cent. */
  concentrated: boolean;
  /** Share of quotes at the most common price, 0..1. */
  modalShare: number | null;
  modalPrice: number | null;
}

/** Quotes on the `days` calendar days ending on (and including) the cutoff day. */
export function windowQuotes(series: DailyQuote[], asOfDay: number, days: number): DailyQuote[] {
  const from = asOfDay - days + 1;
  return series.filter((q) => q.day >= from && q.day <= asOfDay);
}

/** Latest quote on or before `day`. `series` must be sorted by day ascending. */
export function quoteAtOrBefore(series: DailyQuote[], day: number): DailyQuote | null {
  for (let i = series.length - 1; i >= 0; i--) {
    if (series[i].day <= day) return series[i];
  }
  return null;
}

/**
 * How far a quote may sit from the day it stands in for. A quarter of the
 * window, at least three days, so weekly series still resolve a 7-day change.
 */
export function windowTolerance(windowDays: number): number {
  return Math.max(3, Math.round(windowDays * 0.25));
}

export function movingAveragesAsOf(series: DailyQuote[], asOfDay: number): MovingAverages {
  const mean = (days: number): number | null => {
    const quotes = windowQuotes(series, asOfDay, days);
    if (quotes.length === 0) return null;
    return quotes.reduce((sum, q) => sum + q.price, 0) / quotes.length;
  };
  return { ma7: mean(7), ma30: mean(30), ma90: mean(90) };
}

/**
 * Percentage change over the trailing N calendar days. Unknown (null) unless a
 * quote exists near the cutoff, a different and earlier quote exists near the
 * start of the window, and both are within tolerance. A quote that simply
 * stopped updating never reads as a 0% change.
 */
export function priceChangesAsOf(series: DailyQuote[], asOfDay: number): PriceChanges {
  const latest = quoteAtOrBefore(series, asOfDay);
  const change = (days: number): number | null => {
    if (!latest) return null;
    const tolerance = windowTolerance(days);
    if (asOfDay - latest.day > tolerance) return null;
    const startDay = asOfDay - days;
    const reference = quoteAtOrBefore(series, startDay);
    if (!reference || reference.day >= latest.day) return null;
    if (startDay - reference.day > tolerance) return null;
    return ((latest.price - reference.price) / reference.price) * 100;
  };
  return {
    change7d: change(7),
    change30d: change(30),
    change90d: change(90),
    change180d: change(180),
    change1y: change(365),
  };
}

/** Fewest quotes in 30 days for a measured (rather than assumed) volatility. */
export const MIN_VOLATILITY_QUOTES = 7;

export function volatilityAsOf(
  series: DailyQuote[],
  asOfDay: number
): { volatility: VolatilityMetrics; observed: boolean } {
  const quotes = windowQuotes(series, asOfDay, 30);
  return {
    volatility: computeVolatility(
      quotes.map((q) => ({ date: q.date, price: q.price })),
      30
    ),
    observed: quotes.length >= MIN_VOLATILITY_QUOTES,
  };
}

export function recoveryAsOf(series: DailyQuote[], asOfDay: number): RecoveryMetrics {
  const window90 = windowQuotes(series, asOfDay, 90);
  if (window90.length < 14) {
    return {
      recentDrop: null,
      hasStabilized: false,
      daysSinceBottom: null,
      priorRecoveryPattern: false,
    };
  }

  const current = window90[window90.length - 1];
  let peak = window90[0];
  let bottom = window90[0];
  for (const q of window90) {
    if (q.price > peak.price) peak = q;
    if (q.price < bottom.price) bottom = q;
  }
  const recentDrop = ((current.price - peak.price) / peak.price) * 100;

  const window10 = windowQuotes(series, asOfDay, 10);
  const hasStabilized =
    window10.length >= 3 &&
    Math.abs(window10[window10.length - 1].price - window10[0].price) / window10[0].price < 0.05;

  // Earlier 60-day stretches that fell more than 10% and then came back.
  let priorRecoveryPattern = false;
  const firstDay = series[0].day;
  const lastDay = series[series.length - 1].day;
  for (let start = firstDay; start + 60 <= lastDay && !priorRecoveryPattern; start += 30) {
    const segment = series.filter((q) => q.day >= start && q.day < start + 60);
    if (segment.length < 2) continue;
    let segPeak = segment[0].price;
    let segTrough = segment[0].price;
    for (const q of segment) {
      if (q.price > segPeak) segPeak = q.price;
      if (q.price < segTrough) segTrough = q.price;
    }
    if (((segTrough - segPeak) / segPeak) * 100 >= -10) continue;
    const after = quoteAtOrBefore(series, start + 60);
    if (after && ((after.price - segTrough) / segTrough) * 100 > 10) priorRecoveryPattern = true;
  }

  return {
    recentDrop,
    hasStabilized,
    daysSinceBottom: asOfDay - bottom.day,
    priorRecoveryPattern,
  };
}

/**
 * Percentage moves between consecutive quotes. A move across a gap longer than
 * `maxGapDays` is a re-quote after silence, not a spike, and is left out.
 */
export function consecutiveMoves(
  series: DailyQuote[],
  maxGapDays: number
): Array<{ day: number; movePct: number }> {
  const moves: Array<{ day: number; movePct: number }> = [];
  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1];
    const curr = series[i];
    if (curr.day - prev.day > maxGapDays) continue;
    moves.push({ day: curr.day, movePct: ((curr.price - prev.price) / prev.price) * 100 });
  }
  return moves;
}

export function describeWindow(
  series: DailyQuote[],
  asOfDay: number,
  windowDays: number
): WindowEvidence {
  const quotes = windowQuotes(series, asOfDay, windowDays);
  const prices = quotes.map((q) => q.price);
  const base = {
    windowDays,
    startDate: dayToIsoDate(asOfDay - windowDays + 1),
    endDate: dayToIsoDate(asOfDay),
    observations: quotes.length,
  };
  if (quotes.length === 0) {
    return {
      ...base,
      independentObservations: 0,
      distinctPrices: 0,
      firstObservationDate: null,
      lastObservationDate: null,
      dispersion: null,
      concentrated: false,
      modalShare: null,
      modalPrice: null,
    };
  }

  // Compare in whole cents so float noise never counts as a price change.
  const cents = prices.map((p) => Math.round(p * 100));
  let independent = 1;
  for (let i = 1; i < cents.length; i++) {
    if (cents[i] !== cents[i - 1]) independent += 1;
  }
  const counts = new Map<number, number>();
  for (const c of cents) counts.set(c, (counts.get(c) ?? 0) + 1);
  let modalCents = cents[0];
  let modalCount = 0;
  for (const [c, n] of counts) {
    if (n > modalCount || (n === modalCount && c < modalCents)) {
      modalCents = c;
      modalCount = n;
    }
  }

  const mean = prices.reduce((a, b) => a + b, 0) / prices.length;
  const variance = prices.reduce((a, p) => a + (p - mean) ** 2, 0) / prices.length;
  const p10 = percentile(prices, 0.1) as number;
  const p90 = percentile(prices, 0.9) as number;

  return {
    ...base,
    independentObservations: independent,
    distinctPrices: counts.size,
    firstObservationDate: quotes[0].date,
    lastObservationDate: quotes[quotes.length - 1].date,
    dispersion: {
      min: round2(Math.min(...prices)),
      max: round2(Math.max(...prices)),
      iqr: round2((percentile(prices, 0.75) as number) - (percentile(prices, 0.25) as number)),
      mad: round2(mad(prices) ?? 0),
      coefficientOfVariationPct: mean > 0 ? round2((Math.sqrt(variance) / mean) * 100) : 0,
    },
    concentrated: Math.round(p10 * 100) === Math.round(p90 * 100),
    modalShare: modalCount / cents.length,
    modalPrice: modalCents / 100,
  };
}
