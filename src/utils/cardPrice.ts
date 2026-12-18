import { PokemonCard } from '../types/pokemon';
import { OnePieceCard } from '../types/onepiece';
import { onePieceApi } from '../services/onepieceApi';
import { pricing, isCoherentMarketPrice, resolveListingPrice } from '@tcgtracker/shared';

export type AnyCard = PokemonCard | OnePieceCard;

export function isPokemonCard(card: AnyCard): card is PokemonCard {
  return 'tcgplayer' in card || 'types' in card;
}

export function isOnePieceCard(card: AnyCard): card is OnePieceCard {
  return 'cardColor' in card || ('cardType' in card && !('types' in card));
}

type ListingFields = { market?: number; low?: number; mid?: number; high?: number };

const FINISH_ORDER = ['holofoil', 'normal', 'reverseholofoil'];

function finishRank(variantKey: string): number {
  const { edition, finish } = pricing.parseVariantKey(variantKey);
  const index = FINISH_ORDER.indexOf(finish);
  return (edition === 'unlimited' ? 0 : 100) + (index < 0 ? FINISH_ORDER.length : index);
}

/** Do two variant keys ("reverseHolofoil", "Reverse Holofoil") name the same edition and finish? */
export function sameFinish(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = pricing.parseVariantKey(a);
  const pb = pricing.parseVariantKey(b);
  return pa.edition === pb.edition && pa.finish === pb.finish;
}

/**
 * Finish keys the card record quotes, in the same fixed order the quote
 * endpoints use: unlimited before first edition, then holofoil, normal,
 * reverse. Price never decides the order.
 */
export function orderedFinishKeys(card: PokemonCard): string[] {
  const keys = Object.keys(card.tcgplayer?.prices ?? {});
  return keys
    .map((key, index) => ({ key, index, rank: finishRank(key) }))
    .sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key) || a.index - b.index)
    .map((entry) => entry.key);
}

/**
 * The finish a screen shows when the collector has not chosen one: the card's
 * own preferred variant when the record quotes it, else the first finish in
 * the fixed order. Never "the most expensive one".
 */
export function defaultFinishKey(card: PokemonCard): string {
  const keys = orderedFinishKeys(card);
  const pref = card.preferredVariant;
  if (pref) {
    const match = keys.find((key) => sameFinish(key, pref));
    if (match) return match;
    if (keys.length === 0) return pref;
  }
  return keys[0] ?? 'normal';
}

/** What a list price measures, so two screens can be compared by basis instead of by size. */
export interface CardPriceBasis {
  kind: pricing.ObservationKind;
  marketplace: pricing.Marketplace;
  /** Variant key priced. `null` when the record's snapshot price does not say which finish it is. */
  finish: string | null;
  condition: 'near_mint' | 'mixed';
  /** Market day the figure was read, when the record carries one. */
  day: string | null;
}

export interface CardPriceQuote {
  /** Dollars, or `null` when unknown. Never 0 for "no price". */
  value: number | null;
  /** Integer cents of `value`. */
  cents: number | null;
  finish: string | null;
  /** True when the caller named no finish. */
  finishDefaulted: boolean;
  basis: CardPriceBasis | null;
  /** Shared-contract receipt, present when the record is dated and the resolver selected the figure. */
  receipt: pricing.QuoteReceipt | null;
  quote: pricing.ResolvedQuote | null;
}

const UNKNOWN_QUOTE: CardPriceQuote = {
  value: null,
  cents: null,
  finish: null,
  finishDefaulted: true,
  basis: null,
  receipt: null,
  quote: null,
};

const toCents = (value: number): number | null => pricing.decimalToMinor(value, 2);

/** `tcgplayer.updatedAt` arrives as "2026/12/18" or an ISO instant; both are read as written. */
function recordDay(value: string | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/^(\d{4})\/(\d{2})\/(\d{2})/, '$1-$2-$3');
  return pricing.marketDayOfInstant(normalized);
}

function pokemonQuote(
  card: PokemonCard,
  requested: string | null,
  now: Date | undefined
): CardPriceQuote {
  const prices = (card.tcgplayer?.prices ?? {}) as Record<string, ListingFields>;
  const day = recordDay(card.tcgplayer?.updatedAt);
  const defaultKey = defaultFinishKey(card);
  const finishKey = requested
    ? (Object.keys(prices).find((key) => sameFinish(key, requested)) ?? requested)
    : defaultKey;
  const describesDefault = sameFinish(finishKey, defaultKey);

  // The record's snapshot price describes the card's default finish. It may
  // stand in for that finish only; an explicitly requested other finish is
  // always read from its own listing fields.
  if (describesDefault && card.marketPrice && card.marketPrice > 0) {
    return {
      value: card.marketPrice,
      cents: toCents(card.marketPrice),
      finish: finishKey,
      finishDefaulted: requested == null,
      basis: {
        kind: 'market_mark',
        marketplace: 'tcgplayer',
        finish: card.preferredVariant || Object.keys(prices).length > 0 ? finishKey : null,
        condition: 'near_mint',
        day,
      },
      receipt: null,
      quote: null,
    };
  }

  const fields = prices[finishKey];
  const market = fields?.market;
  if (fields && isCoherentMarketPrice(market, fields.low, fields.mid, fields.high)) {
    let quote: pricing.ResolvedQuote | null = null;
    if (day) {
      const context: pricing.LegacyCardContext = {
        game: 'pokemon',
        language: card.language ?? 'en',
        setId: card.set?.id ?? '',
        setName: card.set?.name ?? null,
        catalogId: card.id,
        name: card.name ?? null,
        number: card.number ?? null,
      };
      const resolved = pricing.resolveQuote(
        {
          identity: pricing.legacyIdentity(context, finishKey, {
            kind: 'raw',
            condition: 'near_mint',
          }),
          purpose: 'market_mark',
          cutoff: now ? (pricing.marketDayOfInstant(now.toISOString()) ?? day) : day,
          currency: 'USD',
          snapshotId: null,
        },
        pricing.observationsFromCatalogPrices(prices, context, day)
      );
      if (resolved.status === 'resolved') quote = resolved;
    }
    return {
      value: market as number,
      cents: toCents(market as number),
      finish: finishKey,
      finishDefaulted: requested == null,
      basis: {
        kind: 'market_mark',
        marketplace: 'tcgplayer',
        finish: finishKey,
        condition: 'near_mint',
        day,
      },
      receipt: quote ? pricing.buildReceipt(quote) : null,
      quote,
    };
  }

  // No coherent market mark for this finish: fall back to the same finish's
  // own listing fields (an asking price, labelled as one). Never another finish.
  const listing = fields ? resolveListingPrice(fields) : 0;
  if (listing > 0) {
    return {
      value: listing,
      cents: toCents(listing),
      finish: finishKey,
      finishDefaulted: requested == null,
      basis: {
        kind: 'listing_mid',
        marketplace: 'tcgplayer',
        finish: finishKey,
        condition: 'near_mint',
        day,
      },
      receipt: null,
      quote: null,
    };
  }
  const cardmarket = card.cardmarket?.prices?.averageSellPrice;
  if (requested == null && Object.keys(prices).length === 0 && cardmarket && cardmarket > 0) {
    return {
      value: cardmarket,
      cents: toCents(cardmarket),
      finish: null,
      finishDefaulted: true,
      basis: {
        kind: 'market_mark',
        marketplace: 'cardmarket',
        finish: null,
        condition: 'mixed',
        day: null,
      },
      receipt: null,
      quote: null,
    };
  }
  return { ...UNKNOWN_QUOTE, finish: finishKey, finishDefaulted: requested == null };
}

/**
 * One price for a card and finish, with what it measures. Every list surface
 * (search, set checklist, Home lookup, vault, wishlist, trade, deals, binders)
 * should call this so the same card and finish give the same cents, and so a
 * different basis is visible in `basis` rather than hidden in a bare number.
 *
 * The authoritative dated quote with a full receipt comes from /api/quotes
 * (see `fetchCardQuote` in features/card-research/quote.ts); this is the
 * synchronous reading of the card record a list already holds.
 */
export function getCardQuote(
  card: AnyCard,
  finish?: string | null,
  options?: { now?: Date }
): CardPriceQuote {
  if (isPokemonCard(card)) {
    const requested = finish && finish.trim() !== '' ? finish : null;
    return pokemonQuote(card, requested, options?.now);
  }
  const value = onePieceApi.extractCardPrice(card as OnePieceCard);
  if (!(value > 0)) return { ...UNKNOWN_QUOTE, finish: 'normal' };
  return {
    value,
    cents: toCents(value),
    finish: 'normal',
    finishDefaulted: true,
    basis: {
      kind: 'market_mark',
      marketplace: 'tcgplayer',
      finish: 'normal',
      condition: 'near_mint',
      day: null,
    },
    receipt: null,
    quote: null,
  };
}

/**
 * Number form of `getCardQuote` for sorting and totals. Unknown is 0 here only
 * because existing callers sum it; use `getCardQuote` to tell unknown from free.
 */
export function getCardPrice(card: AnyCard, preferredVariant?: string): number {
  return getCardQuote(card, preferredVariant).value ?? 0;
}

export function getCardName(card: AnyCard): string {
  return card.name;
}

export function getCardImage(card: AnyCard): string {
  return card.images?.small || card.images?.large || '';
}

export function getCardSet(card: AnyCard): { id: string; name: string } {
  return card.set;
}

export function getCardRarity(card: AnyCard): string | undefined {
  return card.rarity;
}

export function getCardId(card: AnyCard): string {
  return card.id;
}

export function getCardDedupeKey(card: AnyCard): string {
  if ('uniqueIdentifier' in card && card.uniqueIdentifier) {
    return card.uniqueIdentifier;
  }
  return `${card.id}:${card.set?.id ?? ''}:${card.number ?? ''}`;
}

export function getCardReactKey(card: AnyCard, index: number): string {
  return getCardDedupeKey(card) || `${card.id}:${index}`;
}

export function dedupeCards<T extends AnyCard>(cards: T[]): T[] {
  const seen = new Set<string>();
  return cards.filter((card) => {
    const key = getCardDedupeKey(card);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function getCardDeltaPct(card: PokemonCard, period: '1d' | '7d' | '30d'): number | null {
  const prices = card.cardmarket?.prices;
  if (!prices) return null;

  const current = prices.trendPrice ?? prices.averageSellPrice;
  if (!current || current <= 0) return null;

  const avgKey = period === '1d' ? 'avg1' : period === '7d' ? 'avg7' : 'avg30';
  const avg = prices[avgKey];
  if (!avg || avg <= 0) return null;

  if (avg < 0.5 || current < 0.5) return null;

  return ((current - avg) / avg) * 100;
}

export function getBrowsePriceMove(card: AnyCard): { percent: number; window: string } | null {
  if (!isPokemonCard(card)) return null;

  const analysis = card.investmentData?.marketAnalysis;
  if (analysis?.priceChange90d != null && Math.abs(analysis.priceChange90d) >= 0.05) {
    return { percent: analysis.priceChange90d, window: '3M' };
  }
  if (analysis?.priceChange1y != null && Math.abs(analysis.priceChange1y) >= 0.05) {
    return { percent: analysis.priceChange1y, window: '1Y' };
  }

  const d30 = getCardDeltaPct(card, '30d');
  if (d30 != null && Math.abs(d30) >= 0.05) return { percent: d30, window: '30D' };

  const d7 = getCardDeltaPct(card, '7d');
  if (d7 != null && Math.abs(d7) >= 0.05) return { percent: d7, window: '7D' };

  return null;
}

const LOOKBACK: Record<string, number> = { '1d': 1, '7d': 7, '30d': 30 };

export function computeDeltaFromHistory(
  history: { date: string; price: number }[],
  period: string
): { changePct: number; currentPrice: number } | null {
  if (history.length < 2) return null;

  const sorted = [...history].sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
  );

  const currentPrice = sorted[sorted.length - 1].price;
  if (!currentPrice || currentPrice <= 0) return null;

  const lookbackDays = LOOKBACK[period] ?? 7;
  const latestDate = new Date(sorted[sorted.length - 1].date);
  const targetMs = latestDate.getTime() - lookbackDays * 86400000;

  let oldPrice: number | null = null;
  let minDiff = Infinity;
  for (const point of sorted) {
    const diff = Math.abs(new Date(point.date).getTime() - targetMs);
    if (diff < minDiff) {
      minDiff = diff;
      oldPrice = point.price;
    }
  }

  if (!oldPrice || oldPrice <= 0) return null;
  if (oldPrice < 0.5 || currentPrice < 0.5) return null;

  return {
    currentPrice,
    changePct: ((currentPrice - oldPrice) / oldPrice) * 100,
  };
}
