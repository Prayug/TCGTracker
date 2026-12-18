import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

function exec(db: Database, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    db.exec(sql, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Simulated packs and their separate collection.
 * Reserved migration ids: 360–379. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const packsMigrations: Migration[] = [
  {
    id: 360,
    name: 'create_pack_pools',
    // One compact card pool per game, rebuilt from the catalog. It is a cache:
    // the server recreates it whenever it is missing or stale.
    up: (db) =>
      exec(
        db,
        `CREATE TABLE IF NOT EXISTS pack_pools (
           game TEXT PRIMARY KEY,
           version TEXT NOT NULL,
           format INTEGER NOT NULL,
           builtAt TEXT NOT NULL,
           cardCount INTEGER NOT NULL,
           payload TEXT NOT NULL
         )`
      ),
    down: (db) => exec(db, 'DROP TABLE IF EXISTS pack_pools'),
  },
  {
    id: 361,
    name: 'create_simulated_pulls',
    // Cards pulled from simulated packs. Deliberately its own table with no
    // link to user_collections or portfolio_lots: a simulated pull is never
    // owned, never priced into a portfolio and never has a cost basis.
    up: (db) =>
      exec(
        db,
        `CREATE TABLE IF NOT EXISTS simulated_pulls (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           user_id INTEGER NOT NULL,
           game TEXT NOT NULL,
           simulator TEXT NOT NULL,
           draw_id TEXT NOT NULL,
           pack_id TEXT NOT NULL,
           pack_name TEXT NOT NULL,
           card_id TEXT NOT NULL,
           card_name TEXT NOT NULL,
           set_name TEXT,
           card_number TEXT,
           rarity TEXT,
           image_url TEXT,
           pull_kind TEXT NOT NULL DEFAULT 'raw',
           grader TEXT,
           grade TEXT,
           value_cents INTEGER,
           pack_price_cents INTEGER,
           pool_version TEXT,
           opened_at TEXT NOT NULL,
           created_at TEXT NOT NULL DEFAULT (datetime('now')),
           FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
           UNIQUE (user_id, draw_id, card_id)
         );
         CREATE INDEX IF NOT EXISTS idx_simulated_pulls_user_game
           ON simulated_pulls (user_id, game, opened_at)`
      ),
    // Dropping this table would delete a user's saved pulls, so going back
    // leaves it in place.
    down: async () => undefined,
  },
];
