import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Price observations, quote traces and mapping quarantine.
 * Reserved migration ids: 120–139. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const pricingMigrations: Migration[] = [
  {
    id: 120,
    name: 'pricing_mapping_quarantine',
    up: async (db) => {
      // Review queue for external-id joins that lack positive evidence. A
      // quarantined identifier keeps its raw rows; it only stops pricing.
      // Entries are released, never deleted, so every correction is reversible
      // and leaves a record of who made it and why.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS pricing_mapping_quarantine (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           unique_identifier TEXT NOT NULL,
           card_id TEXT,
           provider TEXT,
           provider_product_id TEXT,
           reason TEXT NOT NULL,
           evidence_json TEXT,
           status TEXT NOT NULL DEFAULT 'quarantined'
             CHECK (status IN ('quarantined', 'released')),
           created_at TEXT NOT NULL,
           created_by TEXT NOT NULL,
           released_at TEXT,
           released_by TEXT,
           release_note TEXT
         )`
      );
      await run(
        db,
        `CREATE INDEX IF NOT EXISTS idx_pricing_quarantine_identifier
           ON pricing_mapping_quarantine(unique_identifier, status)`
      );
    },
    down: async () => {
      // The review history is kept; down migrations never drop tables here.
    },
  },
];
