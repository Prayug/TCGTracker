import { PokemonCard } from '../types/pokemon';
import { OnePieceCard } from '../types/onepiece';
import { getCardQuote } from '../utils/cardPrice';
import { syncLocalListsToServer, type WatchlistSyncItem } from './watchlistSyncService';
import { csvCell } from '../utils/csv';

export type WishlistPriority = 'high' | 'medium' | 'low';
export type WantCondition = 'NM' | 'LP' | 'MP' | 'HP' | 'DMG';
export type WantCurrency = 'USD' | 'JPY';
export type WantOriginKind =
  | 'card'
  | 'set'
  | 'binder'
  | 'search'
  | 'scan'
  | 'deal'
  | 'show'
  | 'market'
  | 'import';

/** Where a want came from (a set checklist, a binder pocket, a card page...). */
export interface WantOrigin {
  kind: WantOriginKind;
  id?: string;
  label?: string;
}

/** A price on file at a moment, in integer minor units, with what it was read from. */
export interface WantPriceMark {
  cents: number;
  currency: WantCurrency;
  asOf: string;
  basis: 'quote' | 'card-record';
}

/** The price alert set from this want (the alert engine owns the alert itself). */
export interface WantAlertLink {
  id: string;
  kind: string;
  thresholdCents: number | null;
  createdAt: string;
}

export interface WantAcquired {
  at: string;
  via: 'vault' | 'show' | 'manual';
  lotId?: string | null;
}

/**
 * The stored shape. Every field after `game` is optional so entries written
 * before the want model existed stay readable as they are; read them through
 * `toWant` in src/features/wishlist/wantModel.ts.
 */
export interface WishlistItem {
  id: string;
  card: PokemonCard | OnePieceCard;
  addedAt: string;
  /** Legacy dollar target, kept in step with `targetCents` for USD targets. */
  targetPrice?: number;
  priority: WishlistPriority;
  notes?: string;
  game: 'pokemon' | 'onepiece';
  /** Exact price key of the wanted print; absent or null when never stated. */
  finish?: string | null;
  condition?: WantCondition | null;
  /** Target in integer minor units of `targetCurrency` (cents, or whole yen). */
  targetCents?: number | null;
  targetCurrency?: WantCurrency;
  priceWhenAdded?: WantPriceMark | null;
  origin?: WantOrigin | null;
  alert?: WantAlertLink | null;
  acquired?: WantAcquired | null;
}

export interface AddWantOptions {
  /** Legacy dollar target. Prefer `targetCents`. */
  targetPrice?: number;
  targetCents?: number | null;
  targetCurrency?: WantCurrency;
  priority?: WishlistPriority;
  notes?: string;
  game?: 'pokemon' | 'onepiece';
  finish?: string | null;
  condition?: WantCondition | null;
  origin?: WantOrigin | null;
  /** Today's quote for the print in cents, recorded as the price when added. */
  priceWhenAddedCents?: number | null;
  /** Injected clock for tests. */
  now?: Date;
}

export type WantUpdate = Partial<
  Pick<
    WishlistItem,
    | 'targetPrice'
    | 'priority'
    | 'notes'
    | 'targetCents'
    | 'targetCurrency'
    | 'condition'
    | 'alert'
    | 'origin'
  >
>;

function finishOf(item: Pick<WishlistItem, 'finish'>): string | null {
  const f = typeof item.finish === 'string' ? item.finish.trim() : '';
  return f === '' ? null : f;
}

function samePrint(item: WishlistItem, cardId: string, finish: string | null): boolean {
  const f = finishOf(item);
  return item.card.id === cardId && (f ?? '').toLowerCase() === (finish ?? '').toLowerCase();
}

/** Keep the legacy dollar field in step with a USD target so older readers agree. */
function withLegacyTarget(item: WishlistItem): WishlistItem {
  if (item.targetCents === undefined) return item;
  const cents = item.targetCents;
  const usd = (item.targetCurrency ?? 'USD') === 'USD';
  return {
    ...item,
    targetPrice: cents != null && cents > 0 && usd ? cents / 100 : undefined,
  };
}

const CONDITIONS: readonly WantCondition[] = ['NM', 'LP', 'MP', 'HP', 'DMG'];
const ACQUIRED_VIA: readonly WantAcquired['via'][] = ['vault', 'show', 'manual'];

const posInt = (n: unknown): number | null =>
  typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
const currencyOf = (c: unknown): WantCurrency | undefined =>
  c === 'USD' || c === 'JPY' ? c : undefined;
const clip = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v !== '' ? v.slice(0, max) : undefined;

/**
 * One stored want as the server accepts it (backend/src/routes/watchlists.ts).
 * The server refuses a whole sync when one item breaks its limits, so a want
 * written by another surface (a long binder name, a fractional cent, a zero
 * target) is clipped or has the bad field dropped here instead of silently
 * stopping every later sync.
 */
export function toSyncItem(item: WishlistItem): WatchlistSyncItem {
  const added = item.priceWhenAdded;
  const addedCents = posInt(added?.cents);
  const addedCurrency = currencyOf(added?.currency);
  const origin = item.origin;
  const originKind = clip(origin?.kind, 20);
  const alert = item.alert;
  const alertId = clip(alert?.id, 100);
  const acquired = item.acquired;
  const addedAt = typeof item.addedAt === 'string' ? item.addedAt : '';
  return {
    id: item.id,
    cardId: item.card.id,
    cardName: typeof item.card.name === 'string' ? item.card.name : item.card.id,
    game: item.game,
    listType: 'wishlist' as const,
    priority: item.priority,
    targetPrice:
      typeof item.targetPrice === 'number' && Number.isFinite(item.targetPrice)
        ? item.targetPrice
        : undefined,
    notes: typeof item.notes === 'string' ? item.notes : undefined,
    addedAt: addedAt || undefined,
    card: item.card,
    finish: clip(finishOf(item), 80) ?? null,
    condition: item.condition && CONDITIONS.includes(item.condition) ? item.condition : null,
    targetCents: posInt(item.targetCents),
    targetCurrency: currencyOf(item.targetCurrency),
    priceWhenAdded:
      added && addedCents != null && addedCurrency
        ? {
            cents: addedCents,
            currency: addedCurrency,
            asOf: clip(added.asOf, 40) ?? addedAt.slice(0, 40),
            basis: added.basis === 'card-record' ? 'card-record' : 'quote',
          }
        : null,
    origin:
      origin && originKind
        ? {
            kind: originKind,
            ...(clip(origin.id, 200) ? { id: clip(origin.id, 200) } : {}),
            ...(clip(origin.label, 200) ? { label: clip(origin.label, 200) } : {}),
          }
        : null,
    alert:
      alert && alertId
        ? {
            id: alertId,
            kind: clip(alert.kind, 40) ?? 'below',
            thresholdCents:
              typeof alert.thresholdCents === 'number' && Number.isFinite(alert.thresholdCents)
                ? Math.round(alert.thresholdCents)
                : null,
            createdAt: clip(alert.createdAt, 40) ?? addedAt.slice(0, 40),
          }
        : null,
    // An acquired want stays acquired even with a damaged date.
    acquired: acquired
      ? {
          at: clip(acquired.at, 40) ?? addedAt.slice(0, 40),
          via: ACQUIRED_VIA.includes(acquired.via) ? acquired.via : 'manual',
          ...(clip(acquired.lotId, 200) ? { lotId: clip(acquired.lotId, 200) } : {}),
        }
      : null,
  };
}

const STORAGE_KEY_POKEMON = 'tcg_card_wishlist_pokemon';
const STORAGE_KEY_ONEPIECE = 'tcg_card_wishlist_onepiece';

function storageKey(game?: 'pokemon' | 'onepiece'): string {
  return game === 'onepiece' ? STORAGE_KEY_ONEPIECE : STORAGE_KEY_POKEMON;
}

function notifyUpdated() {
  window.dispatchEvent(new CustomEvent('tcg:wishlist-updated'));
}

class CardWishlistService {
  getItems(game?: 'pokemon' | 'onepiece'): WishlistItem[] {
    try {
      const stored = localStorage.getItem(storageKey(game));
      return stored ? (JSON.parse(stored) as WishlistItem[]) : [];
    } catch {
      return [];
    }
  }

  private syncing: Promise<void> | null = null;
  private syncAgain = false;

  private save(items: WishlistItem[], game?: 'pokemon' | 'onepiece') {
    localStorage.setItem(storageKey(game), JSON.stringify(items));
    notifyUpdated();
    void this.scheduleSync();
  }

  /**
   * One full-replace sync at a time, sent after the current burst of edits: a
   * bulk add of 200 prints sends one request with all 200, not 200 overlapping
   * requests that could land out of order. An edit made while a sync is in
   * flight is sent by one more sync right after it.
   */
  scheduleSync(): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    this.syncing = (async () => {
      try {
        do {
          this.syncAgain = false;
          // Let the rest of a synchronous burst (a loop of adds) land first.
          await Promise.resolve();
          await this.syncWishlistToServer().catch((error: unknown) => {
            console.warn('Wishlist sync failed:', error);
          });
        } while (this.syncAgain);
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing;
  }

  async syncWishlistToServer(): Promise<void> {
    const items: WatchlistSyncItem[] = [
      ...this.getItems('pokemon'),
      ...this.getItems('onepiece'),
    ].map(toSyncItem);
    if (items.length === 0) {
      const { syncListTypeWipe } = await import('./watchlistSyncService');
      await syncListTypeWipe('wishlist');
      return;
    }
    await syncLocalListsToServer(items);
  }

  /**
   * Replace local wishlist from remote (no push). Used by login sync when
   * remote wins.
   */
  replaceWishlistFromRemote(items: WatchlistSyncItem[]): void {
    const mapped: WishlistItem[] = items.map((item) => {
      const game: 'pokemon' | 'onepiece' = item.game === 'onepiece' ? 'onepiece' : 'pokemon';
      const card =
        (item.card as PokemonCard | OnePieceCard | undefined) ??
        ({
          id: item.cardId,
          name: item.cardName,
        } as PokemonCard);
      const out: WishlistItem = {
        id: item.id || `wish-${item.cardId}`,
        card,
        addedAt: item.addedAt ?? new Date().toISOString(),
        targetPrice: item.targetPrice,
        priority: (item.priority as WishlistPriority) || 'medium',
        notes: item.notes,
        game,
      };
      // Want-model fields ride along in the stored item; older rows have none.
      if (item.finish != null) out.finish = item.finish;
      if (item.condition != null) out.condition = item.condition as WantCondition;
      if (item.targetCents != null) out.targetCents = item.targetCents;
      if (item.targetCurrency) out.targetCurrency = item.targetCurrency as WantCurrency;
      // A recorded "no price when added" stays null; only rows from before the
      // want model (no such key) fall back to the card record when read.
      if (item.priceWhenAdded !== undefined) {
        out.priceWhenAdded = (item.priceWhenAdded as WantPriceMark | null) ?? null;
      }
      if (item.origin) out.origin = item.origin as WantOrigin;
      if (item.alert) out.alert = item.alert as WantAlertLink;
      if (item.acquired) out.acquired = item.acquired as WantAcquired;
      return out;
    });
    const pokemon = mapped.filter((i) => i.game !== 'onepiece');
    const onepiece = mapped.filter((i) => i.game === 'onepiece');
    localStorage.setItem(STORAGE_KEY_POKEMON, JSON.stringify(pokemon));
    localStorage.setItem(STORAGE_KEY_ONEPIECE, JSON.stringify(onepiece));
    notifyUpdated();
  }

  /** True when an open (not yet acquired) want exists for any finish of this card. */
  isWishlisted(cardId: string, game?: 'pokemon' | 'onepiece'): boolean {
    return this.getItems(game).some((item) => item.card.id === cardId && !item.acquired);
  }

  /** The open want for this card: the finish-less one first, else any finish. */
  getItem(cardId: string, game?: 'pokemon' | 'onepiece'): WishlistItem | undefined {
    const open = this.getItems(game).filter((item) => item.card.id === cardId && !item.acquired);
    return open.find((item) => finishOf(item) == null) ?? open[0];
  }

  /**
   * Add a want for one exact print (card + finish). An open want for the same
   * print is returned as it is; an acquired one does not block a new want.
   * Today's price for that finish is recorded as the price when added.
   */
  add(card: PokemonCard | OnePieceCard, options: AddWantOptions = {}): WishlistItem {
    const game = options.game ?? 'pokemon';
    const finish = finishOf({ finish: options.finish });
    const items = this.getItems(game);
    const existing = items.find((item) => samePrint(item, card.id, finish) && !item.acquired);
    if (existing) {
      return existing;
    }

    const now = options.now ?? new Date();
    const quoted =
      options.priceWhenAddedCents !== undefined
        ? options.priceWhenAddedCents
        : getCardQuote(card, finish).cents;
    const targetCents =
      options.targetCents !== undefined
        ? options.targetCents
        : options.targetPrice != null && options.targetPrice > 0
          ? Math.round(options.targetPrice * 100)
          : undefined;
    const item: WishlistItem = withLegacyTarget({
      id: `wish-${now.getTime()}-${Math.random().toString(36).slice(2, 9)}`,
      card,
      addedAt: now.toISOString(),
      targetPrice: options.targetPrice,
      priority: options.priority ?? 'medium',
      notes: options.notes,
      game,
      finish,
      condition: options.condition ?? null,
      ...(targetCents !== undefined ? { targetCents } : {}),
      targetCurrency: options.targetCurrency ?? 'USD',
      priceWhenAdded:
        quoted != null && quoted > 0
          ? { cents: quoted, currency: 'USD', asOf: now.toISOString(), basis: 'quote' }
          : null,
      origin: options.origin ?? null,
      alert: null,
      acquired: null,
    });
    items.push(item);
    this.save(items, game);
    return item;
  }

  update(id: string, updates: WantUpdate, game?: 'pokemon' | 'onepiece'): void {
    const items = this.getItems(game);
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) return;
    let next: WishlistItem = { ...items[index], ...updates };
    if ('targetCents' in updates || 'targetCurrency' in updates) next = withLegacyTarget(next);
    else if ('targetPrice' in updates) {
      // A legacy caller set a dollar target: keep the cents field in step.
      const cents =
        updates.targetPrice != null && updates.targetPrice > 0
          ? Math.round(updates.targetPrice * 100)
          : null;
      next = { ...next, targetCents: cents, targetCurrency: 'USD' };
    }
    items[index] = next;
    this.save(items, game);
  }

  /**
   * Mark these wants acquired (kept as history, not deleted). Only the ids
   * named are touched; the caller decides which wants a purchase resolves.
   */
  markAcquired(
    ids: string[],
    game: 'pokemon' | 'onepiece',
    acquired: Omit<WantAcquired, 'at'> & { at?: string }
  ): number {
    const wanted = new Set(ids);
    const at = acquired.at ?? new Date().toISOString();
    let changed = 0;
    const items = this.getItems(game).map((item) => {
      if (!wanted.has(item.id) || item.acquired) return item;
      changed += 1;
      return { ...item, acquired: { ...acquired, at } };
    });
    if (changed > 0) this.save(items, game);
    return changed;
  }

  /** Put an acquired want back on the open list. */
  reopen(id: string, game: 'pokemon' | 'onepiece'): void {
    const items = this.getItems(game);
    const index = items.findIndex((item) => item.id === id);
    if (index === -1 || !items[index].acquired) return;
    items[index] = { ...items[index], acquired: null };
    this.save(items, game);
  }

  /** Remove one want by its id (other finishes of the same card stay). */
  removeWant(id: string, game: 'pokemon' | 'onepiece'): void {
    const items = this.getItems(game);
    const next = items.filter((item) => item.id !== id);
    if (next.length !== items.length) this.save(next, game);
  }

  /** Remove the open wants for this card (every finish). Acquired history stays. */
  remove(cardId: string, game?: 'pokemon' | 'onepiece'): void {
    const items = this.getItems(game).filter(
      (item) => !(item.card.id === cardId && !item.acquired)
    );
    this.save(items, game);
  }

  toggle(card: PokemonCard | OnePieceCard, game: 'pokemon' | 'onepiece' = 'pokemon'): boolean {
    if (this.isWishlisted(card.id, game)) {
      this.remove(card.id, game);
      return false;
    }
    this.add(card, { game });
    return true;
  }

  /**
   * Open wants whose price for their own finish is at or below a USD target.
   * A missing price is never at target.
   */
  getAtTarget(game?: 'pokemon' | 'onepiece'): WishlistItem[] {
    return this.getItems(game).filter((item) => {
      if (item.acquired) return false;
      const usd = (item.targetCurrency ?? 'USD') === 'USD';
      const target =
        item.targetCents != null
          ? item.targetCents
          : item.targetPrice != null && item.targetPrice > 0
            ? Math.round(item.targetPrice * 100)
            : null;
      if (!usd || target == null || target <= 0) return false;
      const cents = getCardQuote(item.card, finishOf(item)).cents;
      return cents != null && cents > 0 && cents <= target;
    });
  }

  exportCsv(game?: 'pokemon' | 'onepiece'): string {
    const rows = [
      [
        'Name',
        'Set',
        'Number',
        'Finish',
        'Market',
        'Target',
        'Currency',
        'Priority',
        'Acquired',
        'Notes',
      ].join(','),
      ...this.getItems(game).map((item) => {
        const market = getCardQuote(item.card, finishOf(item)).cents;
        const currency = item.targetCurrency ?? 'USD';
        const target =
          item.targetCents != null
            ? currency === 'JPY'
              ? String(item.targetCents)
              : (item.targetCents / 100).toFixed(2)
            : item.targetPrice != null
              ? item.targetPrice.toFixed(2)
              : '';
        // Text cells go through the formula-safe writer: a name or note such as
        // `=HYPERLINK(...)` must open as text in a spreadsheet, never run.
        return [
          csvCell(item.card.name, 'always'),
          csvCell(item.card.set?.name ?? '', 'always'),
          csvCell(item.card.number ?? ''),
          csvCell(finishOf(item) ?? ''),
          // A missing price stays blank: it is not a $0 card.
          market != null && market > 0 ? (market / 100).toFixed(2) : '',
          target,
          target ? currency : '',
          csvCell(item.priority),
          item.acquired?.at?.slice(0, 10) ?? '',
          csvCell(item.notes ?? '', 'always'),
        ].join(',');
      }),
    ];
    return rows.join('\n');
  }
}

export const cardWishlistService = new CardWishlistService();
