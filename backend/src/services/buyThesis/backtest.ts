/**
 * Walk-forward recommendation backtest with no future leakage.
 * At each as-of date the analysis is pinned to that date (its clock, windows
 * and staleness all read from it), then forward 7/30/90d returns are measured
 * by category.
 *
 * Outcomes come from the shared forecast label policy: a quote inside the
 * horizon-relative window around the target day resolves the label, anything
 * else is missing (or immature when the window is still open at the end of the
 * series) and is never scored as a return.
 */

import type { PricePoint } from '../marketAnalyzer';
import { labelSeries, type SeriesLabel } from '../../research/labels/policy';
import { analyzeBuyThesis } from './analyze';
import { dayToIsoDate, toDayNumber } from './clock';
import { median, round2 } from './stats';
import type { BuyCategory, CardMeta, ScoreWeights } from './types';

export interface BacktestHorizonStats {
  horizonDays: 7 | 30 | 90;
  sampleSize: number;
  hitRate: number | null;
  medianReturn: number | null;
  meanReturn: number | null;
  downsideMedian: number | null;
  /** Fraction of returns < 0 */
  lossRate: number | null;
  /** Sample dates whose outcome window closed with no usable quote in it. */
  missing: number;
  /** Sample dates whose outcome window was still open at the end of the series. */
  immature: number;
}

export interface CategoryBacktestRow {
  category: BuyCategory;
  horizons: BacktestHorizonStats[];
}

export interface BuyThesisBacktestResult {
  cardId: string;
  sampleDates: number;
  byCategory: CategoryBacktestRow[];
  overall: BacktestHorizonStats[];
}

interface Unresolved {
  missing: number;
  immature: number;
}

const HORIZONS = [7, 30, 90] as const;
type BacktestHorizon = (typeof HORIZONS)[number];

function summarizeReturns(
  returns: number[],
  horizonDays: BacktestHorizon,
  unresolved: Unresolved
): BacktestHorizonStats {
  if (returns.length === 0) {
    return {
      horizonDays,
      sampleSize: 0,
      hitRate: null,
      medianReturn: null,
      meanReturn: null,
      downsideMedian: null,
      lossRate: null,
      ...unresolved,
    };
  }
  const hits = returns.filter((r) => r > 0).length;
  const losses = returns.filter((r) => r < 0);
  return {
    horizonDays,
    sampleSize: returns.length,
    hitRate: round2(hits / returns.length),
    medianReturn: round2(median(returns) ?? 0),
    meanReturn: round2(returns.reduce((a, b) => a + b, 0) / returns.length),
    downsideMedian: losses.length ? round2(median(losses) ?? 0) : null,
    lossRate: round2(losses.length / returns.length),
    ...unresolved,
  };
}

/**
 * Positive categories for hit-rate: strong_buy, buy (expect positive forward return).
 * Avoid/high_risk: hit = forward return negative (correctly avoiding).
 */
function isHit(category: BuyCategory, ret: number): boolean {
  if (category === 'strong_buy' || category === 'buy') return ret > 0;
  if (category === 'avoid' || category === 'high_risk') return ret < 0;
  return ret >= -0.02; // watch/hold: not a large loss
}

export function backtestBuyThesis(input: {
  meta: CardMeta;
  priceHistory: PricePoint[];
  weights?: Partial<ScoreWeights>;
  /** Step between evaluation dates */
  stepDays?: number;
  minHistoryPoints?: number;
}): BuyThesisBacktestResult {
  const stepDays = input.stepDays ?? 7;
  const minHistory = input.minHistoryPoints ?? 14;
  const byDay = new Map<number, PricePoint & { day: number }>();
  for (const p of input.priceHistory) {
    const day = toDayNumber(p.date);
    const price = p.marketPrice ?? p.price;
    if (day == null || !(price > 0)) continue;
    byDay.set(day, { ...p, date: dayToIsoDate(day), day });
  }
  const sorted = [...byDay.values()].sort((a, b) => a.day - b.day);
  const series = sorted.map((p) => ({ date: p.date, price: p.marketPrice ?? p.price }));
  const labels = {} as Record<BacktestHorizon, SeriesLabel[]>;
  for (const h of HORIZONS) labels[h] = labelSeries(series, h);

  type Buckets = Record<BacktestHorizon, number[]>;
  type Counts = Record<BacktestHorizon, Unresolved>;
  const emptyBuckets = (): Buckets => ({ 7: [], 30: [], 90: [] });
  const emptyCounts = (): Counts => ({
    7: { missing: 0, immature: 0 },
    30: { missing: 0, immature: 0 },
    90: { missing: 0, immature: 0 },
  });
  const byCat = new Map<BuyCategory, { returns: Buckets; unresolved: Counts }>();
  const overall = emptyBuckets();
  const overallUnresolved = emptyCounts();
  let sampleDates = 0;

  const lastIdx = sorted.length - 1;
  for (let i = minHistory; i < lastIdx; i += 1) {
    if ((sorted[i].day - sorted[minHistory].day) % stepDays !== 0) continue;

    const analysis = analyzeBuyThesis({
      meta: input.meta,
      priceHistory: sorted.slice(0, i + 1),
      weights: input.weights,
      asOf: sorted[i].date,
    });

    sampleDates += 1;
    if (!byCat.has(analysis.category)) {
      byCat.set(analysis.category, { returns: emptyBuckets(), unresolved: emptyCounts() });
    }
    const bucket = byCat.get(analysis.category)!;

    for (const h of HORIZONS) {
      const label = labels[h][i];
      if (label.status !== 'resolved' || label.realizedReturn == null) {
        const kind = label.status === 'immature' ? 'immature' : 'missing';
        bucket.unresolved[h][kind] += 1;
        overallUnresolved[h][kind] += 1;
        continue;
      }
      bucket.returns[h].push(label.realizedReturn);
      overall[h].push(label.realizedReturn);
    }
  }

  const byCategory: CategoryBacktestRow[] = [...byCat.entries()].map(([category, bucket]) => {
    // Recompute hit rates per category
    const horizons = HORIZONS.map((h) => {
      const base = summarizeReturns(bucket.returns[h], h, bucket.unresolved[h]);
      if (bucket.returns[h].length === 0) return base;
      const hits = bucket.returns[h].filter((r) => isHit(category, r)).length;
      return { ...base, hitRate: round2(hits / bucket.returns[h].length) };
    });
    return { category, horizons };
  });

  return {
    cardId: input.meta.cardId,
    sampleDates,
    byCategory,
    overall: HORIZONS.map((h) => summarizeReturns(overall[h], h, overallUnresolved[h])),
  };
}
