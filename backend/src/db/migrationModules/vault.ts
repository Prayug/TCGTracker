import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, (err) => (err ? reject(err) : resolve())));

/**
 * The vault lot store. Additive only: `user_collections` and `portfolio_lots`
 * are left exactly as they are. Their rows are read into lots per account by
 * PortfolioService the first time that account is used (and again whenever
 * another writer adds a legacy row), so nothing is rewritten at migration
 * time and the old tables stay as the untouched source to recover from.
 */
const VAULT_STORE_SCHEMA = [
  // One row per account: the sync cursor. `version` only ever grows; `epoch`
  // changes when history is no longer continuous (a restore), which tells
  // every device to reload instead of trusting its own version.
  `CREATE TABLE IF NOT EXISTS vault_accounts (
     user_id INTEGER PRIMARY KEY,
     epoch TEXT NOT NULL,
     version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
  // One row per acquisition. `lot_id` is minted by the device and is the
  // identity; `card_id` is only what the lot holds. Rows are tombstoned
  // (`deleted_at`), never removed.
  `CREATE TABLE IF NOT EXISTS vault_lots (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     lot_id TEXT NOT NULL,
     game TEXT NOT NULL CHECK (game IN ('pokemon', 'onepiece')),
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     variant TEXT,
     condition TEXT NOT NULL,
     quantity INTEGER NOT NULL CHECK (quantity >= 0),
     cost_state TEXT NOT NULL CHECK (cost_state IN ('known', 'unknown', 'legacy_unverified')),
     cost_unit_cents INTEGER,
     acquisition TEXT,
     acquired_at TEXT,
     notes TEXT,
     grade_json TEXT,
     card_json TEXT,
     extra_json TEXT,
     origin TEXT NOT NULL,
     game_source TEXT NOT NULL,
     version INTEGER NOT NULL,
     created_version INTEGER NOT NULL,
     deleted_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (user_id, lot_id),
     CHECK (
       (cost_state = 'unknown' AND cost_unit_cents IS NULL)
       OR (cost_state <> 'unknown' AND cost_unit_cents IS NOT NULL AND cost_unit_cents >= 0)
     ),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
  'CREATE INDEX IF NOT EXISTS idx_vault_lots_user_version ON vault_lots(user_id, version, id)',
  'CREATE INDEX IF NOT EXISTS idx_vault_lots_user_game ON vault_lots(user_id, game, version, id)',
  // Sales point at their lot by (user_id, lot_id). A lot row is never
  // deleted, so a sale can never lose the lot it came from.
  `CREATE TABLE IF NOT EXISTS vault_lot_sales (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     lot_id TEXT NOT NULL,
     sale_id TEXT NOT NULL,
     quantity INTEGER NOT NULL CHECK (quantity > 0),
     unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
     fees_cents INTEGER NOT NULL DEFAULT 0 CHECK (fees_cents >= 0),
     sold_at TEXT NOT NULL,
     notes TEXT,
     realized_cents INTEGER,
     voided_at TEXT,
     version INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (user_id, sale_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
     FOREIGN KEY (user_id, lot_id) REFERENCES vault_lots(user_id, lot_id)
   )`,
  'CREATE INDEX IF NOT EXISTS idx_vault_lot_sales_lot ON vault_lot_sales(user_id, lot_id)',
  // Photos, grading reports and binder pockets attached to a lot.
  `CREATE TABLE IF NOT EXISTS vault_lot_links (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     lot_id TEXT NOT NULL,
     link_id TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('image', 'grading_report', 'binder_pocket')),
     ref TEXT NOT NULL,
     data_json TEXT,
     removed_at TEXT,
     version INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (user_id, link_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
     FOREIGN KEY (user_id, lot_id) REFERENCES vault_lots(user_id, lot_id)
   )`,
  'CREATE INDEX IF NOT EXISTS idx_vault_lot_links_lot ON vault_lot_links(user_id, lot_id)',
  // Every mutation the server has decided on, applied or refused. The row is
  // the idempotency record (`mutation_id`), and `undo_json` holds the lots as
  // they were before it, which is what makes a group undoable.
  `CREATE TABLE IF NOT EXISTS vault_mutations (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     mutation_id TEXT NOT NULL,
     device_id TEXT NOT NULL,
     seq INTEGER,
     base_version INTEGER NOT NULL,
     kind TEXT,
     label TEXT,
     client_time TEXT,
     status TEXT NOT NULL CHECK (status IN ('applied', 'conflict')),
     version INTEGER,
     request_hash TEXT NOT NULL,
     result_json TEXT NOT NULL,
     undo_json TEXT,
     undoes TEXT,
     undone_by TEXT,
     created_at TEXT NOT NULL,
     UNIQUE (user_id, mutation_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
  // Which device changed which lot at which version: the evidence for
  // "someone else changed this after the version you had seen".
  `CREATE TABLE IF NOT EXISTS vault_lot_changes (
     user_id INTEGER NOT NULL,
     lot_id TEXT NOT NULL,
     version INTEGER NOT NULL,
     device_id TEXT NOT NULL,
     PRIMARY KEY (user_id, lot_id, version),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS vault_devices (
     user_id INTEGER NOT NULL,
     device_id TEXT NOT NULL,
     last_seq INTEGER NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (user_id, device_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) WITHOUT ROWID`,
  // Which legacy rows have been read into lots, so the import runs once per
  // row and a later change to a legacy row can be told from one already seen.
  `CREATE TABLE IF NOT EXISTS vault_legacy_imports (
     user_id INTEGER NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('user_collections', 'portfolio_lots')),
     source_id INTEGER NOT NULL,
     lot_id TEXT,
     status TEXT NOT NULL CHECK (status IN ('imported', 'merged', 'recovery')),
     source_quantity INTEGER,
     imported_at TEXT NOT NULL,
     PRIMARY KEY (user_id, source, source_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) WITHOUT ROWID`,
  // Legacy records that could not be turned into a lot, kept verbatim.
  `CREATE TABLE IF NOT EXISTS vault_recovery (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('legacy_sync', 'legacy_migration')),
     reason TEXT NOT NULL,
     raw_json TEXT NOT NULL,
     content_hash TEXT NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (user_id, content_hash),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
];

/**
 * Vault lots, versioned mutations, tombstones and account sync.
 * Reserved migration ids: 100–119. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const vaultMigrations: Migration[] = [
  {
    id: 100,
    name: 'vault_lot_store',
    up: async (db: Database) => {
      for (const sql of VAULT_STORE_SCHEMA) await run(db, sql);
    },
    down: async () => {
      // The lot store holds collector data. It is never dropped by a rollback.
    },
  },
];
