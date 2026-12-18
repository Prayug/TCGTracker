/**
 * Selection policies. A card has several economically different prices; each
 * purpose names which kinds of observation may answer it and how they rank.
 * No policy averages feeds, and none special-cases a card.
 */

import type { FeedClass, Marketplace, ObservationKind } from './observation';

/** Bump when any rule below changes, so old trace references stay explainable. */
export const QUOTE_POLICY_VERSION = '2026-12-18.2';

export type QuotePurpose =
  | 'market_mark'
  | 'executable_ask'
  | 'sold_guide'
  | 'sale'
  | 'grading'
  | 'alerts'
  | 'simulated_packs'
  | 'modeling';

export const QUOTE_PURPOSES: QuotePurpose[] = [
  'market_mark',
  'executable_ask',
  'sold_guide',
  'sale',
  'grading',
  'alerts',
  'simulated_packs',
  'modeling',
];

export interface FreshnessWindow {
  /** Observed at most this many days before the cutoff: fresh. */
  freshDays: number;
  /** At most this many: aging. Older is stale. */
  agingDays: number;
}

/** Default windows by kind. Guides are published monthly; asks expire in days. */
export const KIND_FRESHNESS: Record<ObservationKind, FreshnessWindow> = {
  market_mark: { freshDays: 3, agingDays: 14 },
  listing_low: { freshDays: 1, agingDays: 3 },
  listing_mid: { freshDays: 1, agingDays: 3 },
  listing_high: { freshDays: 1, agingDays: 3 },
  ask: { freshDays: 1, agingDays: 3 },
  sold_guide: { freshDays: 45, agingDays: 120 },
  sale: { freshDays: 30, agingDays: 90 },
  graded_guide: { freshDays: 14, agingDays: 45 },
  forecast_input: { freshDays: 3, agingDays: 14 },
  model_estimate: { freshDays: 3, agingDays: 14 },
  manual_mark: { freshDays: 30, agingDays: 180 },
};

export interface QuotePolicy {
  purpose: QuotePurpose;
  label: string;
  /** One sentence a collector can read. */
  summary: string;
  /** Kinds that may answer for a raw card, most preferred first. */
  rawKinds: ObservationKind[];
  /** Kinds that may answer for a slab, most preferred first. */
  slabKinds: ObservationKind[];
  /** Marketplaces that may answer, most preferred first. Others are rejected. */
  marketplaces: Marketplace[];
  /** Feed classes that may answer, most preferred first. Others are rejected. */
  feedClasses: FeedClass[];
  /**
   * Kinds allowed to answer a raw request with a mixed-condition figure. The
   * quote's basis then says "mixed conditions"; it is never relabelled.
   */
  mixedConditionKinds: ObservationKind[];
  /** May a carried-forward copy stand in for the observation it copied? */
  allowCarriedForward: boolean;
  /** Older than this (days before cutoff) cannot be selected. `null`: stale stays selectable, dated. */
  maxAgeDays: number | null;
  /** Reject when the source states a sample count below this. */
  minSampleCount: number | null;
  /**
   * A row recorded as arriving after the cutoff is never used, whatever the
   * policy. The setting decides rows with no recorded arrival time:
   * `as_of_day` takes them as known on the day they are filed under;
   * `strict` rejects them.
   */
  pointInTime: 'as_of_day' | 'strict';
  /**
   * Freshness windows that differ from `KIND_FRESHNESS`. Freshness ranks
   * candidates, so two purposes that should agree on a market mark must not
   * override it differently; none of the shipped policies does.
   */
  freshness?: Partial<Record<ObservationKind, FreshnessWindow>>;
}

export const QUOTE_POLICIES: Record<QuotePurpose, QuotePolicy> = {
  market_mark: {
    purpose: 'market_mark',
    label: 'Market mark',
    summary:
      'What this exact print is marked at: the TCGplayer market price for a Near Mint raw copy, the Cardmarket trend (every condition, labelled) where TCGplayer has none, or the sold guide for a slab. A slab whose guide is missing or withheld shows its last sale, labelled as a sale.',
    rawKinds: ['market_mark'],
    slabKinds: ['graded_guide', 'sale'],
    marketplaces: ['tcgplayer', 'cardmarket', 'pricecharting'],
    feedClasses: ['direct', 'relay', 'copy', 'guide'],
    mixedConditionKinds: ['market_mark'],
    allowCarriedForward: true,
    maxAgeDays: null,
    minSampleCount: null,
    pointInTime: 'as_of_day',
  },
  executable_ask: {
    purpose: 'executable_ask',
    label: 'Lowest ask',
    summary: 'What it can be bought for now: an asking price, never a sold or market figure.',
    rawKinds: ['ask', 'listing_low'],
    slabKinds: ['ask', 'listing_low'],
    marketplaces: ['tcgplayer', 'ebay', 'cardmarket', 'pricecharting'],
    feedClasses: ['direct', 'relay', 'guide', 'copy'],
    mixedConditionKinds: [],
    allowCarriedForward: false,
    maxAgeDays: 7,
    minSampleCount: null,
    pointInTime: 'as_of_day',
  },
  sold_guide: {
    purpose: 'sold_guide',
    label: 'Sold guide',
    summary:
      'A guide built from recent sold listings. For raw cards it averages every condition and says so.',
    rawKinds: ['sold_guide'],
    slabKinds: ['graded_guide'],
    marketplaces: ['pricecharting', 'ebay'],
    feedClasses: ['guide', 'direct'],
    mixedConditionKinds: ['sold_guide'],
    allowCarriedForward: true,
    maxAgeDays: null,
    minSampleCount: null,
    pointInTime: 'as_of_day',
  },
  sale: {
    purpose: 'sale',
    label: 'Last sale',
    summary: 'The most recent single executed sale of this exact print, with its trade date.',
    rawKinds: ['sale'],
    slabKinds: ['sale'],
    marketplaces: ['ebay', 'pricecharting', 'tcgplayer', 'cardmarket'],
    feedClasses: ['direct', 'guide', 'relay'],
    mixedConditionKinds: [],
    allowCarriedForward: false,
    maxAgeDays: null,
    minSampleCount: null,
    pointInTime: 'as_of_day',
  },
  grading: {
    purpose: 'grading',
    label: 'Grading input',
    summary:
      'The raw cost and slab value used in grade-or-not math: a Near Mint market mark, falling back to the mixed-condition sold guide, and slab guides with at least three sales.',
    rawKinds: ['market_mark', 'sold_guide'],
    slabKinds: ['graded_guide'],
    marketplaces: ['tcgplayer', 'pricecharting'],
    feedClasses: ['direct', 'relay', 'guide', 'copy'],
    mixedConditionKinds: ['sold_guide'],
    allowCarriedForward: true,
    maxAgeDays: 60,
    minSampleCount: 3,
    pointInTime: 'as_of_day',
  },
  alerts: {
    purpose: 'alerts',
    label: 'Alert basis',
    summary:
      'The price an alert may fire on: a market mark read from the marketplace within the last three days. Copies and carried-forward rows never fire.',
    rawKinds: ['market_mark'],
    slabKinds: ['graded_guide'],
    marketplaces: ['tcgplayer', 'cardmarket', 'pricecharting'],
    feedClasses: ['direct', 'relay', 'guide'],
    mixedConditionKinds: ['market_mark'],
    allowCarriedForward: false,
    maxAgeDays: 3,
    minSampleCount: null,
    pointInTime: 'as_of_day',
  },
  simulated_packs: {
    purpose: 'simulated_packs',
    label: 'Pack simulator value',
    summary:
      'Play-money value for a simulated pull: the market mark, accepted even when stale, never a guess.',
    rawKinds: ['market_mark'],
    slabKinds: ['graded_guide', 'sale'],
    marketplaces: ['tcgplayer', 'cardmarket', 'pricecharting'],
    feedClasses: ['direct', 'relay', 'copy', 'guide'],
    mixedConditionKinds: ['market_mark'],
    allowCarriedForward: true,
    maxAgeDays: null,
    minSampleCount: null,
    pointInTime: 'as_of_day',
  },
  modeling: {
    purpose: 'modeling',
    label: 'Model input',
    summary:
      'A point a forecast may train or score on: a real marketplace read that was provably available before the cutoff. No copies, no carried-forward rows.',
    rawKinds: ['market_mark'],
    slabKinds: ['graded_guide'],
    marketplaces: ['tcgplayer', 'pricecharting'],
    feedClasses: ['direct', 'relay', 'guide'],
    mixedConditionKinds: [],
    allowCarriedForward: false,
    maxAgeDays: null,
    minSampleCount: null,
    pointInTime: 'strict',
  },
};

export function freshnessWindowFor(policy: QuotePolicy, kind: ObservationKind): FreshnessWindow {
  const override = policy.freshness ? policy.freshness[kind] : undefined;
  return override ?? KIND_FRESHNESS[kind];
}
