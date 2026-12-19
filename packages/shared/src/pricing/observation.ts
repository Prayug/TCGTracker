/**
 * One price observation, kept as the source reported it. Nothing here is a
 * blend, and nothing is rewritten into another kind: an ask stays an ask, a
 * sold guide stays a guide, and euros stay euros until a dated rate converts
 * them.
 */

import type { FxRate, Money } from './money';
import type { QuoteIdentity } from './identity';

export type ObservationKind =
  /** Marketplace-published market price for one printing (TCGplayer "market"). */
  | 'market_mark'
  /** Cheapest active listing. An asking price, not an executed one. */
  | 'listing_low'
  /** Median / average of active listings. */
  | 'listing_mid'
  /** Highest active listing. Often an ask wall. */
  | 'listing_high'
  /** One specific buyable listing, ideally landed (price plus shipping). */
  | 'ask'
  /** Guide price derived from recent sold listings of ungraded copies. */
  | 'sold_guide'
  /** One executed sale with its own trade date. */
  | 'sale'
  /** Guide price for one grading company, grade and designation. */
  | 'graded_guide'
  /** A value a forecast consumed as input. Never shown as a market price. */
  | 'forecast_input'
  /** Output of a model. Never shown as an observation. */
  | 'model_estimate'
  /** A price the collector typed in. */
  | 'manual_mark';

export type Marketplace =
  | 'tcgplayer'
  | 'cardmarket'
  | 'pricecharting'
  | 'ebay'
  | 'manual'
  | 'model';

/**
 * How directly a feed reports the marketplace.
 * - direct: the marketplace's own export (TCGCSV archive, TCGplayer listing)
 * - relay: a third party passing the marketplace price through (TCGdex, OPTCG)
 * - copy: a value copied out of our own catalog row, re-filed under a new date
 * - guide: a guide publisher (PriceCharting)
 * - user: typed by the collector
 * - model: computed, not observed
 */
export type FeedClass = 'direct' | 'relay' | 'copy' | 'guide' | 'user' | 'model';

export interface ObservationFlags {
  /**
   * The row was copied onto a later market day without a new provider read.
   * `observedAt` then holds the day the value was really read.
   */
  carriedForward: boolean;
  /** Market far below the same quote's own cheapest listing: a wrong product match. */
  selfContradicting: boolean;
  /** The external id join is under review and must not price anything. */
  quarantined: boolean;
  /** The join to the provider product has positive evidence. */
  verifiedMapping: boolean;
  /** The native amount was reconstructed from an already converted value. */
  nativeDerived: boolean;
  /**
   * A guide far above the last recorded sale of the same slab: the guide was
   * extrapolated from other grades and is withheld.
   */
  contradictedByLastSale: boolean;
}

export const DEFAULT_OBSERVATION_FLAGS: ObservationFlags = {
  carriedForward: false,
  selfContradicting: false,
  quarantined: false,
  verifiedMapping: true,
  nativeDerived: false,
  contradictedByLastSale: false,
};

export interface ObservationSample {
  /** Days of sales the figure covers, when the source states it. */
  windowDays: number | null;
  /** Number of sales / listings behind the figure, when the source states it. */
  count: number | null;
}

export interface PriceObservation {
  /** Stable provenance id, e.g. `price_history:tcgdex:swsh7|215|umbreonvmax|holofoil:2026-12-05:market_mark`. */
  id: string;
  /**
   * Stored series the row belongs to (a `price_history` identifier, a catalog
   * id). Two series that claim the same print stay separate candidates, so a
   * conflict between them is visible instead of being merged away.
   */
  sourceKey: string;
  /** Exactly what this row prices. */
  identity: QuoteIdentity;
  kind: ObservationKind;
  /** Native amount as the source reported it. `null` means the source had no figure. */
  amount: Money | null;
  /**
   * Set only when ingestion already converted the value and discarded the
   * native one. Carries the rate that was used so the receipt can show it.
   */
  preConverted: { amount: Money; fx: FxRate } | null;
  marketplace: Marketplace;
  /** Ingestion feed tag (`tcgcsv`, `tcgdex`, `catalog_fallback`, `pricecharting_sold`, `optcg`...). */
  feed: string;
  feedClass: FeedClass;
  /** Market day the row is filed under: the refresh date. */
  asOfDay: string;
  /** Day or instant the value was actually observed or traded. `null` when unknown. */
  observedAt: string | null;
  /** When our system first held the value. `null` for legacy rows that never recorded it. */
  firstAvailableAt: string | null;
  /** First day of the current unbroken run of this exact value, when the source knows it. */
  valueSinceDay: string | null;
  /** Ingestion run that wrote the row. */
  ingestionRun: string | null;
  sample: ObservationSample | null;
  flags: ObservationFlags;
  provider: { name: string; productId: string | null; url: string | null } | null;
}

/** The day the value was really observed: the source day for a carried-forward copy. */
export function observedDayOf(observation: PriceObservation): string {
  const observed = observation.observedAt ? observation.observedAt.slice(0, 10) : null;
  if (observed && /^\d{4}-\d{2}-\d{2}$/.test(observed) && observed <= observation.asOfDay) {
    return observed;
  }
  return observation.asOfDay;
}
