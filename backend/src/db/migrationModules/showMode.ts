import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, (err) => (err ? reject(err) : resolve())));

/**
 * Card Show Mode. Amounts are integer cents and the checks below keep the
 * rules in the database too: a price that is not known is NULL, a reference
 * value is never 0, and nothing is negative.
 */
const SHOW_MODE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS show_sessions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     session_id TEXT NOT NULL,
     name TEXT NOT NULL,
     game TEXT CHECK (game IS NULL OR game IN ('pokemon', 'onepiece')),
     budget_cents INTEGER NOT NULL CHECK (budget_cents >= 0),
     settings_json TEXT,
     prep_json TEXT,
     status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
     started_at TEXT NOT NULL,
     closed_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (user_id, session_id),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
  // One row per print on the table. `item_id` is minted by the device.
  // Removing a card sets `removed_at`; the row stays for the day's record.
  `CREATE TABLE IF NOT EXISTS show_stack_items (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     session_id TEXT NOT NULL,
     item_id TEXT NOT NULL,
     quantity INTEGER NOT NULL CHECK (quantity > 0),
     ask_cents INTEGER CHECK (ask_cents IS NULL OR ask_cents >= 0),
     reference_unit_cents INTEGER CHECK (reference_unit_cents IS NULL OR reference_unit_cents > 0),
     item_json TEXT NOT NULL,
     removed_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (user_id, session_id, item_id),
     FOREIGN KEY (user_id, session_id) REFERENCES show_sessions(user_id, session_id) ON DELETE CASCADE
   )`,
  // An offer is a quote. Whether it was bought is read from show_transactions
  // and the vault's own record, never from a flag here.
  `CREATE TABLE IF NOT EXISTS show_offers (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     session_id TEXT NOT NULL,
     offer_id TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'declined')),
     cash_cents INTEGER NOT NULL CHECK (cash_cents >= 0),
     trade_credit_cents INTEGER NOT NULL DEFAULT 0 CHECK (trade_credit_cents >= 0),
     trade_percent_ppm INTEGER CHECK (trade_percent_ppm IS NULL OR trade_percent_ppm BETWEEN 0 AND 1000000),
     lines_json TEXT NOT NULL,
     trade_lines_json TEXT NOT NULL DEFAULT '[]',
     note TEXT,
     decline_reason TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     decided_at TEXT,
     UNIQUE (user_id, session_id, offer_id),
     FOREIGN KEY (user_id, session_id) REFERENCES show_sessions(user_id, session_id) ON DELETE CASCADE
   )`,
  // What a seller may see. `payload_json` is the sanitised projection and the
  // only thing the public route reads; the token itself is never stored.
  `CREATE TABLE IF NOT EXISTS show_offer_shares (
     token_hash TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL,
     session_id TEXT NOT NULL,
     offer_id TEXT NOT NULL,
     payload_json TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     revoked_at TEXT,
     created_at TEXT NOT NULL,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   ) WITHOUT ROWID`,
  'CREATE INDEX IF NOT EXISTS idx_show_offer_shares_offer ON show_offer_shares(user_id, session_id, offer_id)',
  // One row per decision to buy. `idempotency_key` makes a retry find the
  // first decision; `vault_mutation_id` names the vault transaction group that
  // holds the lots, and that group's state is the state of the purchase.
  `CREATE TABLE IF NOT EXISTS show_transactions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     session_id TEXT NOT NULL,
     offer_id TEXT NOT NULL,
     transaction_id TEXT NOT NULL,
     idempotency_key TEXT NOT NULL,
     request_hash TEXT NOT NULL,
     vault_mutation_id TEXT NOT NULL,
     vault_device_id TEXT NOT NULL,
     undo_attempts INTEGER NOT NULL DEFAULT 0 CHECK (undo_attempts >= 0),
     cash_cents INTEGER NOT NULL CHECK (cash_cents >= 0),
     trade_credit_cents INTEGER NOT NULL CHECK (trade_credit_cents >= 0),
     plan_json TEXT NOT NULL,
     wants_resolved_at TEXT,
     created_at TEXT NOT NULL,
     UNIQUE (user_id, transaction_id),
     UNIQUE (user_id, idempotency_key),
     UNIQUE (user_id, session_id, offer_id),
     FOREIGN KEY (user_id, session_id) REFERENCES show_sessions(user_id, session_id) ON DELETE CASCADE
   )`,
];

/**
 * Card Show Mode sessions, stacks, offers and transactions.
 * Reserved migration ids: 200–219. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const showModeMigrations: Migration[] = [
  {
    id: 200,
    name: 'show_mode_sessions_offers_transactions',
    up: async (db) => {
      for (const sql of SHOW_MODE_SCHEMA) await run(db, sql);
    },
    // Sessions and purchases are user data: rolling back leaves them in place.
    down: async () => undefined,
  },
];
