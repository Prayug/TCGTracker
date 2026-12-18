/**
 * Pure buy-thesis analyzer — no DB I/O.
 * market data features → signals → scores → confidence → category → reasoning.
 *
 * The analysis is pinned to one cutoff (`asOf`). Every window, age and
 * freshness check is measured to that cutoff and only evidence known by it is
 * counted, so the same inputs and cutoff give the same answer whenever it runs.
 */

import { createClock, systemClock, type AnalysisClock } from './clock';
import { extractFeatures } from './features';
import { buildSignals } from './signals';
import { computeScores } from './scoring';
import { computeConfidence } from './confidence';
import { determineBuyCategory, categoryLabel } from './recommendation';
import { formatReasoning } from './reasoning';
import { buildInvalidationConditions } from './invalidation';
import { analyzeComparables, type PeerCard } from './comparables';
import { normalizeWeights } from './weights';
import { buildFairValue } from './fairValue';
import { explainSignal } from './explain';
import { gateForecast, gateGraded, gateNews, gatePeers, MAX_FORECAST_AGE_DAYS } from './evidence';
import type {
  BuyThesisAnalysis,
  CardMeta,
  DatedPricePoint,
  EvidenceClock,
  EvidenceUse,
  GradedContext,
  PredictionSignalInput,
  ScoreWeights,
  ThesisNewsItem,
} from './types';

/** Graded prices older than this at the cutoff are used but called out. */
const GRADED_PRICE_REFRESH_DAYS = 30;

export interface AnalyzeBuyThesisInput {
  meta: CardMeta;
  priceHistory: DatedPricePoint[];
  graded?: GradedContext | null;
  /**
   * Undated same-day quotes from other sources. Left out of an analysis with a
   * named cutoff; pass `alternateSourceQuotes` there instead.
   */
  alternateSourcePrices?: number[];
  /** Dated quotes from other sources, compared on the day of the latest quote. */
  alternateSourceQuotes?: DatedPricePoint[];
  prediction?: PredictionSignalInput | null;
  peers?: PeerCard[];
  news?: ThesisNewsItem[];
  weights?: Partial<ScoreWeights>;
  /**
   * The cutoff: a date (end of that day) or an instant. Nothing first known
   * after it is used. Omit only for a live read, which uses the system clock.
   */
  asOf?: string | Date;
  /** Timestamp recorded on the result. Pins the cutoff too when `asOf` is omitted. */
  analyzedAt?: string;
  /**
   * The moment a live read was taken, handed down by a caller that has already
   * read the clock (so one request reads it once). Unlike `asOf` this is still
   * a live read: inputs the caller has just fetched count without a date.
   * Ignored when `asOf` or `analyzedAt` names a cutoff.
   */
  now?: string | Date;
  /**
   * What to do with supporting inputs that carry no date. Defaults to `exclude`
   * for a named cutoff and `include` for a live read, where the caller has just
   * read them.
   */
  undatedEvidence?: 'include' | 'exclude';
}

function resolveClock(input: AnalyzeBuyThesisInput): AnalysisClock {
  if (input.asOf != null) return createClock(input.asOf);
  if (input.analyzedAt != null) return createClock(input.analyzedAt);
  if (input.now != null) return createClock(input.now, false);
  return systemClock();
}

function leftOutMessage(what: string, use: EvidenceUse): string | null {
  if (use === 'excluded_after_cutoff') {
    return `${what} dated after this read's cutoff, so it was left out.`;
  }
  if (use === 'excluded_undated') {
    return `${what} with no date on it, so it could not be placed before this read's cutoff and was left out.`;
  }
  return null;
}

export function analyzeBuyThesis(input: AnalyzeBuyThesisInput): BuyThesisAnalysis {
  const clock = resolveClock(input);
  const allowUndated =
    (input.undatedEvidence ?? (clock.explicit ? 'exclude' : 'include')) === 'include';
  const weights = normalizeWeights(input.weights);

  const gradedGate = gateGraded(input.graded, clock, allowUndated);
  const forecastGate = gateForecast(input.prediction, clock, allowUndated);
  const peerGate = gatePeers(input.peers, clock, allowUndated);
  const newsGate = gateNews(input.news, clock);

  const undatedAlternates = input.alternateSourcePrices ?? [];
  const features = extractFeatures({
    priceHistory: input.priceHistory,
    meta: input.meta,
    clock,
    graded: gradedGate.graded,
    alternateSourcePrices: allowUndated ? undatedAlternates : [],
    alternateSourceQuotes: input.alternateSourceQuotes,
  });
  const alternatesSupplied =
    undatedAlternates.length > 0 || (input.alternateSourceQuotes?.length ?? 0) > 0;
  const alternateSources: EvidenceUse = !alternatesSupplied
    ? 'not_supplied'
    : features.sourceCount > 1
      ? 'used'
      : undatedAlternates.length > 0 && !allowUndated
        ? 'excluded_undated'
        : 'excluded_after_cutoff';
  const usedUndatedAlternates = allowUndated && undatedAlternates.some((p) => p > 0);

  const comparables =
    peerGate.peers.length > 0
      ? analyzeComparables(
          {
            currentPrice: features.currentPrice,
            change30d: features.priceChanges.change30d,
            rarity: input.meta.rarity,
            setId: input.meta.setId,
          },
          peerGate.peers
        )
      : null;

  const { signals, flags } = buildSignals({
    features,
    prediction: forecastGate.prediction,
    comparables,
  });

  const allDated =
    features.availability.counted > 0 &&
    features.availability.withFirstSeen === features.availability.counted &&
    !gradedGate.usedUndated &&
    !forecastGate.usedUndated &&
    !peerGate.usedUndated &&
    !usedUndatedAlternates;

  const evidenceClock: EvidenceClock = {
    asOf: clock.asOf,
    basis: allDated ? 'as_known' : 'retrospective',
    priceObservations: { ...features.availability },
    graded: gradedGate.prices.use,
    gradedAgeDays: gradedGate.prices.ageDays,
    population: gradedGate.population.use,
    populationAgeDays: gradedGate.population.ageDays,
    forecast: forecastGate.gate.use,
    forecastAgeDays: forecastGate.gate.ageDays,
    alternateSources,
    peers: {
      counted: peerGate.counted,
      excludedAfterCutoff: peerGate.excludedAfterCutoff,
      excludedUndated: peerGate.excludedUndated,
    },
    news: {
      counted: newsGate.items.length,
      excludedAfterCutoff: newsGate.excludedAfterCutoff,
      excludedExpired: newsGate.excludedExpired,
      excludedUndated: newsGate.excludedUndated,
    },
  };

  const scores = computeScores(signals, weights, flags);
  const confidence = computeConfidence({
    features,
    signals,
    flags,
    predictionConfidence: forecastGate.prediction?.confidence,
    gradedPriceAgeDays: gradedGate.prices.ageDays,
  });

  const category = determineBuyCategory({
    scores,
    confidenceTier: confidence.tier,
    confidenceScore: confidence.score,
    flags,
    historyLength: features.historyLength,
  });

  const fairValue = buildFairValue(features);

  const reasoning = formatReasoning({
    category,
    scores,
    signals,
    flags,
    currentPrice: features.currentPrice,
    fairValue,
    confidenceTier: confidence.tier,
    confidenceReasons: confidence.reasons,
    volatilityMeasured: features.volatilityObserved,
  });

  const invalidation = buildInvalidationConditions({ features, scores, category });

  const graded = gradedGate.graded;
  const dataLimitations: string[] = [];
  if (features.historyLength < 14) {
    dataLimitations.push(
      'Fewer than 14 price points — trend and fair value are weakly identified.'
    );
  }
  if (fairValue?.concentrated && fairValue.observations > 1) {
    dataLimitations.push(
      `The ${fairValue.observations} quotes in the last ${fairValue.windowDays} days are ` +
        `${fairValue.independentObservations === 1 ? 'one repeated price' : 'almost all one price'}, ` +
        'so the fair value range is a single point rather than a spread.'
    );
  }
  if (features.availability.excludedLateArriving > 0) {
    dataLimitations.push(
      `${features.availability.excludedLateArriving} older price ` +
        `${features.availability.excludedLateArriving === 1 ? 'row was' : 'rows were'} ` +
        "first recorded after this read's cutoff and left out."
    );
  }
  if (features.avgVolume30d == null) {
    dataLimitations.push(
      'No volume series available — liquidity inferred from quote density only.'
    );
  }
  if (!features.volatilityObserved && features.historyLength > 0) {
    dataLimitations.push(
      'Too few quotes in the last 30 days to measure how much the price moves; the risk score assumes it moves a lot.'
    );
  }
  const gradedLeftOut = leftOutMessage('Graded prices were', gradedGate.prices.use);
  if (gradedLeftOut) dataLimitations.push(gradedLeftOut);
  else if (!graded?.psa10Price) {
    dataLimitations.push('No verified PSA10 sold-guide price — grading opportunity limited.');
  } else if (
    gradedGate.prices.ageDays != null &&
    gradedGate.prices.ageDays > GRADED_PRICE_REFRESH_DAYS
  ) {
    dataLimitations.push(
      `Graded prices were last refreshed ${gradedGate.prices.ageDays} days before this read.`
    );
  }
  const popLeftOut = leftOutMessage('The population report was', gradedGate.population.use);
  if (popLeftOut) dataLimitations.push(popLeftOut);
  else if (!graded?.psa10Pop) {
    dataLimitations.push('No PSA population report cached for this card.');
  }
  const forecastLeftOut = leftOutMessage('The stored forecast was', forecastGate.gate.use);
  if (forecastLeftOut) dataLimitations.push(forecastLeftOut);
  else if (forecastGate.gate.use === 'excluded_stale') {
    dataLimitations.push(
      `The stored forecast was ${forecastGate.gate.ageDays} days old at this read ` +
        `(more than ${MAX_FORECAST_AGE_DAYS}), so it was left out.`
    );
  } else if (!forecastGate.prediction) {
    dataLimitations.push('No stored forecast — prediction signal omitted.');
  }
  if (!comparables) {
    dataLimitations.push('Fewer than 5 comparable peers — peer relative value omitted.');
  }
  if (features.sourceSpreadPct != null && features.sourceSpreadPct > 15) {
    dataLimitations.push('Listing sources disagree on price.');
  }

  return {
    cardId: input.meta.cardId,
    cardName: input.meta.cardName,
    analyzedAt: input.analyzedAt ?? clock.asOf,
    asOf: clock.asOf,
    evidenceClock,
    contemporaneousNews: newsGate.items,
    currentPrice: features.currentPrice,
    category,
    categoryLabel: categoryLabel(category),
    confidence,
    scores,
    weights,
    fairValue,
    // Working labels stay inside; what is returned is worded for a collector.
    signals: signals.map((signal) => explainSignal(signal, features)),
    fakeOpportunityFlags: flags,
    invalidation,
    comparables,
    reasoning,
    predictionUsed: Boolean(forecastGate.prediction),
    dataLimitations,
  };
}
