/**
 * Buy thesis types — structured investment analysis for a trading card.
 * Pipeline: features → signals → scores → confidence → recommendation → reasoning.
 */

import type { PricePoint } from '../marketAnalyzer';
import type { Dispersion } from './windows';

export type BuyCategory =
  | 'strong_buy'
  | 'buy'
  | 'watch'
  | 'hold_fair_value'
  | 'avoid'
  | 'high_risk'
  | 'insufficient_data';

export type ConfidenceTier = 'high' | 'medium' | 'low';

export type SignalId =
  | 'value_vs_fair'
  | 'momentum'
  | 'mean_reversion'
  | 'liquidity'
  | 'grading_spread'
  | 'population_scarcity'
  | 'supply_demand'
  | 'volatility_risk'
  | 'buyout_manipulation'
  | 'stale_data'
  | 'thin_market'
  | 'source_inconsistency'
  | 'outlier_spike'
  | 'set_age_rotation'
  | 'rarity_status'
  | 'comparable_cards'
  | 'price_forecast'
  | 'data_quality';

export interface BuyThesisSignal {
  id: SignalId;
  label: string;
  /** -1..+1 strength; sign indicates direction when bullish is true/false */
  strength: number;
  /** true = supports buying / bullish; false = bearish / caution */
  bullish: boolean;
  /** Human-readable summary with real numbers */
  summary: string;
  /** Evidence payload for tooltips / expand */
  evidence: Record<string, number | string | boolean | null>;
  /** How much weight this signal contributed to its score dimension(s) */
  weightHint?: number;
}

export interface BuyThesisScores {
  value: number;
  momentum: number;
  liquidity: number;
  gradingOpportunity: number;
  supplyDemand: number;
  /** Higher = more risk (hurts overall) */
  risk: number;
  dataQuality: number;
  /** Overall opportunity 0–100 after risk penalty */
  opportunity: number;
}

export interface ScoreWeights {
  value: number;
  momentum: number;
  liquidity: number;
  gradingOpportunity: number;
  supplyDemand: number;
  /** Multiplier applied as (100 - risk) contribution */
  riskPenalty: number;
  dataQuality: number;
  /** How much the forecast signal can nudge opportunity (0–1 of max nudge points) */
  forecastNudge: number;
}

export interface FairValueRange {
  low: number;
  mid: number;
  high: number;
  /** Plain-language account of how the range was built; shown to collectors as is. */
  method: string;
  windowDays: number;
  /** Quotes inside the window that were known by the cutoff. */
  observations: number;
  /** Separate price levels in sequence; a repeated price counts once. */
  independentObservations: number;
  /**
   * The band collapsed to one price: the evidence is a single or repeated
   * quote, not a spread. `dispersion` and the counts say how thin it is.
   */
  concentrated: boolean;
  dispersion: Dispersion | null;
}

/** A price row plus, when the source records it, when the row first reached us. */
export interface DatedPricePoint extends PricePoint {
  /**
   * First-seen / ingestion time. A row first seen after the cutoff is left out
   * even if its `date` is earlier (a late-arriving old sale). When absent the
   * row is taken as known on its own `date` and the analysis is marked
   * retrospective.
   */
  availableAt?: string | number | null;
}

/** A dated story or signal about the card. Counted only if published by the cutoff. */
export interface ThesisNewsItem {
  id: string;
  title?: string | null;
  publishedAt?: string | number | null;
  /** When we first stored it, if later than publication. */
  firstSeenAt?: string | number | null;
  expiresAt?: string | number | null;
}

export type EvidenceUse =
  | 'used'
  | 'not_supplied'
  | 'excluded_after_cutoff'
  | 'excluded_undated'
  | 'excluded_stale';

/**
 * What the analysis was allowed to see at its cutoff, and what it had to leave
 * out. `as_known` means every counted input carried a first-seen time at or
 * before the cutoff; `retrospective` means at least one was taken on trust from
 * its observation date.
 */
export interface EvidenceClock {
  asOf: string;
  basis: 'as_known' | 'retrospective';
  priceObservations: {
    counted: number;
    withFirstSeen: number;
    excludedAfterCutoff: number;
    excludedLateArriving: number;
    excludedUndatable: number;
  };
  graded: EvidenceUse;
  gradedAgeDays: number | null;
  population: EvidenceUse;
  populationAgeDays: number | null;
  forecast: EvidenceUse;
  forecastAgeDays: number | null;
  alternateSources: EvidenceUse;
  peers: { counted: number; excludedAfterCutoff: number; excludedUndated: number };
  news: {
    counted: number;
    excludedAfterCutoff: number;
    excludedExpired: number;
    excludedUndated: number;
  };
}

export interface NewsInContext {
  id: string;
  title: string | null;
  publishedAt: string;
  ageDays: number;
}

export interface InvalidationCondition {
  id: string;
  description: string;
  /** Metric currently watched */
  metric: string;
  currentValue: number | null;
  threshold: number | null;
  direction: 'above' | 'below' | 'outside';
}

export interface ComparableSummary {
  peerCount: number;
  peerMedianChange30d: number | null;
  peerMedianPrice: number | null;
  relativeValuePct: number | null;
  summary: string;
}

export interface FakeOpportunityFlag {
  id: string;
  severity: 'info' | 'warn' | 'critical';
  message: string;
  evidence: Record<string, number | string | boolean | null>;
}

export interface BuyThesisReasoning {
  /** Short label line, e.g. "Buy · $90.29" */
  headline: string;
  /** One sentence: what the recommendation means for a collector */
  meaning: string;
  /** Plain-English confidence, e.g. "We're moderately sure because…" */
  confidenceBlurb: string;
  /** Short sentences — why it looks attractive */
  whyBuy: string[];
  /** Short sentences — risks / why not */
  whyNot: string[];
  disclaimer: string;
}

export interface PredictionSignalInput {
  expected30dReturn: number | null;
  expected90dReturn: number | null;
  confidence: number | null;
  reliability?: ConfidenceTier | 'insufficient' | null;
  historicalMae?: number | null;
  approach?: string | null;
  /** When the forecast was produced. A forecast made after the cutoff is never used. */
  createdAt?: string | number | null;
}

export interface GradedContext {
  rawPrice: number | null;
  psa10Price: number | null;
  psa9Price: number | null;
  gradingFeeEstimate: number | null;
  soldListings: number | null;
  listedCount: number | null;
  psa10Pop: number | null;
  psaTotalPop: number | null;
  /** When the graded prices and listing counts were fetched from the provider. */
  observedAt?: string | number | null;
  /** When the population report was fetched. */
  populationObservedAt?: string | number | null;
}

export interface CardMeta {
  cardId: string;
  cardName: string;
  setId?: string | null;
  setName?: string | null;
  rarity?: string | null;
  cardNumber?: string | null;
  setReleaseDate?: string | null;
  game?: 'pokemon' | 'onepiece';
}

export interface BuyThesisAnalysis {
  cardId: string;
  cardName: string;
  analyzedAt: string;
  /** The cutoff the analysis is pinned to: nothing first known later was used. */
  asOf: string;
  evidenceClock: EvidenceClock;
  /** Stories published by the cutoff. Context only: they do not move the scores. */
  contemporaneousNews: NewsInContext[];
  currentPrice: number | null;
  category: BuyCategory;
  categoryLabel: string;
  confidence: {
    tier: ConfidenceTier;
    score: number;
    reasons: string[];
  };
  scores: BuyThesisScores;
  weights: ScoreWeights;
  fairValue: FairValueRange | null;
  signals: BuyThesisSignal[];
  fakeOpportunityFlags: FakeOpportunityFlag[];
  invalidation: InvalidationCondition[];
  comparables: ComparableSummary | null;
  reasoning: BuyThesisReasoning;
  predictionUsed: boolean;
  dataLimitations: string[];
}

/** Collector-facing labels (API category codes unchanged). */
export const BUY_CATEGORY_LABELS: Record<BuyCategory, string> = {
  strong_buy: 'Buy it',
  buy: 'Worth picking up',
  watch: 'Wait / watch',
  hold_fair_value: 'Hold',
  avoid: 'Skip for now',
  high_risk: 'Risky chase',
  insufficient_data: 'Not enough sales',
};

export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  value: 0.22,
  momentum: 0.16,
  liquidity: 0.12,
  gradingOpportunity: 0.1,
  supplyDemand: 0.12,
  riskPenalty: 0.18,
  dataQuality: 0.1,
  forecastNudge: 8,
};
