import { PokemonCard, PokemonSet, PricePoint } from '../types/pokemon';
import { toReliableSetPricePoints } from '../utils/setValueHistory';
import { cacheService } from './cacheService';
import { env } from '../config/env';
import {
  buildVaultOwnershipIndex,
  isCardOwned,
  normalizeCardNumber,
  relinkVaultCardsToSetCatalog,
} from '../utils/vaultOwnership';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  centsToDollars,
  scopeToParams,
  slotsFromCatalogCards,
  summarizeScope,
  type BasketHistory,
  type ScopeSummary,
  type SetScope,
  type SlotRole,
} from '../features/sets/scope/setScope';
import { foldLotFinishes, lotsFromVault } from '../features/sets/scope/holdings';
import { vaultService } from './vaultService';

const BACKEND_BASE_URL = env.apiUrl;

/** A set as the set list sends it; language is absent when the catalog does not record it. */
export type SetListEntry = PokemonSet & { language?: 'en' | 'ja' | 'mixed' };

/** One catalog-defined slot of a card, as the set API sends it. */
export interface SetCardFinish {
  slotId: string;
  role: SlotRole;
  finish: string | null;
  /** The finish as the catalog spells it (e.g. reverseHolofoil). */
  catalogKey?: string | null;
  label: string | null;
  /** Dollars; null when this finish has no price. */
  price: number | null;
  priceDate: string | null;
  priceSource: 'market_sync' | 'tcgplayer_catalog' | null;
  /** The shared quote behind `price`: the reading /api/quotes gives for this print and finish. */
  quote?: SetSlotQuote | null;
}

/** What the shared quote resolver said for one slot (absent on older payloads). */
export interface SetSlotQuote {
  traceRef: string;
  status: 'resolved' | 'unknown';
  kind: string | null;
  feed: string | null;
  freshness: string | null;
  /** Market day the figure was really read. */
  observedDay: string | null;
  /** The receipt's line at rest: "$0.14 · Normal · Near Mint · Dec 18, 2026". */
  line: string;
  /** The finish the quote is for, as the receipt names it ("Normal"). */
  finishLabel?: string;
}

export interface SetTrackerCard extends PokemonCard {
  owned?: boolean;
  hasPriceData?: boolean;
  priceSource?: 'market_sync' | 'tcgplayer_catalog' | null;
  priceDate?: string | null;
  /** Reverse-holo market price; null when the reverse has no price. */
  reverseMarketPrice?: number | null;
  /** Catalog-defined slots (primary first). Missing on payloads from an older API. */
  finishes?: SetCardFinish[];
}

/**
 * A set's figures under one scope. Value, your part and cost to complete are
 * always computed over the same slots; the named figures (checklistValue,
 * masterSetValue) are there for comparison and say which scope they are.
 */
export interface SetSummary {
  setId: string;
  setName: string;
  releaseDate: string;
  /** Catalog cards in the set. */
  totalCards: number;
  wishlistCount: number;
  /** Everything under the requested scope, in cents. */
  scope: ScopeSummary;
  /** Dollar mirrors of the scope figures. */
  setValue: number;
  ownedValue: number;
  costToComplete: number;
  ownedCount: number;
  completionPct: number;
  /** Numbered-checklist value, whatever the scope. */
  checklistValue: number;
  /** Master-set value, whatever the scope. */
  masterSetValue: number;
}

export interface SetValueHistoryPoint {
  date: string;
  setValue: number;
  cardsPriced: number;
}

export type ValueHistoryRange = '1d' | '7d' | '30d' | '90d' | 'all';

export const VALUE_HISTORY_RANGES: { key: ValueHistoryRange; label: string }[] = [
  { key: '1d', label: '1D' },
  { key: '7d', label: '1W' },
  { key: '30d', label: '1M' },
  { key: '90d', label: '3M' },
  { key: 'all', label: 'All' },
];

export interface SetScopeHistory {
  range: ValueHistoryRange;
  requiredCount: number;
  /** Every slot of the scope as one stable basket. */
  value: BasketHistory;
  /** Today's missing slots as one stable basket; null when none were sent. */
  completion: BasketHistory | null;
}

export function summarizeSetCards(
  set: PokemonSet,
  cards: SetTrackerCard[],
  wishlistIds: Set<string>,
  scope: SetScope = NUMBERED_SCOPE
): SetSummary {
  const slots = slotsFromCatalogCards(cards);
  const lots = foldLotFinishes(
    lotsFromVault(vaultService.getVaultCards('pokemon'), cards, set),
    slots
  );
  const inScope = summarizeScope(slots, lots, scope);
  const numbered =
    scope.kind === 'numbered' ? inScope : summarizeScope(slots, lots, NUMBERED_SCOPE);
  const master = scope.kind === 'master' ? inScope : summarizeScope(slots, lots, MASTER_SCOPE);
  return {
    setId: set.id,
    setName: set.name,
    releaseDate: set.releaseDate,
    totalCards: cards.length,
    wishlistCount: wishlistIds.size,
    scope: inScope,
    setValue: centsToDollars(inScope.valueCents),
    ownedValue: centsToDollars(inScope.ownedValueCents),
    costToComplete: centsToDollars(inScope.missingCostCents),
    ownedCount: inScope.owned,
    completionPct: inScope.completionPct,
    checklistValue: centsToDollars(numbered.valueCents),
    masterSetValue: centsToDollars(master.valueCents),
  };
}

class SetTrackerService {
  /** Requests on the wire by what they ask; an entry goes when it settles. */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  /**
   * Callers asking the same thing at once (an effect run twice, as React's
   * StrictMode does in development) share one request. Nothing is kept after it
   * settles, so a failed request is never handed to a later caller.
   */
  private shared<T>(key: string, load: () => Promise<T>): Promise<T> {
    const pending = this.inFlight.get(key) as Promise<T> | undefined;
    if (pending) return pending;
    const request = load().finally(() => {
      if (this.inFlight.get(key) === request) this.inFlight.delete(key);
    });
    this.inFlight.set(key, request);
    return request;
  }

  private async fetchJson<T>(path: string): Promise<T> {
    const response = await fetch(`${BACKEND_BASE_URL}${path}`, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`API ${response.status}: ${response.statusText}`);
    }
    return response.json() as Promise<T>;
  }

  async getSets(): Promise<SetListEntry[]> {
    const cacheKey = 'set_tracker_sets_v6';
    const cached = cacheService.get<SetListEntry[]>(cacheKey);
    if (cached) return cached;

    const response = await this.fetchJson<{ data: SetListEntry[] }>('/api/cards/sets');
    const sets = response.data ?? [];
    cacheService.set(cacheKey, sets, 30 * 60 * 1000);
    return sets;
  }

  async getSetCards(setId: string): Promise<{
    set: PokemonSet;
    cards: SetTrackerCard[];
  }> {
    // Catalog is stable; ownership is applied from local vault (no giant ownedIds query).
    const catalogKey = `set_tracker_cards_v4_${setId}`;
    let set: PokemonSet;
    let cards: SetTrackerCard[];

    const cached = cacheService.get<{ set: PokemonSet; cards: SetTrackerCard[] }>(catalogKey);
    if (cached) {
      set = cached.set;
      cards = cached.cards;
    } else {
      // Callers asking while this set is on the wire share one request; ownership stays per caller.
      const catalog = await this.shared(catalogKey, async () => {
        const data = await this.fetchJson<{
          set: PokemonSet;
          data: SetTrackerCard[];
        }>(`/api/cards/sets/${encodeURIComponent(setId)}/cards`);
        const fetched = { set: data.set, cards: data.data };
        cacheService.set(catalogKey, fetched, 30 * 60 * 1000);
        return fetched;
      });
      set = catalog.set;
      cards = catalog.cards;
    }

    // Relink Collectr / slug vault rows onto catalog IDs for this set.
    relinkVaultCardsToSetCatalog(cards, set.id, set.name, 'pokemon');

    const owned = buildVaultOwnershipIndex('pokemon');
    return {
      set,
      cards: cards.map((card) => ({
        ...card,
        owned: isCardOwned(card, owned),
      })),
    };
  }

  async getSetSummary(
    setId: string,
    wishlistIds?: Set<string>,
    scope: SetScope = NUMBERED_SCOPE
  ): Promise<{ set: PokemonSet; summary: SetSummary }> {
    const wish = wishlistIds ?? new Set<string>();
    const { set, cards } = await this.getSetCards(setId);
    return { set, summary: summarizeSetCards(set, cards, wish, scope) };
  }

  /**
   * Price history under a scope: the whole scope as one stable basket and,
   * when `basketSlotIds` names today's missing slots, that basket too. One
   * Piece sets are read from their own catalog and daily price archive.
   */
  async getScopeHistory(
    setId: string,
    range: ValueHistoryRange,
    scope: SetScope,
    basketSlotIds: string[] | null,
    game: 'pokemon' | 'onepiece' = 'pokemon'
  ): Promise<SetScopeHistory> {
    const url = `${BACKEND_BASE_URL}/api/cards/sets/${encodeURIComponent(setId)}/scope-history`;
    const body = JSON.stringify({
      range,
      ...scopeToParams(scope),
      basketSlotIds,
      ...(game === 'onepiece' ? { game } : {}),
    });
    // The same question asked again while its answer is on the way waits for that answer.
    return this.shared(`POST ${url} ${body}`, async () => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body,
      });
      if (!response.ok) {
        throw new Error(`API ${response.status}: ${response.statusText}`);
      }
      return response.json() as Promise<SetScopeHistory>;
    });
  }

  async getSetValueHistory(
    setId: string,
    range: ValueHistoryRange = '30d'
  ): Promise<SetValueHistoryPoint[]> {
    const cacheKey = `set_value_history_v5_${setId}_${range}`;
    const cached = cacheService.get<SetValueHistoryPoint[]>(cacheKey);
    if (cached) return cached;

    const response = await this.fetchJson<{ data: SetValueHistoryPoint[] }>(
      `/api/cards/sets/${encodeURIComponent(setId)}/value-history?range=${range}`
    );
    const points = response.data ?? [];
    cacheService.set(cacheKey, points, 10 * 60 * 1000);
    return points;
  }

  toPricePoints(history: SetValueHistoryPoint[], totalCatalogCards?: number): PricePoint[] {
    return toReliableSetPricePoints(history, totalCatalogCards);
  }

  /** Completion % for index badges (vault-only, no API per set) */
  getCompletionForSet(setId: string, setName: string, totalCards: number): number {
    if (totalCards <= 0) return 0;
    const owned = buildVaultOwnershipIndex('pokemon');
    const matchedNumbers = new Set<string>();
    for (const entry of owned.entries) {
      const card = entry.card;
      if (!card) continue;
      const sameSet =
        card.set?.id === setId ||
        (card.set?.name || '').toLowerCase() === setName.toLowerCase() ||
        (card.set?.id || '').replace(/-/g, ' ').toLowerCase() === setName.toLowerCase();
      if (!sameSet) continue;
      const num = normalizeCardNumber(card.number) || card.id;
      if (num) matchedNumbers.add(num);
    }
    return (matchedNumbers.size / totalCards) * 100;
  }
}

export const setTrackerService = new SetTrackerService();
