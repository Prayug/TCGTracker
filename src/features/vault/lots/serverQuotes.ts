/**
 * Live marks for vault lots from the shared quote contract
 * (POST /api/quotes/batch), read the way the server's /vault/stats reads
 * them: this print and this finish only, a raw Near Mint price for raw Near
 * Mint copies only, and the price saved with the card when there is no live
 * one. Unknown stays `null`; it is never $0.
 */
import { pricing } from '@tcgtracker/shared';
import type { VaultGame, VaultLot, VaultQuote } from '@tcgtracker/shared';
import type { BatchQuoteItem } from '../../card-research/quote';
import { finishName, lotQuote, markableLot, printKey } from './lotModel';

export interface PrintQuoteRequest {
  /** `printKey` of the lots this answer marks. */
  key: string;
  game: VaultGame;
  cardId: string;
  /** The lot's recorded finish; `null` asks for the card's default print. */
  finish: string | null;
}

/** One request per print held as raw Near Mint copies, in a stable order. */
export function printQuoteRequests(lots: readonly VaultLot[]): PrintQuoteRequest[] {
  const byKey = new Map<string, PrintQuoteRequest>();
  for (const lot of lots) {
    if (lot.quantity <= 0 || !markableLot(lot)) continue;
    const key = printKey(lot);
    if (!byKey.has(key)) {
      // An empty finish records none, like `lotQuote` reads it.
      byKey.set(key, { key, game: lot.game, cardId: lot.cardId, finish: lot.variant || null });
    }
  }
  return [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** The exact amount the endpoint sends alongside `price` (not in the client's declared type). */
function usdCents(quote: NonNullable<BatchQuoteItem['quote']>): number | null {
  const amount = (quote as { amount?: { minor?: unknown; currency?: unknown; scale?: unknown } })
    .amount;
  if (amount && typeof amount === 'object') {
    if (amount.currency !== 'USD') return null;
    const { minor, scale } = amount;
    if (typeof minor !== 'number' || !Number.isSafeInteger(minor)) return null;
    if (scale === 2) return minor;
    if (typeof scale === 'number' && Number.isInteger(scale) && scale >= 0 && scale < 2) {
      return minor * 10 ** (2 - scale);
    }
    return null;
  }
  // An older server sends dollars only.
  if (typeof quote.price !== 'number' || !Number.isFinite(quote.price)) return null;
  return Math.round(quote.price * 100);
}

/**
 * One batch answer as a mark for the print it was asked for, or `null` when
 * it is not a price for exactly that print: unknown, $0 or less, another
 * currency, another card, another finish, or a finish the server chose
 * because the request named none while the lot records one.
 */
export function readBatchQuote(
  request: PrintQuoteRequest,
  item: BatchQuoteItem | undefined
): VaultQuote | null {
  if (!item || !item.found || !item.quote || item.ambiguous) return null;
  if (item.cardId !== request.cardId && item.requestedId !== request.cardId) return null;
  const quote = item.quote;
  if (quote.price === null || !(quote.price > 0)) return null;
  if (request.finish !== null) {
    if (quote.finishDefaulted) return null;
    // The summary names the finish without its edition; the server honours the
    // edition asked for, so the finish is what is left to check.
    if (
      pricing.parseVariantKey(quote.finish).finish !==
      pricing.parseVariantKey(request.finish).finish
    ) {
      return null;
    }
  }
  const cents = usdCents(quote);
  if (cents === null || !Number.isSafeInteger(cents) || cents <= 0) return null;
  const finish = finishName(request.finish ?? quote.finish);
  return {
    unitCents: cents,
    source: [quote.feed ?? 'market', finish].filter(Boolean).join(' '),
    asOf: quote.observedDay ?? null,
  };
}

/**
 * The mark every vault figure uses for a lot: the live quote for its print
 * when the server has one, else the price saved with the card (what the
 * server falls back to as well), else `null`. Slabs and played copies are
 * never marked here.
 */
export function quoteReader(
  live: ReadonlyMap<string, VaultQuote | null>
): (lot: VaultLot) => VaultQuote | null {
  return (lot) => {
    if (!markableLot(lot)) return null;
    return live.get(printKey(lot)) ?? lotQuote(lot);
  };
}
