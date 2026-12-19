import type {
  WantAcquired,
  WantAlertLink,
  WantCondition,
  WantCurrency,
  WantOrigin,
  WantPriceMark,
  WishlistItem,
  WishlistPriority,
} from '../../services/cardWishlistService';

/**
 * One want: an exact print the collector is looking for, in one shape for
 * every surface (wishlist, Home, Deals, Card Show Mode, card research).
 * Built from the stored item by `toWant`, which also reads entries written
 * before this model existed: nothing in storage is rewritten to read them.
 */
export interface Want {
  id: string;
  cardId: string;
  game: 'pokemon' | 'onepiece';
  name: string;
  setName: string | null;
  number: string | null;
  /** Exact price key (e.g. `reverseHolofoil`); null when the finish was never stated. */
  finish: string | null;
  /** Lowest acceptable condition; null for any condition. */
  condition: WantCondition | null;
  priority: WishlistPriority;
  /** Integer minor units in `currency`; null when no target is set. */
  target: { cents: number; currency: WantCurrency } | null;
  /** The price on file the day the want was added, labelled as such wherever it shows. */
  priceWhenAdded: WantPriceMark | null;
  origin: WantOrigin | null;
  alert: WantAlertLink | null;
  acquired: WantAcquired | null;
  addedAt: string;
  notes: string | null;
  item: WishlistItem;
}

/** Today's figure for one want, from the shared quote contract. Unknown is null, never 0. */
export interface WantQuote {
  cents: number | null;
  currency: WantCurrency;
  /** Where the figure came from, in a few words ("Market, Dec 17"). */
  basis: string | null;
  observedDay: string | null;
}

export type WantStatus = 'acquired' | 'no-target' | 'no-price' | 'at-target' | 'above';

export interface WantRow {
  want: Want;
  quote: WantQuote | null;
  status: WantStatus;
  /** Today minus target, in cents. Null when either side is unknown or the currencies differ. */
  gapCents: number | null;
  /** Change since the want was added. Null unless both prices are known in one currency. */
  sinceAdded: { deltaCents: number; pct: number } | null;
}

export const PRIORITY_RANK: Record<WishlistPriority, number> = { high: 0, medium: 1, low: 2 };

export function isMinorUnits(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0;
}

/** Dollars typed or stored the old way, to integer cents. Unknown or non-positive is null. */
export function dollarsToCents(n: number | null | undefined): number | null {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

function normalizeFinish(finish: string | null | undefined): string | null {
  const f = typeof finish === 'string' ? finish.trim() : '';
  return f === '' ? null : f;
}

function sameFinishKey(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Read a stored item as a want. Legacy entries (a dollar `targetPrice`, no
 * finish, no recorded price) stay readable: the dollar target becomes cents
 * in USD, the finish stays unstated, and `snapshotCents` (the price on the
 * card record saved with the entry) becomes the price when added.
 */
export function toWant(item: WishlistItem, snapshotCents?: number | null): Want {
  const card = item.card as {
    id: string;
    name?: string;
    number?: string;
    set?: { name?: string };
    tcgplayer?: { updatedAt?: string };
  };
  const target = isMinorUnits(item.targetCents)
    ? { cents: item.targetCents, currency: item.targetCurrency ?? 'USD' }
    : (() => {
        const cents = dollarsToCents(item.targetPrice);
        return cents != null ? { cents, currency: 'USD' as const } : null;
      })();
  // Only an entry written before the model (no `priceWhenAdded` key at all)
  // reads the card record; a want that recorded "no price" keeps it unknown.
  const recorded = item.priceWhenAdded;
  const priceWhenAdded =
    recorded !== undefined
      ? recorded && isMinorUnits(recorded.cents)
        ? recorded
        : null
      : isMinorUnits(snapshotCents)
        ? {
            cents: snapshotCents,
            currency: 'USD' as const,
            asOf: card.tcgplayer?.updatedAt || item.addedAt,
            basis: 'card-record' as const,
          }
        : null;
  return {
    id: item.id,
    cardId: card.id,
    game: item.game === 'onepiece' ? 'onepiece' : 'pokemon',
    name: card.name ?? card.id,
    setName: card.set?.name ?? null,
    number: card.number ?? null,
    finish: normalizeFinish(item.finish),
    condition: item.condition ?? null,
    priority: item.priority === 'high' || item.priority === 'low' ? item.priority : 'medium',
    target,
    priceWhenAdded,
    origin: item.origin ?? null,
    alert: item.alert ?? null,
    acquired: item.acquired ?? null,
    addedAt: item.addedAt,
    notes: item.notes ?? null,
    item,
  };
}

/**
 * Today's figure when it is a real price. A zero, negative or non-numeric
 * figure from any caller is unknown, never a $0 card that every target beats.
 */
function knownQuote(quote: WantQuote | null): (WantQuote & { cents: number }) | null {
  return quote && isMinorUnits(quote.cents) ? (quote as WantQuote & { cents: number }) : null;
}

/** Status against the target. A missing price is never at target. */
export function wantStatus(want: Want, quote: WantQuote | null): WantStatus {
  if (want.acquired) return 'acquired';
  if (!want.target) return 'no-target';
  const today = knownQuote(quote);
  if (!today || today.currency !== want.target.currency) return 'no-price';
  return today.cents <= want.target.cents ? 'at-target' : 'above';
}

export function buildWantRow(want: Want, quote: WantQuote | null): WantRow {
  const today = knownQuote(quote);
  const gapCents =
    today && want.target && today.currency === want.target.currency
      ? (today.cents as number) - want.target.cents
      : null;
  const added = want.priceWhenAdded;
  const sinceAdded =
    today && added && added.currency === today.currency
      ? {
          deltaCents: (today.cents as number) - added.cents,
          pct: Math.round((((today.cents as number) - added.cents) / added.cents) * 1000) / 10,
        }
      : null;
  return { want, quote, status: wantStatus(want, quote), gapCents, sinceAdded };
}

/**
 * Wants a purchase of this exact print satisfies: open wants for the same
 * card and game whose finish is the one bought, plus wants that never stated
 * a finish. A want for another finish of the same card is never matched, and
 * when the bought finish is unknown only finish-less wants match.
 */
export function matchingWants(
  wants: Want[],
  bought: { cardId: string; game: 'pokemon' | 'onepiece'; finish: string | null }
): Want[] {
  const finish = normalizeFinish(bought.finish);
  return wants.filter((w) => {
    if (w.acquired || w.cardId !== bought.cardId || w.game !== bought.game) return false;
    if (w.finish == null) return true;
    return finish != null && sameFinishKey(w.finish, finish);
  });
}

/**
 * The target that applies to an exact print: a want for that finish wins over
 * a want that never stated one. Acquired wants carry no target.
 */
export function targetFor(
  wants: Want[],
  print: { cardId: string; game: 'pokemon' | 'onepiece'; finish?: string | null }
): Want | null {
  const finish = normalizeFinish(print.finish);
  const open = wants.filter(
    (w) => !w.acquired && w.cardId === print.cardId && w.game === print.game
  );
  const exact = finish ? open.find((w) => w.finish && sameFinishKey(w.finish, finish)) : undefined;
  return exact ?? open.find((w) => w.finish == null) ?? null;
}

export interface WantSummary {
  open: number;
  acquired: number;
  priced: number;
  unpriced: number;
  /** Sum of today's known prices for open wants, in cents. Unpriced wants are not counted. */
  knownCostCents: number;
  withTarget: number;
  atTarget: number;
  atTargetCostCents: number;
}

export function summarizeWants(rows: WantRow[]): WantSummary {
  const s: WantSummary = {
    open: 0,
    acquired: 0,
    priced: 0,
    unpriced: 0,
    knownCostCents: 0,
    withTarget: 0,
    atTarget: 0,
    atTargetCostCents: 0,
  };
  for (const r of rows) {
    if (r.want.acquired) {
      s.acquired += 1;
      continue;
    }
    s.open += 1;
    const today = knownQuote(r.quote);
    if (today) {
      s.priced += 1;
      s.knownCostCents += today.cents;
    } else s.unpriced += 1;
    if (r.want.target) s.withTarget += 1;
    if (r.status === 'at-target' && today) {
      s.atTarget += 1;
      s.atTargetCostCents += today.cents;
    }
  }
  return s;
}

export type WantSort = 'priority' | 'gap' | 'price' | 'since' | 'added' | 'name';
export type WantShow = 'open' | 'at-target' | 'no-target' | 'high' | 'acquired';

export const WANT_SORTS: { id: WantSort; label: string }[] = [
  { id: 'priority', label: 'Priority' },
  { id: 'gap', label: 'Closest to target' },
  { id: 'price', label: 'Price, high to low' },
  { id: 'since', label: 'Change since added' },
  { id: 'added', label: 'Recently added' },
  { id: 'name', label: 'Name' },
];

export function filterWantRows(rows: WantRow[], show: WantShow, q = ''): WantRow[] {
  const needle = q.trim().toLowerCase();
  return rows.filter((r) => {
    if (show === 'acquired' ? !r.want.acquired : r.want.acquired) return false;
    if (show === 'at-target' && r.status !== 'at-target') return false;
    if (show === 'no-target' && r.status !== 'no-target') return false;
    if (show === 'high' && r.want.priority !== 'high') return false;
    if (needle && !`${r.want.name} ${r.want.setName ?? ''}`.toLowerCase().includes(needle)) {
      return false;
    }
    return true;
  });
}

function unknownLast(a: number | null, b: number | null, dir: 1 | -1): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return (a - b) * dir;
}

/** Sort rows. Unknown values (no price, no target, no history) always sort last. */
export function sortWantRows(rows: WantRow[], sort: WantSort): WantRow[] {
  const byName = (a: WantRow, b: WantRow) => a.want.name.localeCompare(b.want.name);
  return [...rows].sort((a, b) => {
    switch (sort) {
      case 'gap':
        return unknownLast(a.gapCents, b.gapCents, 1) || byName(a, b);
      case 'price':
        return (
          unknownLast(knownQuote(a.quote)?.cents ?? null, knownQuote(b.quote)?.cents ?? null, -1) ||
          byName(a, b)
        );
      case 'since':
        return unknownLast(a.sinceAdded?.pct ?? null, b.sinceAdded?.pct ?? null, 1) || byName(a, b);
      case 'added':
        return b.want.addedAt.localeCompare(a.want.addedAt) || byName(a, b);
      case 'name':
        return byName(a, b);
      default:
        return (
          PRIORITY_RANK[a.want.priority] - PRIORITY_RANK[b.want.priority] ||
          unknownLast(a.gapCents, b.gapCents, 1) ||
          byName(a, b)
        );
    }
  });
}

/** Parse a target typed by the user into cents. Blank clears it; non-positive or garbage is refused. */
export function parseTargetCents(
  raw: string,
  currency: WantCurrency = 'USD'
): number | null | undefined {
  const s = raw.replace(/[$¥,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  // Yen has no minor unit: a yen target is stored as whole yen.
  return currency === 'JPY' ? Math.round(n) : Math.round(n * 100);
}

export function formatMinor(cents: number, currency: WantCurrency = 'USD'): string {
  const sign = cents < 0 ? '-' : '';
  if (currency === 'JPY') return `${sign}¥${Math.abs(cents).toLocaleString('en-US')}`;
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}
