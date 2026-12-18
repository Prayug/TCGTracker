import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Movers, market summaries and public snapshots.
 * Reserved migration ids: 140–159. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const marketMigrations: Migration[] = [
  {
    id: 140,
    name: 'market_summaries',
    /**
     * One row per (kind, game, basis, window): the last complete precomputed
     * summary. Requests read this instead of ranking the price history; a new
     * version replaces the row only once it is complete. Derived data only.
     */
    up: async (db) => {
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS market_summaries (
          summaryKey TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          game TEXT NOT NULL,
          basis TEXT NOT NULL,
          windowDays INTEGER NOT NULL,
          algoVersion TEXT NOT NULL,
          dataVersion TEXT NOT NULL,
          asOfDate TEXT,
          payload TEXT NOT NULL,
          computedAt TEXT NOT NULL,
          computeMs INTEGER NOT NULL DEFAULT 0
        )`
      );
    },
    down: async (db) => {
      await run(db, 'DROP TABLE IF EXISTS market_summaries');
    },
  },
];
