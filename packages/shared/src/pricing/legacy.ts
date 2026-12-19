/**
 * Adapters from the existing storage shapes to observations. These are the
 * documented column and source mappings: the same function turns a row into an
 * observation on the server and in the browser, so both sides agree on what a
 * row means before the resolver ever ranks it.
 */

import { daysBetween, isoDayOf, marketDayOfInstant } from './days';
import {
  normalizeCardNumber,
  parseSlabGrade,
  parseVariantKey,
  type Game,
  type QuoteIdentity,
  type RawConditionScope,
} from './identity';
import {
  convertMoney,
  decimalToMinor,
  moneyFromDecimal,
  type CurrencyCode,
  type FxRate,
  type Money,
} from './money';
import {
  DEFAULT_OBSERVATION_FLAGS,
  type FeedClass,
  type Marketplace,
  type ObservationKind,
  type PriceObservation,
} from './observation';

/** What the caller knows about the catalog card a row belongs to. */
export interface LegacyCardContext {
  game: Game;
  language: string;
  setId: string;
  setName: string | null;
  catalogId: string;
  name: string | null;
  number: string | null;
  /** Alternate art / parallel marker, when the catalog distinguishes one. */
  art?: string | null;
  stamp?: string | null;
  signed?: boolean;
}

export interface FeedDescriptor {
  marketplace: Marketplace;
  feedClass: FeedClass;
  /** Kind of the row's headline figure (`marketPrice`, falling back to `price`). */
  kind: ObservationKind;
  /** Currency the stored figure is in. */
  storedCurrency: CurrencyCode;
  /** Currency the marketplace quoted in, when ingestion converted it. */
  nativeCurrency: CurrencyCode;
  condition: RawConditionScope;
  /** Do `lowPrice` / `highPrice` hold listing asks for this feed? */
  hasListingBand: boolean;
}

/**
 * Ingestion converted Cardmarket euros with this fixed constant and kept only
 * the dollar figure. It has no date; receipts show it as such.
 */
export const LEGACY_CARDMARKET_FX: FxRate = {
  base: 'EUR',
  quote: 'USD',
  rate: '1.08',
  asOf: null,
  source: 'fixed constant applied at ingestion',
};

/** `price_history.source` and `onepiece_price_history.source` values. */
export const LEGACY_FEEDS: Record<string, FeedDescriptor> = {
  tcgcsv: {
    marketplace: 'tcgplayer',
    feedClass: 'direct',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  tcgplayer: {
    marketplace: 'tcgplayer',
    feedClass: 'direct',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  tcgdex: {
    marketplace: 'tcgplayer',
    feedClass: 'relay',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  tcgdex_ja: {
    marketplace: 'tcgplayer',
    feedClass: 'relay',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  optcg: {
    marketplace: 'tcgplayer',
    feedClass: 'relay',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  catalog_fallback: {
    marketplace: 'tcgplayer',
    feedClass: 'copy',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  catalog_json: {
    marketplace: 'tcgplayer',
    feedClass: 'copy',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'near_mint',
    hasListingBand: true,
  },
  // Cardmarket trend / average: euros, every condition, converted at ingestion.
  cardmarket: {
    marketplace: 'cardmarket',
    feedClass: 'relay',
    kind: 'market_mark',
    storedCurrency: 'USD',
    nativeCurrency: 'EUR',
    condition: 'mixed',
    hasListingBand: true,
  },
  // PriceCharting ungraded: a guide over sold listings in every condition.
  pricecharting_sold: {
    marketplace: 'pricecharting',
    feedClass: 'guide',
    kind: 'sold_guide',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'mixed',
    hasListingBand: false,
  },
  pricecharting_raw: {
    marketplace: 'pricecharting',
    feedClass: 'guide',
    kind: 'sold_guide',
    storedCurrency: 'USD',
    nativeCurrency: 'USD',
    condition: 'mixed',
    hasListingBand: false,
  },
};

/** Market under this share of the same quote's lowest listing is a wrong product match. */
export const SELF_CONTRADICTION_RATIO = 1 / 3;

/**
 * PriceCharting extrapolates a guide for thinly traded grades. A slab guide
 * above this multiple of the same row's last sale is withheld, provided the
 * sale is recent enough to be evidence.
 */
export const GUIDE_OVER_LAST_SALE_MAX = 2;
export const LAST_SALE_EVIDENCE_MAX_AGE_DAYS = 730;

export interface LegacyPriceHistoryRow {
  uniqueIdentifier: string;
  date: string;
  source: string;
  productId?: number | string | null;
  price?: number | null;
  marketPrice?: number | null;
  lowPrice?: number | null;
  highPrice?: number | null;
  subTypeName?: string | null;
}

/** Facts about a row that the row itself does not carry. */
export interface LegacyRowEvidence {
  /** The mapping's variant key for this row's identifier; the most reliable finish. */
  variantKey?: string | null;
  /** The row is a copy of an earlier day's read. */
  carriedForward?: boolean;
  /** Day the value was actually read, when it differs from the row's date. */
  observedDay?: string | null;
  /** First day of the unbroken run of this exact value. */
  valueSinceDay?: string | null;
  ingestionRun?: string | null;
  firstAvailableAt?: string | null;
  quarantined?: boolean;
  verifiedMapping?: boolean;
}

/** Finish of a row: the mapping's variant key, else the row's subtype, else the identifier's last segment. */
export function legacyRowVariantKey(
  row: { uniqueIdentifier: string; subTypeName?: string | null },
  evidence?: LegacyRowEvidence
): string {
  if (evidence && evidence.variantKey) return evidence.variantKey;
  if (row.subTypeName && row.subTypeName.trim() !== '') return row.subTypeName;
  const segments = row.uniqueIdentifier.split('|');
  return segments.length > 1 ? segments[segments.length - 1] : 'normal';
}

export function legacyIdentity(
  card: LegacyCardContext,
  variantKey: string | null | undefined,
  asset: QuoteIdentity['asset']
): QuoteIdentity {
  const { edition, finish } = parseVariantKey(variantKey);
  return {
    game: card.game,
    language: card.language,
    set: { id: card.setId, name: card.setName },
    card: {
      catalogId: card.catalogId,
      name: card.name,
      number: normalizeCardNumber(card.number),
    },
    printing: {
      edition,
      art: card.art ?? null,
      stamp: card.stamp ?? null,
      signed: card.signed ?? false,
    },
    finish,
    asset,
  };
}

/** Stored numbers: `null`/NaN is unknown; an explicit 0 stays 0 so it can be rejected by name. */
function storedMoney(value: number | null | undefined, currency: CurrencyCode): Money | null {
  if (value == null || !Number.isFinite(value)) return null;
  return moneyFromDecimal(value, currency);
}

function withNative(
  stored: Money | null,
  descriptor: FeedDescriptor
): Pick<PriceObservation, 'amount' | 'preConverted'> & { nativeDerived: boolean } {
  if (stored == null || descriptor.nativeCurrency === descriptor.storedCurrency) {
    return { amount: stored, preConverted: null, nativeDerived: false };
  }
  const native = convertMoney(stored, descriptor.nativeCurrency, LEGACY_CARDMARKET_FX);
  return {
    amount: native,
    preConverted: { amount: stored, fx: LEGACY_CARDMARKET_FX },
    nativeDerived: true,
  };
}

/**
 * One `price_history` row becomes a headline observation plus, where the feed
 * reports a listing band, a lowest-listing and highest-listing ask. Unknown
 * feeds return nothing rather than being guessed at.
 */
export function observationsFromPriceHistoryRow(
  row: LegacyPriceHistoryRow,
  card: LegacyCardContext,
  evidence?: LegacyRowEvidence
): PriceObservation[] {
  const descriptor = LEGACY_FEEDS[row.source];
  const asOfDay = isoDayOf(row.date);
  if (!descriptor || !asOfDay) return [];

  const variantKey = legacyRowVariantKey(row, evidence);
  const identity = legacyIdentity(card, variantKey, {
    kind: 'raw',
    condition: descriptor.condition,
  });
  const headline = row.marketPrice != null ? row.marketPrice : row.price;
  const low = descriptor.hasListingBand ? row.lowPrice : null;
  const carriedForward = Boolean(evidence && evidence.carriedForward);
  const observedDay = (evidence && evidence.observedDay) || asOfDay;
  const selfContradicting =
    descriptor.kind === 'market_mark' &&
    headline != null &&
    headline > 0 &&
    low != null &&
    low > 0 &&
    headline < low * SELF_CONTRADICTION_RATIO;

  const base = {
    sourceKey: row.uniqueIdentifier,
    identity,
    marketplace: descriptor.marketplace,
    feed: row.source,
    feedClass: descriptor.feedClass,
    asOfDay,
    observedAt: observedDay,
    firstAvailableAt: (evidence && evidence.firstAvailableAt) || null,
    ingestionRun: (evidence && evidence.ingestionRun) || null,
    sample: null,
    provider:
      row.productId != null
        ? { name: descriptor.marketplace, productId: String(row.productId), url: null }
        : null,
  };
  const flags = {
    ...DEFAULT_OBSERVATION_FLAGS,
    carriedForward,
    quarantined: Boolean(evidence && evidence.quarantined),
    verifiedMapping: evidence && evidence.verifiedMapping != null ? evidence.verifiedMapping : true,
  };
  const idFor = (kind: ObservationKind): string =>
    `price_history:${row.source}:${row.uniqueIdentifier}:${asOfDay}:${kind}`;

  const out: PriceObservation[] = [];
  const headlineMoney = withNative(storedMoney(headline, descriptor.storedCurrency), descriptor);
  out.push({
    ...base,
    id: idFor(descriptor.kind),
    kind: descriptor.kind,
    amount: headlineMoney.amount,
    preConverted: headlineMoney.preConverted,
    valueSinceDay: (evidence && evidence.valueSinceDay) || null,
    flags: { ...flags, selfContradicting, nativeDerived: headlineMoney.nativeDerived },
  });

  if (descriptor.hasListingBand) {
    const band: Array<[ObservationKind, number | null | undefined]> = [
      ['listing_low', row.lowPrice],
      ['listing_high', row.highPrice],
    ];
    for (const [kind, value] of band) {
      if (value == null || !(value > 0)) continue;
      const money = withNative(storedMoney(value, descriptor.storedCurrency), descriptor);
      out.push({
        ...base,
        id: idFor(kind),
        kind,
        amount: money.amount,
        preConverted: money.preConverted,
        valueSinceDay: null,
        flags: { ...flags, nativeDerived: money.nativeDerived },
      });
    }
  }
  return out;
}

export interface LegacyGradedRow {
  cardId: string;
  variantKey: string | null;
  grader: string;
  grade: string;
  price: number | null;
  soldListings?: number | null;
  fetchedAt?: string | null;
  productId?: string | number | null;
  verified?: number | boolean | null;
  sourceUrl?: string | null;
  lastSoldDate?: string | null;
  lastSoldPrice?: number | null;
  listedLow?: number | null;
  listedAvg?: number | null;
  listedCount?: number | null;
  listedFetchedAt?: string | null;
}

/**
 * One `graded_prices` row. `grader = 'ungraded'` is PriceCharting's ungraded
 * guide (every condition), anything else is a slab guide for one company,
 * grade and label, plus its last sale and current listings when recorded.
 * An unverified product match is quarantined: it prices nothing.
 */
export function observationsFromGradedRow(
  row: LegacyGradedRow,
  card: LegacyCardContext
): PriceObservation[] {
  const fetchedDay = row.fetchedAt ? marketDayOfInstant(row.fetchedAt) : null;
  if (!fetchedDay) return [];
  const ungraded = row.grader.toLowerCase() === 'ungraded';
  const asset: QuoteIdentity['asset'] = ungraded
    ? { kind: 'raw', condition: 'mixed' }
    : { kind: 'slab', ...parseSlabGrade(row.grader, row.grade) };
  const identity = legacyIdentity(card, row.variantKey, asset);
  const verified = row.verified === true || row.verified === 1;
  const flags = { ...DEFAULT_OBSERVATION_FLAGS, verifiedMapping: verified, quarantined: !verified };
  const variant = row.variantKey || 'normal';
  const idFor = (kind: ObservationKind, day: string): string =>
    `graded_prices:${row.cardId}:${variant}:${row.grader}:${row.grade}:${day}:${kind}`;
  const provider = {
    name: 'pricecharting',
    productId: row.productId != null ? String(row.productId) : null,
    url: row.sourceUrl ?? null,
  };
  const base = {
    sourceKey: `graded_prices:${row.cardId}:${variant}`,
    identity,
    marketplace: 'pricecharting' as Marketplace,
    feed: 'pricecharting',
    feedClass: 'guide' as FeedClass,
    preConverted: null,
    valueSinceDay: null,
    ingestionRun: null,
    flags,
    provider,
  };

  const soldDay = isoDayOf(row.lastSoldDate);
  const guideMinor = decimalToMinor(row.price, 2);
  const saleMinor = decimalToMinor(row.lastSoldPrice, 2);
  const saleAgeDays = soldDay ? daysBetween(soldDay, fetchedDay) : null;
  const contradictedByLastSale =
    !ungraded &&
    guideMinor != null &&
    saleMinor != null &&
    saleMinor > 0 &&
    guideMinor > saleMinor * GUIDE_OVER_LAST_SALE_MAX &&
    saleAgeDays != null &&
    saleAgeDays <= LAST_SALE_EVIDENCE_MAX_AGE_DAYS;

  const out: PriceObservation[] = [];
  out.push({
    ...base,
    id: idFor(ungraded ? 'sold_guide' : 'graded_guide', fetchedDay),
    kind: ungraded ? 'sold_guide' : 'graded_guide',
    amount: storedMoney(row.price, 'USD'),
    asOfDay: fetchedDay,
    observedAt: fetchedDay,
    firstAvailableAt: row.fetchedAt ?? null,
    sample: { windowDays: null, count: row.soldListings != null ? row.soldListings : null },
    flags: { ...flags, contradictedByLastSale },
  });

  if (!ungraded && soldDay && row.lastSoldPrice != null && row.lastSoldPrice > 0) {
    out.push({
      ...base,
      id: idFor('sale', soldDay),
      kind: 'sale',
      amount: storedMoney(row.lastSoldPrice, 'USD'),
      asOfDay: soldDay,
      observedAt: soldDay,
      firstAvailableAt: row.fetchedAt ?? null,
      sample: { windowDays: null, count: 1 },
    });
  }

  const listedDay = row.listedFetchedAt ? marketDayOfInstant(row.listedFetchedAt) : null;
  if (listedDay) {
    const listings: Array<[ObservationKind, number | null | undefined]> = [
      ['listing_low', row.listedLow],
      ['listing_mid', row.listedAvg],
    ];
    for (const [kind, value] of listings) {
      if (value == null || !(value > 0)) continue;
      out.push({
        ...base,
        id: idFor(kind, listedDay),
        kind,
        amount: storedMoney(value, 'USD'),
        marketplace: 'ebay',
        feed: 'ebay_listings',
        feedClass: 'direct',
        asOfDay: listedDay,
        observedAt: listedDay,
        firstAvailableAt: row.listedFetchedAt ?? null,
        sample: { windowDays: null, count: row.listedCount != null ? row.listedCount : null },
      });
    }
  }
  return out;
}

export interface LegacyOnePieceHistoryRow {
  catalogId: string;
  date: string;
  marketPrice: number | null;
  inventoryPrice: number | null;
  source: string;
}

/**
 * One `onepiece_price_history` row: the market price and the inventory price
 * (the cheapest listing, an ask). A stored 0 market is the provider's "no
 * price", and is kept as 0 so it is rejected rather than shown.
 */
export function observationsFromOnePieceHistoryRow(
  row: LegacyOnePieceHistoryRow,
  card: LegacyCardContext,
  evidence?: LegacyRowEvidence
): PriceObservation[] {
  return observationsFromPriceHistoryRow(
    {
      uniqueIdentifier: row.catalogId,
      date: row.date,
      source: row.source,
      marketPrice: row.marketPrice,
      lowPrice: row.inventoryPrice,
      highPrice: null,
      subTypeName: 'normal',
    },
    card,
    { ...(evidence || {}), variantKey: 'normal' }
  ).map((observation) => ({
    ...observation,
    id: observation.id.replace(/^price_history:/, 'onepiece_price_history:'),
    // OPTCG reports inventory price even when it is above market; it is not a
    // wrong-product signal the way a TCGplayer low is.
    flags: { ...observation.flags, selfContradicting: false },
  }));
}

export interface LegacyListingFields {
  market?: number | null;
  low?: number | null;
  mid?: number | null;
  high?: number | null;
}

/**
 * The `tcgplayer.prices` object on a catalog card record. Every finish becomes
 * its own observations; the record's own sync day is the only date it has, so
 * a card record with no sync day yields nothing datable and is skipped.
 */
export function observationsFromCatalogPrices(
  prices: Record<string, LegacyListingFields> | null | undefined,
  card: LegacyCardContext,
  syncedAt: string | null | undefined
): PriceObservation[] {
  const asOfDay = syncedAt ? marketDayOfInstant(syncedAt) : null;
  if (!prices || !asOfDay) return [];
  const out: PriceObservation[] = [];
  const keys = Object.keys(prices).sort();
  for (const key of keys) {
    const fields = prices[key];
    if (!fields) continue;
    const identity = legacyIdentity(card, key, { kind: 'raw', condition: 'near_mint' });
    const entries: Array<[ObservationKind, number | null | undefined]> = [
      ['market_mark', fields.market],
      ['listing_low', fields.low],
      ['listing_mid', fields.mid],
      ['listing_high', fields.high],
    ];
    const selfContradicting =
      fields.market != null &&
      fields.market > 0 &&
      fields.low != null &&
      fields.low > 0 &&
      fields.market < fields.low * SELF_CONTRADICTION_RATIO;
    for (const [kind, value] of entries) {
      if (value == null || !Number.isFinite(value)) continue;
      out.push({
        id: `catalog_cards:${card.catalogId}:${key}:${asOfDay}:${kind}`,
        sourceKey: `catalog_cards:${card.catalogId}`,
        identity,
        kind,
        amount: storedMoney(value, 'USD'),
        preConverted: null,
        marketplace: 'tcgplayer',
        feed: 'catalog_json',
        feedClass: 'copy',
        asOfDay,
        observedAt: asOfDay,
        firstAvailableAt: syncedAt ?? null,
        valueSinceDay: null,
        ingestionRun: null,
        sample: null,
        flags: {
          ...DEFAULT_OBSERVATION_FLAGS,
          selfContradicting: kind === 'market_mark' && selfContradicting,
        },
        provider: null,
      });
    }
  }
  return out;
}
