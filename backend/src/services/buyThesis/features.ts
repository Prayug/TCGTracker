/**
 * Feature extraction from price history + graded/pop context.
 * Only measurable fields — no invented popularity metrics.
 *
 * Everything is measured at the analysis cutoff (`clock`): windows are calendar
 * days ending on the cutoff, staleness and release age count to the cutoff, and
 * a quote counts only if it was known by then.
 */

import {
  findSupportResistance,
  type PricePoint,
  type MovingAverages,
  type PriceChanges,
  type VolatilityMetrics,
  type RecoveryMetrics,
  type SupportResistance,
} from '../marketAnalyzer';
import { availabilityAt, toDayNumber, dayToIsoDate, type AnalysisClock } from './clock';
import { percentile, trimmedMean, robustZ, round2 } from './stats';
import {
  consecutiveMoves,
  describeWindow,
  movingAveragesAsOf,
  priceChangesAsOf,
  recoveryAsOf,
  volatilityAsOf,
  windowQuotes,
  type DailyQuote,
  type WindowEvidence,
} from './windows';
import type { GradedContext, CardMeta, DatedPricePoint } from './types';

/** A jump across a longer silence is a re-quote, not a spike. */
const MAX_SPIKE_GAP_DAYS = 7;

export interface PriceAvailability {
  counted: number;
  /** Counted quotes that carried an explicit first-seen time. */
  withFirstSeen: number;
  /** Dated after the cutoff. */
  excludedAfterCutoff: number;
  /** Dated before the cutoff but first seen after it. */
  excludedLateArriving: number;
  /** No usable date or price. */
  excludedUndatable: number;
}

export interface BuyThesisFeatures {
  /** Cutoff calendar day every measurement below is anchored to. */
  asOfDate: string;
  priceHistory: PricePoint[];
  currentPrice: number | null;
  historyLength: number;
  spanDays: number;
  lastDate: string | null;
  /** Days from the last known quote to the cutoff. */
  daysSinceLastQuote: number | null;
  movingAverages: MovingAverages;
  priceChanges: PriceChanges;
  volatility: VolatilityMetrics;
  /**
   * False when there were too few quotes in 30 days to measure volatility and
   * `volatility` holds a deliberately elevated stand-in instead.
   */
  volatilityObserved: boolean;
  recovery: RecoveryMetrics;
  supportResistance: SupportResistance;
  /** Trimmed-mean fair value proxy from the 90 calendar days to the cutoff */
  trimmedFairValue: number | null;
  medianPrice90d: number | null;
  p10Price: number | null;
  p90Price: number | null;
  /** How much evidence sits behind the 90-day figures, and how spread out it is. */
  window90: WindowEvidence;
  avgVolume30d: number | null;
  volumeSpikeRatio: number | null;
  /** Largest move between consecutive quotes in the 14 days to the cutoff */
  maxSpike14d: number | null;
  robustSpikeZ: number | null;
  sourceCount: number;
  sourceSpreadPct: number | null;
  /** Days from set release to the cutoff; 0 while the set is still unreleased. */
  setAgeDays: number | null;
  /** Days from the cutoff to release when the set had not released yet. */
  daysUntilRelease: number | null;
  availability: PriceAvailability;
  graded: GradedContext | null;
  meta: CardMeta;
}

/**
 * Keep the quotes known by the cutoff, one per calendar day (the last one given
 * for a day wins), sorted oldest first.
 */
export function quotesKnownAt(
  points: DatedPricePoint[],
  clock: AnalysisClock
): { series: DailyQuote[]; availability: PriceAvailability } {
  const availability: PriceAvailability = {
    counted: 0,
    withFirstSeen: 0,
    excludedAfterCutoff: 0,
    excludedLateArriving: 0,
    excludedUndatable: 0,
  };
  const byDay = new Map<number, { quote: DailyQuote; firstSeen: boolean }>();
  for (const p of points) {
    const day = toDayNumber(p.date);
    const price = p.marketPrice ?? p.price;
    if (day == null || !(price > 0) || !Number.isFinite(price)) {
      availability.excludedUndatable += 1;
      continue;
    }
    if (day > clock.asOfDay) {
      availability.excludedAfterCutoff += 1;
      continue;
    }
    const hasFirstSeen = p.availableAt != null;
    if (hasFirstSeen) {
      const known = availabilityAt(clock, p.availableAt);
      if (known === 'after_cutoff') {
        availability.excludedLateArriving += 1;
        continue;
      }
      if (known === 'undated') {
        availability.excludedUndatable += 1;
        continue;
      }
    }
    byDay.set(day, {
      quote: { day, date: dayToIsoDate(day), price, volume: p.volume ?? null },
      firstSeen: hasFirstSeen,
    });
  }
  const kept = [...byDay.values()].sort((a, b) => a.quote.day - b.quote.day);
  availability.counted = kept.length;
  availability.withFirstSeen = kept.filter((k) => k.firstSeen).length;
  return { series: kept.map((k) => k.quote), availability };
}

function releaseAge(
  releaseDate: string | null | undefined,
  clock: AnalysisClock
): { setAgeDays: number | null; daysUntilRelease: number | null } {
  const releaseDay = toDayNumber(releaseDate);
  if (releaseDay == null) return { setAgeDays: null, daysUntilRelease: null };
  const age = clock.asOfDay - releaseDay;
  return age >= 0
    ? { setAgeDays: age, daysUntilRelease: null }
    : { setAgeDays: 0, daysUntilRelease: -age };
}

export function extractFeatures(input: {
  priceHistory: DatedPricePoint[];
  meta: CardMeta;
  clock: AnalysisClock;
  graded?: GradedContext | null;
  /** Same-day quotes from alternate sources for inconsistency check */
  alternateSourcePrices?: number[];
  /** Dated alternate-source quotes; only those on the latest quote's day and known by the cutoff count. */
  alternateSourceQuotes?: DatedPricePoint[];
}): BuyThesisFeatures {
  const { clock } = input;
  const { series, availability } = quotesKnownAt(input.priceHistory, clock);
  const asOfDay = clock.asOfDay;

  const last = series.length > 0 ? series[series.length - 1] : null;
  const first = series.length > 0 ? series[0] : null;
  const currentPrice = last ? last.price : null;
  const spanDays = first && last ? last.day - first.day : 0;
  const daysSinceLastQuote = last ? asOfDay - last.day : null;

  const recentPrices = windowQuotes(series, asOfDay, 90).map((q) => q.price);
  const trimmedFairValue = trimmedMean(recentPrices, 0.1);
  const medianPrice90d = percentile(recentPrices, 0.5);
  const p10Price = percentile(recentPrices, 0.1);
  const p90Price = percentile(recentPrices, 0.9);

  const window30 = windowQuotes(series, asOfDay, 30);
  const volumes = window30.map((q) => q.volume ?? 0).filter((v) => v > 0);
  const avgVolume30d =
    volumes.length > 0 ? volumes.reduce((a, b) => a + b, 0) / volumes.length : null;
  const lastVol = last && last.day > asOfDay - 30 ? last.volume : null;
  const volumeSpikeRatio =
    avgVolume30d != null && avgVolume30d > 0 && lastVol != null && lastVol > 0
      ? lastVol / avgVolume30d
      : null;

  const allMoves = consecutiveMoves(series, MAX_SPIKE_GAP_DAYS);
  const recentMoves = allMoves.filter((m) => m.day > asOfDay - 14);
  const maxSpike14d =
    recentMoves.length > 0 ? Math.max(...recentMoves.map((m) => Math.abs(m.movePct))) : null;
  const lastMove = recentMoves.length > 0 ? recentMoves[recentMoves.length - 1].movePct : null;
  const robustSpikeZ =
    lastMove != null && allMoves.length >= 10
      ? robustZ(
          lastMove,
          allMoves.map((m) => m.movePct)
        )
      : null;

  const datedAlternates: number[] = [];
  if (last) {
    for (const q of input.alternateSourceQuotes ?? []) {
      if (toDayNumber(q.date) !== last.day) continue;
      if (q.availableAt != null && availabilityAt(clock, q.availableAt) !== 'known') continue;
      datedAlternates.push(q.marketPrice ?? q.price);
    }
  }
  const alts = [...(input.alternateSourcePrices ?? []), ...datedAlternates].filter((p) => p > 0);
  let sourceSpreadPct: number | null = null;
  if (currentPrice != null && currentPrice > 0 && alts.length > 0) {
    const all = [currentPrice, ...alts];
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    sourceSpreadPct = hi > 0 ? ((hi - lo) / hi) * 100 : null;
  }

  const priceHistory: PricePoint[] = series.map((q) => ({
    date: q.date,
    price: q.price,
    marketPrice: q.price,
    ...(q.volume != null ? { volume: q.volume } : {}),
  }));
  const { volatility, observed: volatilityObserved } = volatilityAsOf(series, asOfDay);

  return {
    asOfDate: clock.asOfDate,
    priceHistory,
    currentPrice,
    historyLength: series.length,
    spanDays,
    lastDate: last ? last.date : null,
    daysSinceLastQuote,
    movingAverages: movingAveragesAsOf(series, asOfDay),
    priceChanges: priceChangesAsOf(series, asOfDay),
    volatility,
    volatilityObserved,
    recovery: recoveryAsOf(series, asOfDay),
    supportResistance: findSupportResistance(priceHistory),
    trimmedFairValue: trimmedFairValue != null ? round2(trimmedFairValue) : null,
    medianPrice90d: medianPrice90d != null ? round2(medianPrice90d) : null,
    p10Price: p10Price != null ? round2(p10Price) : null,
    p90Price: p90Price != null ? round2(p90Price) : null,
    window90: describeWindow(series, asOfDay, 90),
    avgVolume30d: avgVolume30d != null ? round2(avgVolume30d) : null,
    volumeSpikeRatio: volumeSpikeRatio != null ? round2(volumeSpikeRatio) : null,
    maxSpike14d: maxSpike14d != null ? round2(maxSpike14d) : null,
    robustSpikeZ: robustSpikeZ != null ? round2(robustSpikeZ) : null,
    sourceCount: 1 + alts.length,
    sourceSpreadPct: sourceSpreadPct != null ? round2(sourceSpreadPct) : null,
    ...releaseAge(input.meta.setReleaseDate, clock),
    availability,
    graded: input.graded ?? null,
    meta: input.meta,
  };
}
