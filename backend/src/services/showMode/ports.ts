/**
 * The three places Card Show Mode touches another area's data, kept behind
 * small interfaces so the service never reaches into their tables itself and
 * tests can swap them.
 */

import type { Database } from 'sqlite3';
import type { BinderService } from '../binderService';
import {
  parseWatchlistRowKey,
  watchlistRowKey,
  type WatchlistEntry,
  type WatchlistService,
  type WatchlistSyncItem,
} from '../watchlistService';
import { getDbRow } from '../../utils/dbAsync';

/** A wishlist row exactly as it was, so undoing a purchase can put it back. */
export type WantSnapshot = WatchlistEntry;

export interface WantsPort {
  /**
   * Open wishlist entries this purchase satisfies: same game and card, and either
   * the same finish or a want that names no finish. A want for another finish of
   * the card stays on the list.
   */
  find(
    userId: number,
    cards: Array<{ game: string; cardId: string; finish?: string | null }>
  ): Promise<WantSnapshot[]>;
  /** The print was bought: take it off the wishlist. Safe to repeat. */
  resolve(userId: number, wants: WantSnapshot[]): Promise<void>;
  /** The purchase was undone: put the entries back. Safe to repeat. */
  restore(userId: number, wants: WantSnapshot[]): Promise<void>;
}

function syncItemFrom(row: WantSnapshot): WatchlistSyncItem {
  // The service stores the whole sync item in `card_data` when it had a card
  // snapshot; handing that same item back reproduces the stored row.
  if (row.card_data) {
    try {
      const stored = JSON.parse(row.card_data) as WatchlistSyncItem;
      // A want that names a finish is stored under `cardId::finish`, so compare row keys.
      if (stored && typeof stored === 'object' && watchlistRowKey(stored) === row.card_id) {
        return stored;
      }
    } catch {
      // Fall through to the plain columns.
    }
  }
  return {
    id: row.client_id ?? `${row.list_type}:${row.card_id}`,
    cardId: row.card_id,
    cardName: row.card_name,
    game: row.game,
    listType: row.list_type,
    ...(row.priority != null ? { priority: row.priority } : {}),
    ...(row.target_price != null ? { targetPrice: row.target_price } : {}),
    ...(row.notes != null ? { notes: row.notes } : {}),
  };
}

export function watchlistWants(service: WatchlistService): WantsPort {
  return {
    async find(userId, cards) {
      if (cards.length === 0) return [];
      const rows = await service.getForUser(userId, 'wishlist');
      return rows.filter((row) => {
        // `@` marks an acquired want kept as history: nothing left to resolve.
        if (row.card_id.includes('@')) return false;
        const key = parseWatchlistRowKey(row.card_id);
        return cards.some(
          (card) =>
            card.game === row.game &&
            card.cardId === key.cardId &&
            (key.finish === null || key.finish === (card.finish ?? null))
        );
      });
    },
    async resolve(userId, wants) {
      for (const want of wants) await service.remove(userId, want.card_id, 'wishlist', want.game);
    },
    async restore(userId, wants) {
      for (const want of wants) await service.upsert(userId, syncItemFrom(want));
    },
  };
}

export interface PocketsPort {
  /** The vault link reference for a pocket this collector owns, or `null` when it is not theirs. */
  refFor(userId: number, binderId: number, slotId: number): Promise<string | null>;
}

export function binderPockets(service: BinderService): PocketsPort {
  return {
    async refFor(userId, binderId, slotId) {
      const binder = await service.getBinder(binderId, userId);
      if (!binder) return null;
      const slot = await service.getSlot(slotId);
      return slot && slot.binder_id === binderId ? `binder:${binderId}/slot:${slotId}` : null;
    },
  };
}

/** How the vault recorded one transaction group. */
export interface VaultLedgerEntry {
  status: 'applied' | 'conflict';
  /** Set when a later mutation reversed it. */
  undoneBy: string | null;
  version: number | null;
}

export interface VaultLedgerPort {
  find(userId: number, mutationId: string): Promise<VaultLedgerEntry | null>;
}

/**
 * Reads the vault's own mutation record. The vault service has no public
 * lookup for one mutation yet, so this is a read-only query of its table.
 */
export function vaultLedger(db: Database): VaultLedgerPort {
  return {
    async find(userId, mutationId) {
      const row = await getDbRow<{
        status: 'applied' | 'conflict';
        undone_by: string | null;
        version: number | null;
      }>(
        db,
        'SELECT status, undone_by, version FROM vault_mutations WHERE user_id = ? AND mutation_id = ?',
        [userId, mutationId]
      );
      return row ? { status: row.status, undoneBy: row.undone_by, version: row.version } : null;
    },
  };
}
