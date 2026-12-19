import type { AnyCard } from '../../utils/cardPrice';
import { getCardQuote, sameFinish } from '../../utils/cardPrice';
import { finishLabel } from '../sets/scope/setScope';

/**
 * The /api/quotes mark a catalog result carries (GET /api/cards/browse adds it):
 * the same quote the card page resolves for the card's default finish that day,
 * with the trace reference of its receipt.
 */
export interface ResultMark {
  price: number | null;
  variantKey: string | null;
  kind: string;
  feed: string;
  freshness: 'fresh' | 'aging' | 'stale';
  observedDay: string | null;
  traceRef: string | null;
}

/** What a result row shows for its price: the amount, its basis in one line, and the receipt it came from. */
export interface ResultQuote {
  /** Dollars; null when no price is on file (never 0). */
  price: number | null;
  /** "Holofoil · NM · Dec 17"; null when the record says nothing about its basis. */
  basis: string | null;
  /** The receipt reference /api/quotes/card/:id gives for the same card and day. */
  traceRef: string | null;
  /** The newest observation is old enough that the basis says so. */
  stale: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-17" → "Dec 17"; anything else → null. */
export function shortDay(day: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(day ?? '');
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${month} ${Number(m[3])}` : null;
}

function markOf(card: AnyCard): ResultMark | null {
  const mark = (card as { marketQuote?: unknown }).marketQuote;
  if (!mark || typeof mark !== 'object') return null;
  const m = mark as Partial<ResultMark>;
  return {
    price: typeof m.price === 'number' && Number.isFinite(m.price) && m.price > 0 ? m.price : null,
    variantKey: m.variantKey ?? null,
    kind: m.kind ?? 'market_mark',
    feed: m.feed ?? '',
    freshness: m.freshness === 'stale' || m.freshness === 'aging' ? m.freshness : 'fresh',
    observedDay: m.observedDay ?? null,
    traceRef: m.traceRef ?? null,
  };
}

const NAMES_EDITION = /^(unlimited|1st|first)/i;

/**
 * The record's own key for the mark's finish, preferring one that names its edition:
 * a mark on `holofoil` reads "Unlimited Holofoil" when the record also lists
 * `unlimitedHolofoil`, as the card page labels the same print.
 */
function editionKey(card: AnyCard, variantKey: string | null): string | null {
  if (!variantKey || NAMES_EDITION.test(variantKey)) return variantKey;
  const prices = (card as { tcgplayer?: { prices?: Record<string, unknown> } }).tcgplayer?.prices;
  const named = Object.keys(prices ?? {}).find(
    (key) => NAMES_EDITION.test(key) && sameFinish(key, variantKey)
  );
  return named ?? variantKey;
}

function basisLine(finish: string | null, day: string | null, stale: boolean): string | null {
  const parts = [finish ? (finishLabel(finish) ?? finish) : null, 'NM'].filter(Boolean);
  if (parts.length < 2) return null;
  const date = shortDay(day);
  parts.push(date ? (stale ? `${date}, old` : date) : 'no date');
  return parts.join(' · ');
}

/**
 * The price a result row shows. With a mark (Pokémon from the catalog query) it
 * is exactly the mark, its basis and its receipt reference; an unknown mark stays
 * unknown even when the record holds an older figure. Without one it is the
 * record's own default-finish reading from the shared card price helper.
 */
export function resultQuote(card: AnyCard): ResultQuote {
  const mark = markOf(card);
  if (mark) {
    const stale = mark.freshness === 'stale';
    return {
      price: mark.price,
      basis: basisLine(editionKey(card, mark.variantKey), mark.observedDay, stale),
      traceRef: mark.traceRef,
      stale,
    };
  }
  const quote = getCardQuote(card);
  const price = quote.value != null && quote.value > 0 ? quote.value : null;
  return {
    price,
    basis:
      price == null
        ? null
        : basisLine(quote.basis?.finish ?? null, quote.basis?.day ?? null, false),
    traceRef: null,
    stale: false,
  };
}
