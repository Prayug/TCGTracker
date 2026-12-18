/**
 * Evidence gating at the analysis cutoff.
 *
 * Each supporting input (graded prices, population, forecast, peers, news) is
 * kept only if it can be shown to have been known by the cutoff. For a named
 * cutoff, inputs with no date at all are left out: an undated "current" price
 * could have been fetched yesterday and would leak into a historical read.
 */

import { ageInDays, availabilityAt, parseStamp, type AnalysisClock, type Stamp } from './clock';
import type { PeerCard } from './comparables';
import type {
  EvidenceUse,
  GradedContext,
  NewsInContext,
  PredictionSignalInput,
  ThesisNewsItem,
} from './types';

/** A forecast older than this at the cutoff describes a different starting price. */
export const MAX_FORECAST_AGE_DAYS = 14;

interface Gate {
  use: EvidenceUse;
  ageDays: number | null;
}

function gate(clock: AnalysisClock, stamp: Stamp, allowUndated: boolean): Gate {
  const known = availabilityAt(clock, stamp);
  if (known === 'after_cutoff') return { use: 'excluded_after_cutoff', ageDays: null };
  if (known === 'undated') {
    return { use: allowUndated ? 'used' : 'excluded_undated', ageDays: null };
  }
  return { use: 'used', ageDays: ageInDays(clock, stamp) };
}

export interface GatedGraded {
  graded: GradedContext | null;
  prices: Gate;
  population: Gate;
  /** Something undated was let through (live reads only). */
  usedUndated: boolean;
}

export function gateGraded(
  graded: GradedContext | null | undefined,
  clock: AnalysisClock,
  allowUndated: boolean
): GatedGraded {
  const none: Gate = { use: 'not_supplied', ageDays: null };
  if (!graded) return { graded: null, prices: none, population: none, usedUndated: false };

  const hasPrices =
    graded.rawPrice != null ||
    graded.psa10Price != null ||
    graded.psa9Price != null ||
    graded.soldListings != null ||
    graded.listedCount != null;
  const hasPopulation = graded.psa10Pop != null || graded.psaTotalPop != null;

  const prices = hasPrices ? gate(clock, graded.observedAt, allowUndated) : none;
  const population = hasPopulation
    ? gate(clock, graded.populationObservedAt ?? graded.observedAt, allowUndated)
    : none;

  const keepPrices = prices.use === 'used';
  const keepPopulation = population.use === 'used';
  if (!keepPrices && !keepPopulation) {
    return { graded: null, prices, population, usedUndated: false };
  }

  return {
    graded: {
      ...graded,
      rawPrice: keepPrices ? graded.rawPrice : null,
      psa10Price: keepPrices ? graded.psa10Price : null,
      psa9Price: keepPrices ? graded.psa9Price : null,
      gradingFeeEstimate: keepPrices ? graded.gradingFeeEstimate : null,
      soldListings: keepPrices ? graded.soldListings : null,
      listedCount: keepPrices ? graded.listedCount : null,
      psa10Pop: keepPopulation ? graded.psa10Pop : null,
      psaTotalPop: keepPopulation ? graded.psaTotalPop : null,
    },
    prices,
    population,
    usedUndated:
      (keepPrices && prices.ageDays == null) || (keepPopulation && population.ageDays == null),
  };
}

export function gateForecast(
  prediction: PredictionSignalInput | null | undefined,
  clock: AnalysisClock,
  allowUndated: boolean
): { prediction: PredictionSignalInput | null; gate: Gate; usedUndated: boolean } {
  if (!prediction) {
    return {
      prediction: null,
      gate: { use: 'not_supplied', ageDays: null },
      usedUndated: false,
    };
  }
  const g = gate(clock, prediction.createdAt, allowUndated);
  if (g.use !== 'used') return { prediction: null, gate: g, usedUndated: false };
  if (g.ageDays != null && g.ageDays > MAX_FORECAST_AGE_DAYS) {
    return {
      prediction: null,
      gate: { use: 'excluded_stale', ageDays: g.ageDays },
      usedUndated: false,
    };
  }
  return { prediction, gate: g, usedUndated: g.ageDays == null };
}

export function gatePeers(
  peers: PeerCard[] | undefined,
  clock: AnalysisClock,
  allowUndated: boolean
): {
  peers: PeerCard[];
  counted: number;
  excludedAfterCutoff: number;
  excludedUndated: number;
  usedUndated: boolean;
} {
  const kept: PeerCard[] = [];
  let excludedAfterCutoff = 0;
  let excludedUndated = 0;
  let usedUndated = false;
  for (const peer of peers ?? []) {
    const g = gate(clock, peer.observedAt, allowUndated);
    if (g.use === 'excluded_after_cutoff') excludedAfterCutoff += 1;
    else if (g.use === 'excluded_undated') excludedUndated += 1;
    else {
      kept.push(peer);
      if (g.ageDays == null) usedUndated = true;
    }
  }
  return { peers: kept, counted: kept.length, excludedAfterCutoff, excludedUndated, usedUndated };
}

/**
 * Stories published (and first stored) by the cutoff and not yet expired at it,
 * newest first. A story with no date cannot be placed in time and is never
 * counted, live or historical.
 */
export function gateNews(
  news: ThesisNewsItem[] | undefined,
  clock: AnalysisClock
): {
  items: NewsInContext[];
  excludedAfterCutoff: number;
  excludedExpired: number;
  excludedUndated: number;
} {
  const items: NewsInContext[] = [];
  let excludedAfterCutoff = 0;
  let excludedExpired = 0;
  let excludedUndated = 0;
  for (const item of news ?? []) {
    const published = availabilityAt(clock, item.publishedAt);
    if (published === 'undated') {
      excludedUndated += 1;
      continue;
    }
    const seen = item.firstSeenAt != null ? availabilityAt(clock, item.firstSeenAt) : 'known';
    if (published === 'after_cutoff' || seen === 'after_cutoff') {
      excludedAfterCutoff += 1;
      continue;
    }
    // Expired means the expiry itself had already passed by the cutoff.
    if (item.expiresAt != null && availabilityAt(clock, item.expiresAt) === 'known') {
      const expiryAge = ageInDays(clock, item.expiresAt);
      if (expiryAge != null && expiryAge > 0) {
        excludedExpired += 1;
        continue;
      }
    }
    items.push({
      id: item.id,
      title: item.title ?? null,
      publishedAt: new Date((parseStamp(item.publishedAt) as { ms: number }).ms).toISOString(),
      ageDays: ageInDays(clock, item.publishedAt) as number,
    });
  }
  items.sort((a, b) => a.ageDays - b.ageDays || a.id.localeCompare(b.id));
  return { items, excludedAfterCutoff, excludedExpired, excludedUndated };
}
