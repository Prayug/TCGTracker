/**
 * Builders and the frozen regression fixture for the pricing tests. Every
 * value here is hand-written; nothing is read from a database.
 */
import {
  DEFAULT_OBSERVATION_FLAGS,
  legacyIdentity,
  moneyFromDecimal,
  parseSlabGrade,
  type AssetScope,
  type CurrencyCode,
  type LegacyCardContext,
  type PriceObservation,
  type QuoteIdentity,
  type QuotePurpose,
  type QuoteRequest,
} from '../index';

export const NEAR_MINT: AssetScope = { kind: 'raw', condition: 'near_mint' };
export const MIXED: AssetScope = { kind: 'raw', condition: 'mixed' };

export function slab(company: string, gradeLabel: string): AssetScope {
  return { kind: 'slab', ...parseSlabGrade(company, gradeLabel) };
}

export function identityFor(
  card: LegacyCardContext,
  variantKey: string,
  asset: AssetScope = NEAR_MINT
): QuoteIdentity {
  return legacyIdentity(card, variantKey, asset);
}

export interface ObservationInput {
  identity: QuoteIdentity;
  feed: string;
  /** Stored series; defaults to one series per feed. */
  sourceKey?: string;
  kind?: PriceObservation['kind'];
  marketplace?: PriceObservation['marketplace'];
  feedClass?: PriceObservation['feedClass'];
  /** Decimal amount in `currency`. `null` is "the source had no figure". */
  amount: string | null;
  currency?: CurrencyCode;
  day: string;
  observedDay?: string;
  carriedForward?: boolean;
  firstAvailableAt?: string | null;
  valueSinceDay?: string | null;
  sampleCount?: number | null;
  flags?: Partial<PriceObservation['flags']>;
  preConverted?: PriceObservation['preConverted'];
}

export function observation(input: ObservationInput): PriceObservation {
  const kind = input.kind ?? 'market_mark';
  const observedDay = input.observedDay ?? input.day;
  return {
    id: `test:${input.sourceKey ?? input.feed}:${input.identity.card.catalogId}:${input.identity.finish}:${
      input.identity.asset.kind === 'raw'
        ? input.identity.asset.condition
        : `${input.identity.asset.company}${input.identity.asset.grade}${
            input.identity.asset.designation ?? ''
          }`
    }:${input.day}:${kind}`,
    sourceKey: input.sourceKey ?? input.feed,
    identity: input.identity,
    kind,
    amount: input.amount == null ? null : moneyFromDecimal(input.amount, input.currency ?? 'USD'),
    preConverted: input.preConverted ?? null,
    marketplace: input.marketplace ?? 'tcgplayer',
    feed: input.feed,
    feedClass: input.feedClass ?? 'relay',
    asOfDay: input.day,
    observedAt: observedDay,
    firstAvailableAt: input.firstAvailableAt ?? null,
    valueSinceDay: input.valueSinceDay ?? null,
    ingestionRun: null,
    sample: input.sampleCount != null ? { windowDays: null, count: input.sampleCount } : null,
    flags: {
      ...DEFAULT_OBSERVATION_FLAGS,
      carriedForward: input.carriedForward ?? observedDay !== input.day,
      ...(input.flags ?? {}),
    },
    provider: null,
  };
}

export function request(
  identity: QuoteIdentity,
  purpose: QuotePurpose,
  cutoff: string,
  extra: Partial<QuoteRequest> = {}
): QuoteRequest {
  return { identity, purpose, cutoff, currency: 'USD', ...extra };
}

/** Deterministic shuffle so order-independence tests do not depend on a random source. */
export function rotate<T>(items: readonly T[], by: number): T[] {
  const offset = ((by % items.length) + items.length) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)].reverse();
}

/**
 * Frozen regression fixture: Umbreon VMAX, Evolving Skies 215, as the app
 * showed it on 18 December 2026. The dollar figures are the ones recorded in
 * the brief and must never be used as constants in production code:
 *
 *   $2,145.10  search result and set checklist
 *   $2,264.70  detail headline, Holofoil Near Mint
 *   $1,699.99  lowest listing
 *   $1,612.50  PriceCharting ungraded
 *   $1,876.17  buy-analysis reference (and its $1,876.17-$1,876.17 range)
 *
 * The dates reproduce how those rows were filed: the relay feed was last read
 * on 17 December and copied onto the 18th, the catalog copy had not changed
 * since 17 October, the sold guide point dated from 24 September and was
 * re-filed daily, and the PSA 10 slab history stopped on 29 November.
 */
export const UMBREON: LegacyCardContext = {
  game: 'pokemon',
  language: 'en',
  setId: 'swsh7',
  setName: 'Evolving Skies',
  catalogId: 'swsh7-215',
  name: 'Umbreon VMAX',
  number: '215/203',
};

export const UMBREON_CUTOFF = '2026-12-18T20:00:00Z';

export function umbreonObservations(): PriceObservation[] {
  const holo = identityFor(UMBREON, 'holofoil');
  const holoMixed = identityFor(UMBREON, 'holofoil', MIXED);
  const psa10 = identityFor(UMBREON, 'holofoil', slab('psa', '10'));
  return [
    // Relay feed: read on the 16th and 17th, copied onto the 18th.
    observation({ identity: holo, feed: 'tcgdex', amount: '2145.10', day: '2026-12-16' }),
    observation({ identity: holo, feed: 'tcgdex', amount: '2145.10', day: '2026-12-17' }),
    observation({
      identity: holo,
      feed: 'tcgdex',
      amount: '2145.10',
      day: '2026-12-18',
      observedDay: '2026-12-17',
    }),
    observation({
      identity: holo,
      feed: 'tcgdex',
      kind: 'listing_low',
      amount: '1625.96',
      day: '2026-12-17',
    }),
    // Catalog copy: the same figure re-filed every day since 17 October.
    observation({
      identity: holo,
      feed: 'catalog_fallback',
      feedClass: 'copy',
      amount: '2264.70',
      day: '2026-12-18',
      observedDay: '2026-10-17',
      valueSinceDay: '2026-10-17',
    }),
    observation({
      identity: holo,
      feed: 'catalog_fallback',
      feedClass: 'copy',
      kind: 'listing_low',
      amount: '1699.99',
      day: '2026-12-18',
      observedDay: '2026-10-17',
    }),
    // PriceCharting ungraded guide, fetched today: every condition.
    observation({
      identity: holoMixed,
      feed: 'pricecharting',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'sold_guide',
      amount: '1612.50',
      day: '2026-12-18',
      sampleCount: 60,
    }),
    // Sold-guide chart point from 24 September, re-filed daily since.
    observation({
      identity: holoMixed,
      feed: 'pricecharting_sold',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'sold_guide',
      amount: '1876.17',
      day: '2026-09-24',
    }),
    observation({
      identity: holoMixed,
      feed: 'pricecharting_sold',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'sold_guide',
      amount: '1876.17',
      day: '2026-12-18',
      observedDay: '2026-09-24',
    }),
    // PSA 10 slab guide: history stops on 29 November; last sale is separate.
    observation({
      identity: psa10,
      feed: 'pricecharting',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'graded_guide',
      amount: '3352.50',
      day: '2026-11-29',
      sampleCount: 30,
    }),
    observation({
      identity: psa10,
      feed: 'pricecharting',
      feedClass: 'guide',
      marketplace: 'pricecharting',
      kind: 'sale',
      amount: '3299.00',
      day: '2026-12-17',
    }),
  ];
}
