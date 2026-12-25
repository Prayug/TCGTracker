import { Database } from 'sqlite3';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';

export type WatchlistKind = 'watchlist' | 'wishlist' | 'tracked';

export interface WatchlistEntry {
  id: number;
  user_id: number;
  card_id: string;
  card_name: string;
  game: string;
  list_type: WatchlistKind;
  priority: string | null;
  target_price: number | null;
  notes: string | null;
  card_data: string | null;
  client_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface WatchlistSyncItem {
  id: string;
  cardId: string;
  cardName: string;
  game?: string;
  listType: WatchlistKind;
  priority?: string;
  targetPrice?: number;
  notes?: string;
  card?: unknown;
  addedAt?: string;
  initialPrice?: number;
  /** Exact price key of a wanted print (wishlist only). */
  finish?: string | null;
  condition?: string | null;
  targetCents?: number | null;
  targetCurrency?: string;
  priceWhenAdded?: unknown;
  origin?: unknown;
  alert?: unknown;
  acquired?: unknown;
}

/**
 * The card_id a row is stored under. A wishlist want that names a finish is
 * keyed `<cardId>::<finish>` so two finishes of one card can both be wanted
 * under the table's one-row-per-card unique key; every other row keeps the
 * plain card id, so rows written before this read exactly as they did.
 */
export function watchlistRowKey(
  item: Pick<WatchlistSyncItem, 'id' | 'cardId' | 'listType' | 'finish' | 'acquired'>
): string {
  if (item.listType !== 'wishlist') return item.cardId;
  const finish = typeof item.finish === 'string' ? item.finish.trim() : '';
  const base = finish ? `${item.cardId}::${finish}` : item.cardId;
  // An acquired want is history: keyed by its own id so a new want for the
  // same print can sit beside it.
  return item.acquired ? `${base}@${item.id}` : base;
}

/** The card and finish a stored row is for (see `watchlistRowKey`). */
export function parseWatchlistRowKey(key: string): { cardId: string; finish: string | null } {
  const plain = key.includes('@') ? key.slice(0, key.indexOf('@')) : key;
  const at = plain.indexOf('::');
  return at === -1
    ? { cardId: plain, finish: null }
    : { cardId: plain.slice(0, at), finish: plain.slice(at + 2) };
}

const UPSERT_SQL = `INSERT INTO user_watchlists
   (user_id, card_id, card_name, game, list_type, priority, target_price, notes, card_data, client_id)
 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT(user_id, card_id, list_type, game) DO UPDATE SET
   card_name = excluded.card_name,
   priority = excluded.priority,
   target_price = excluded.target_price,
   notes = excluded.notes,
   card_data = excluded.card_data,
   client_id = excluded.client_id,
   updated_at = CURRENT_TIMESTAMP`;

/**
 * Writes on one sqlite3 connection, one at a time. The connection is shared,
 * so two overlapping syncs (a bulk add sends several) would otherwise run
 * their BEGIN/DELETE/INSERT/COMMIT statements interleaved: the second BEGIN
 * fails and its ROLLBACK undoes the first sync's transaction mid-way.
 */
const writeQueues = new WeakMap<Database, Promise<unknown>>();

function exclusive<T>(db: Database, work: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(db) ?? Promise.resolve();
  const run = prev.then(work, work);
  writeQueues.set(
    db,
    run.catch(() => undefined)
  );
  return run;
}

export class WatchlistService {
  constructor(private db: Database) {}

  async ensureSchema(): Promise<void> {
    await runDb(
      this.db,
      `CREATE TABLE IF NOT EXISTS user_watchlists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        card_id TEXT NOT NULL,
        card_name TEXT NOT NULL,
        game TEXT NOT NULL DEFAULT 'pokemon',
        list_type TEXT NOT NULL CHECK(list_type IN ('watchlist', 'wishlist', 'tracked')),
        priority TEXT,
        target_price REAL,
        notes TEXT,
        card_data TEXT,
        client_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(user_id, card_id, list_type, game),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      )`
    );
    await runDb(
      this.db,
      'CREATE INDEX IF NOT EXISTS idx_user_watchlists_user ON user_watchlists(user_id)'
    );
    await runDb(
      this.db,
      'CREATE INDEX IF NOT EXISTS idx_user_watchlists_type ON user_watchlists(list_type)'
    );
  }

  async getForUser(userId: number, listType?: WatchlistKind): Promise<WatchlistEntry[]> {
    if (listType) {
      return allDbRows<WatchlistEntry>(
        this.db,
        'SELECT * FROM user_watchlists WHERE user_id = ? AND list_type = ? ORDER BY updated_at DESC',
        [userId, listType]
      );
    }
    return allDbRows<WatchlistEntry>(
      this.db,
      'SELECT * FROM user_watchlists WHERE user_id = ? ORDER BY list_type, updated_at DESC',
      [userId]
    );
  }

  /**
   * Full-replace sync scoped to the list_types present in `items`.
   * Other list types for the user are left untouched so wishlist/tracked
   * can sync independently.
   */
  async syncForUser(userId: number, items: WatchlistSyncItem[]): Promise<WatchlistEntry[]> {
    await exclusive(this.db, () => this.replaceForUser(userId, items));
    return this.getForUser(userId);
  }

  private async replaceForUser(userId: number, items: WatchlistSyncItem[]): Promise<void> {
    const types = [...new Set(items.map((i) => i.listType))];
    await runDb(this.db, 'BEGIN IMMEDIATE');
    try {
      if (types.length === 0) {
        // Empty payload with no types → clear nothing; callers that want a
        // full wipe should send an explicit listType wipe via remove APIs.
      } else {
        const placeholders = types.map(() => '?').join(',');
        await runDb(
          this.db,
          `DELETE FROM user_watchlists WHERE user_id = ? AND list_type IN (${placeholders})`,
          [userId, ...types]
        );
      }
      for (const item of items) {
        // Upsert, not insert: a payload naming one print twice keeps the last
        // entry instead of failing the whole sync on the unique key.
        await runDb(this.db, UPSERT_SQL, [
          userId,
          watchlistRowKey(item),
          item.cardName,
          item.game || 'pokemon',
          item.listType,
          item.priority ?? null,
          item.targetPrice ?? item.initialPrice ?? null,
          item.notes ?? null,
          item.card ? JSON.stringify(item) : null,
          item.id,
        ]);
      }
      await runDb(this.db, 'COMMIT');
    } catch (error) {
      await runDb(this.db, 'ROLLBACK');
      throw error;
    }
  }

  async upsert(userId: number, item: WatchlistSyncItem): Promise<WatchlistEntry> {
    // Read back in the same turn: a remove queued behind this write must not run in between.
    const row = await exclusive(this.db, async () => {
      await this.upsertRow(userId, item);
      return getDbRow<WatchlistEntry>(
        this.db,
        `SELECT * FROM user_watchlists
         WHERE user_id = ? AND card_id = ? AND list_type = ? AND game = ?`,
        [userId, watchlistRowKey(item), item.listType, item.game || 'pokemon']
      );
    });
    if (!row) throw new Error('Failed to upsert watchlist item');
    return row;
  }

  private async upsertRow(userId: number, item: WatchlistSyncItem): Promise<void> {
    await runDb(this.db, UPSERT_SQL, [
      userId,
      watchlistRowKey(item),
      item.cardName,
      item.game || 'pokemon',
      item.listType,
      item.priority ?? null,
      item.targetPrice ?? item.initialPrice ?? null,
      item.notes ?? null,
      item.card ? JSON.stringify(item) : null,
      item.id,
    ]);
  }

  async remove(
    userId: number,
    cardId: string,
    listType: WatchlistKind,
    game = 'pokemon'
  ): Promise<void> {
    await exclusive(this.db, () =>
      runDb(
        this.db,
        'DELETE FROM user_watchlists WHERE user_id = ? AND card_id = ? AND list_type = ? AND game = ?',
        [userId, cardId, listType, game]
      )
    );
  }

  async wipeListTypes(userId: number, listTypes: WatchlistKind[]): Promise<void> {
    if (listTypes.length === 0) return;
    const placeholders = listTypes.map(() => '?').join(',');
    await exclusive(this.db, () =>
      runDb(
        this.db,
        `DELETE FROM user_watchlists WHERE user_id = ? AND list_type IN (${placeholders})`,
        [userId, ...listTypes]
      )
    );
  }
}
