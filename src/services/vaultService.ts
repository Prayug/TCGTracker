import {
  VaultCard,
  VaultStats,
  PokemonCard,
  CardCondition,
  VaultActivityItem,
  VaultActivityAction,
} from '../types/pokemon';
import { vaultClient } from '../features/vault/sync';
import { hasUsableCardImage, withResolvedCardImages } from '../utils/tcgPlayerImages';
import {
  holdingMarketValue,
  isAssumedCost,
  knownCostBasis,
  normalizePurchasePrice,
} from '../utils/vaultCost';

const VAULT_STORAGE_KEY_POKEMON = 'tcg_vault_cards_pokemon';
const VAULT_STORAGE_KEY_ONEPIECE = 'tcg_vault_cards_onepiece';
const ACTIVITY_KEY_POKEMON = 'tcg_vault_activity_pokemon';
const ACTIVITY_KEY_ONEPIECE = 'tcg_vault_activity_onepiece';
const ACTIVITY_CAP = 200;

function getStorageKey(game?: 'pokemon' | 'onepiece'): string {
  if (game === 'onepiece') return VAULT_STORAGE_KEY_ONEPIECE;
  return VAULT_STORAGE_KEY_POKEMON;
}

function getActivityKey(game?: 'pokemon' | 'onepiece'): string {
  if (game === 'onepiece') return ACTIVITY_KEY_ONEPIECE;
  return ACTIVITY_KEY_POKEMON;
}

function asVaultCardArray(value: unknown): VaultCard[] {
  if (Array.isArray(value)) return value as VaultCard[];
  if (value && typeof value === 'object') {
    const items =
      (value as { items?: unknown; cards?: unknown }).items ?? (value as { cards?: unknown }).cards;
    if (Array.isArray(items)) return items as VaultCard[];
  }
  return [];
}

function hydrateVaultCardImages(cards: VaultCard[]): { cards: VaultCard[]; changed: boolean } {
  if (!Array.isArray(cards)) return { cards: [], changed: false };
  let changed = false;
  const next = cards.map((entry) => {
    if (!entry?.card) return entry;
    if (hasUsableCardImage(entry.card?.images)) return entry;
    const card = withResolvedCardImages(entry.card);
    if (card === entry.card) return entry;
    if (!hasUsableCardImage(card.images)) return entry;
    changed = true;
    return { ...entry, card };
  });
  return { cards: next, changed };
}

class VaultService {
  /**
   * Open holdings of one game, one entry per lot. The array is a view of the
   * vault store (`vaultClient`); edit through this service or the client,
   * never by writing the array.
   */
  getVaultCards(game?: 'pokemon' | 'onepiece'): VaultCard[] {
    try {
      vaultClient.ensureProjection();
      const stored = localStorage.getItem(getStorageKey(game));
      const cards = stored ? asVaultCardArray(JSON.parse(stored)) : [];
      // Image fallbacks are filled in for display only; they are not a change to the lot.
      return hydrateVaultCardImages(cards).cards;
    } catch (error) {
      console.error('Error loading vault cards:', error);
      return [];
    }
  }

  addToVault(
    card: PokemonCard,
    /** Price paid per copy; null/NaN = unknown (never replaced with market). */
    purchasePrice: number | null,
    quantity: number = 1,
    condition: CardCondition = 'raw',
    notes?: string,
    game: 'pokemon' | 'onepiece' = 'pokemon',
    /** The exact finish chosen (a price key such as `unlimitedHolofoil`); recorded as the lot's variant. */
    variant: string | null = null
  ): VaultCard {
    const cardWithImages = withResolvedCardImages(card);
    const cost = normalizePurchasePrice(purchasePrice);

    const vaultCard: VaultCard = {
      id: `vault-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      card: cardWithImages,
      purchasePrice: cost.purchasePrice,
      costKnown: cost.costKnown,
      purchaseDate: new Date().toISOString(),
      quantity,
      condition,
      notes,
      game,
      ...(variant ? { variant } : {}),
    };

    // One acquisition is one lot: a second purchase of the same card never merges into the first.
    vaultClient.upsertLegacyEntries([vaultCard], 'add');
    this.appendActivity(
      {
        action: 'add',
        cardName: cardWithImages.name,
        detail: cost.costKnown
          ? `${quantity}× @ $${cost.purchasePrice.toFixed(2)}`
          : `${quantity}× · cost not recorded`,
      },
      game
    );

    return vaultCard;
  }

  updateVaultCard(
    id: string,
    updates: Partial<Omit<VaultCard, 'id' | 'card'>>,
    game?: 'pokemon' | 'onepiece'
  ): void {
    const vaultCards = this.getVaultCards(game);
    const index = vaultCards.findIndex((vc) => vc.id === id);

    if (index !== -1) {
      const prev = vaultCards[index];
      const next = { ...prev, ...updates };
      if (updates.purchasePrice !== undefined && updates.costKnown === undefined) {
        // Editing the price field: a typed value is a known cost.
        Object.assign(next, normalizePurchasePrice(updates.purchasePrice));
      }
      vaultClient.upsertLegacyEntries([next], 'edit');
      this.appendActivity(
        {
          action: 'update',
          cardName: prev.card.name,
          detail: 'Edited holding',
        },
        game
      );
    }
  }

  /**
   * Mark stored prices as really paid, for holdings whose cost is unverified.
   * The price itself is not changed; only the user's confirmation is recorded.
   */
  confirmCosts(ids: string[], game?: 'pokemon' | 'onepiece'): number {
    const wanted = new Set(ids);
    const confirmed: VaultCard[] = [];
    for (const vc of this.getVaultCards(game)) {
      if (!wanted.has(vc.id) || vc.costKnown !== undefined || !(vc.purchasePrice > 0)) continue;
      confirmed.push({ ...vc, costKnown: true });
    }
    const count = confirmed.length;
    if (count === 0) return 0;
    vaultClient.upsertLegacyEntries(confirmed, 'edit', 'Confirmed costs');
    this.appendActivity(
      { action: 'update', detail: `Confirmed cost on ${count} holding${count === 1 ? '' : 's'}` },
      game
    );
    return count;
  }

  removeFromVault(id: string, game?: 'pokemon' | 'onepiece'): void {
    const vaultCards = this.getVaultCards(game);
    const removed = vaultCards.find((vc) => vc.id === id);
    // An explicit delete of this one lot, scoped to the lot's own game.
    if (removed && vaultClient.getLot(id)) vaultClient.removeLot(id);
    if (removed) {
      this.appendActivity(
        {
          action: 'remove',
          cardName: removed.card.name,
        },
        game
      );
    }
  }

  getVaultStats(game?: 'pokemon' | 'onepiece'): VaultStats {
    const vaultCards = this.getVaultCards(game);

    const totalCards = vaultCards.reduce((sum, vc) => sum + vc.quantity, 0);
    const entryCount = vaultCards.length;
    const uniqueCards = new Set(vaultCards.map((vc) => vc.card.id)).size;
    const assumedCostCount = vaultCards.filter(isAssumedCost).length;

    // An unknown cost is never filled in with the market price: the basis is
    // what was really paid, and profit compares only copies with a recorded
    // cost and a market price (the shared summarizeVaultLots rule).
    let totalValue = 0;
    let currentValue = 0;
    let comparableBasis = 0;
    let comparableMarket = 0;
    for (const vc of vaultCards) {
      const market = holdingMarketValue(vc);
      const basis = knownCostBasis(vc);
      currentValue += market;
      if (basis === null) continue;
      totalValue += basis;
      if (market > 0) {
        comparableBasis += basis;
        comparableMarket += market;
      }
    }

    const profit = comparableMarket - comparableBasis;
    const profitPercentage = comparableBasis > 0 ? (profit / comparableBasis) * 100 : 0;

    return {
      totalCards,
      totalValue,
      currentValue,
      profit,
      profitPercentage,
      entryCount,
      uniqueCards,
      assumedCostCount,
    };
  }

  isInVault(cardId: string, game?: 'pokemon' | 'onepiece'): boolean {
    const vaultCards = this.getVaultCards(game);
    return vaultCards.some((vc) => vc.card.id === cardId);
  }

  getVaultEntriesForCard(cardId: string, game?: 'pokemon' | 'onepiece'): VaultCard[] {
    const vaultCards = this.getVaultCards(game);
    return vaultCards.filter((vc) => vc.card.id === cardId);
  }

  /**
   * Apply edited holdings (used when relinking Collectr ids to catalog ids).
   * Holdings in the list are added or edited; holdings missing from it are
   * left alone, because a list can never be assumed to be the whole vault.
   */
  replaceVaultCards(vaultCards: VaultCard[], game?: 'pokemon' | 'onepiece'): void {
    vaultClient.upsertLegacyEntries(
      vaultCards.map((entry) => ({ ...entry, game: entry.game || game || 'pokemon' })),
      'edit'
    );
  }

  /** Delete every open lot of ONE game, as a single undoable change. Returns its id. */
  clearVault(game?: 'pokemon' | 'onepiece'): string | null {
    const scope = game ?? 'pokemon';
    const lots = vaultClient.getLots(scope);
    if (lots.length === 0) return null;
    const { mutationId } = vaultClient.applyTransaction({
      ops: lots.map((lot) => ({ type: 'lot.delete' as const, lotId: lot.lotId, game: scope })),
      kind: 'delete',
      label: 'Vault cleared',
    });
    this.appendActivity({ action: 'clear', detail: 'Vault cleared' }, game);
    return mutationId;
  }

  exportVault(game?: 'pokemon' | 'onepiece'): string {
    const vaultCards = this.getVaultCards(game);
    return JSON.stringify(vaultCards, null, 2);
  }

  importVault(jsonData: string, game?: 'pokemon' | 'onepiece'): void {
    try {
      const vaultCards = asVaultCardArray(JSON.parse(jsonData));
      if (vaultCards.length === 0) {
        throw new Error('Vault JSON must be a non-empty array of holdings');
      }
      if (!vaultCards.every((e) => e && typeof e === 'object' && e.card && e.id)) {
        throw new Error('Each holding needs id and card fields');
      }
      const { cards } = hydrateVaultCardImages(vaultCards);
      const normalized = cards.map((entry) => ({
        ...entry,
        notes: entry.notes ?? undefined,
        // Legacy rows keep no flag, so a cost that matches market stays
        // recognisable as unverified rather than becoming a confirmed cost.
        ...(typeof entry.costKnown === 'boolean'
          ? { purchasePrice: entry.costKnown ? entry.purchasePrice : 0 }
          : { purchasePrice: entry.purchasePrice }),
        game: entry.game || game || 'pokemon',
      }));
      // Additive: holdings in the file are added or updated, nothing else is removed.
      vaultClient.upsertLegacyEntries(
        normalized,
        'import',
        `Imported ${normalized.length} holdings`
      );
      this.appendActivity(
        {
          action: 'import',
          detail: `Imported ${normalized.length} holdings`,
        },
        game
      );
    } catch (error) {
      console.error('Error importing vault data:', error);
      throw new Error('Invalid vault data format');
    }
  }

  getActivity(game?: 'pokemon' | 'onepiece'): VaultActivityItem[] {
    try {
      const raw = localStorage.getItem(getActivityKey(game));
      return raw ? (JSON.parse(raw) as VaultActivityItem[]) : [];
    } catch {
      return [];
    }
  }

  appendActivity(
    partial: { action: VaultActivityAction; cardName?: string; detail?: string },
    game?: 'pokemon' | 'onepiece'
  ): void {
    try {
      const list = this.getActivity(game);
      const item: VaultActivityItem = {
        id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        action: partial.action,
        cardName: partial.cardName,
        detail: partial.detail,
        at: new Date().toISOString(),
      };
      const next = [item, ...list].slice(0, ACTIVITY_CAP);
      localStorage.setItem(getActivityKey(game), JSON.stringify(next));
    } catch (error) {
      console.error('Error saving vault activity:', error);
    }
  }
}

export const vaultService = new VaultService();
