import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';
import { allDbRows, runDb } from '../../utils/dbAsync';

/**
 * Binder layouts, pockets, planner and wishlist.
 * Reserved migration ids: 240–259 (240–249 albums, 250–259 planner).
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */

async function hasColumn(db: Database, table: string, column: string): Promise<boolean> {
  const cols = await allDbRows<{ name: string }>(db, `PRAGMA table_info(${table})`);
  return cols.some((c) => c.name === column);
}

async function addColumn(db: Database, table: string, column: string, ddl: string) {
  if (!(await hasColumn(db, table, column))) {
    await runDb(db, `ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

export const bindersMigrations: Migration[] = [
  {
    id: 240,
    name: 'binder_albums_layouts_and_pocket_types',
    up: async (db) => {
      // Albums: a page layout instead of a hardcoded nine, a version for
      // stale-tab detection, a cover choice and a private preview token.
      // Existing binders were all nine-pocket pages, so they read as 3x3.
      await addColumn(db, 'binders', 'layout', `TEXT NOT NULL DEFAULT '3x3'`);
      await addColumn(db, 'binders', 'version', 'INTEGER NOT NULL DEFAULT 1');
      await addColumn(db, 'binders', 'cover_json', 'TEXT');
      await addColumn(db, 'binders', 'share_token', 'TEXT');
      await runDb(
        db,
        'CREATE UNIQUE INDEX IF NOT EXISTS ux_binders_share_token ON binders(share_token) WHERE share_token IS NOT NULL'
      );
      // Pockets: a planned print (every existing row came from the planner),
      // a real owned copy (a vault lot and one copy of it) or an intentional
      // vacancy left by a sale. An empty pocket has no row.
      await addColumn(db, 'binder_slots', 'kind', `TEXT NOT NULL DEFAULT 'planned'`);
      await addColumn(db, 'binder_slots', 'vault_lot_id', 'TEXT');
      await addColumn(db, 'binder_slots', 'copy_index', 'INTEGER');
      // `<user>:<lot>:<copy>` for a physical placement, NULL for a planned
      // print, a vacancy or a virtual mirror. The unique index is what makes
      // one physical copy sit in at most one physical pocket.
      await addColumn(db, 'binder_slots', 'copy_key', 'TEXT');
      await addColumn(db, 'binder_slots', 'is_mirror', 'INTEGER NOT NULL DEFAULT 0');
      await addColumn(db, 'binder_slots', 'locked', 'INTEGER NOT NULL DEFAULT 0');
      await addColumn(db, 'binder_slots', 'vacated_at', 'TEXT');
      await addColumn(db, 'binder_slots', 'vacancy_reason', 'TEXT');
      await runDb(
        db,
        'CREATE UNIQUE INDEX IF NOT EXISTS ux_binder_slots_copy_key ON binder_slots(copy_key) WHERE copy_key IS NOT NULL'
      );
      await runDb(
        db,
        'CREATE INDEX IF NOT EXISTS idx_binder_slots_lot ON binder_slots(vault_lot_id) WHERE vault_lot_id IS NOT NULL'
      );
    },
    // Columns are left in place: dropping them would lose pocket assignments.
    down: async (db) => {
      await runDb(db, 'DROP INDEX IF EXISTS ux_binder_slots_copy_key');
      await runDb(db, 'DROP INDEX IF EXISTS idx_binder_slots_lot');
      await runDb(db, 'DROP INDEX IF EXISTS ux_binders_share_token');
    },
  },
  {
    id: 250,
    name: 'binder_planner_saved_plans',
    up: async (db) => {
      // A saved plan keeps the exact pockets, the price basis and day it was
      // planned at, and every subtotal, so a reload can recompute and compare
      // them. Subtotals are integer cents; an unknown price is a count, not 0.
      await runDb(
        db,
        `CREATE TABLE IF NOT EXISTS binder_plans (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           user_id INTEGER NOT NULL,
           binder_id INTEGER,
           name TEXT NOT NULL,
           game TEXT NOT NULL CHECK (game IN ('pokemon', 'onepiece')),
           prompt TEXT,
           schema_version INTEGER NOT NULL,
           constraints_json TEXT NOT NULL,
           pockets_json TEXT NOT NULL,
           subtotals_json TEXT NOT NULL,
           basis_purpose TEXT NOT NULL,
           basis_label TEXT NOT NULL,
           priced_day TEXT NOT NULL,
           priced_at TEXT NOT NULL,
           snapshot_id TEXT,
           policy_version TEXT NOT NULL,
           budget_cents INTEGER,
           purchase_cents INTEGER NOT NULL CHECK (purchase_cents >= 0),
           owned_value_cents INTEGER NOT NULL CHECK (owned_value_cents >= 0),
           page_value_cents INTEGER NOT NULL CHECK (page_value_cents >= 0),
           unknown_price_count INTEGER NOT NULL DEFAULT 0,
           created_at TEXT NOT NULL,
           FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
         )`
      );
      await runDb(
        db,
        'CREATE INDEX IF NOT EXISTS idx_binder_plans_user ON binder_plans(user_id, id)'
      );
    },
    // The table is kept: dropping it would lose saved plans.
    down: async (db) => {
      await runDb(db, 'DROP INDEX IF EXISTS idx_binder_plans_user');
    },
  },
];
