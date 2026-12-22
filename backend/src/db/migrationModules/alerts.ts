import type { Database } from 'sqlite3';
import { inferVaultGame } from '@tcgtracker/shared';
import type { Migration } from '../migrationTypes';

/**
 * Alert crossings, cooldowns and delivery ledger.
 * Reserved migration ids: 180–199. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, (err) => (err ? reject(err) : resolve())));

const columnNames = (db: Database, table: string): Promise<Set<string>> =>
  new Promise((resolve, reject) =>
    db.all(`PRAGMA table_info(${table})`, (err, rows: Array<{ name: string }>) =>
      err ? reject(err) : resolve(new Set((rows || []).map((row) => row.name)))
    )
  );

/**
 * The rule columns added to `price_alerts`. Amounts are integer cents and
 * rates are parts per million; the old REAL columns stay for old clients.
 */
const RULE_COLUMNS: Array<[string, string]> = [
  ['game', `TEXT NOT NULL DEFAULT 'pokemon'`],
  // Variant key of the exact print. NULL means the catalog's default finish.
  ['finish', 'TEXT'],
  ['threshold_cents', 'INTEGER'],
  ['threshold_ppm', 'INTEGER'],
  ['params_json', 'TEXT'],
  // Bumped by every threshold edit, so an event names the rule it fired under.
  ['rule_version', 'INTEGER NOT NULL DEFAULT 1'],
  ['cooldown_minutes', 'INTEGER NOT NULL DEFAULT 1440'],
  ['updated_at', 'TEXT'],
];

const ALERT_SCHEMA = [
  // Present on every real database since migration 2; created here only so a
  // fresh test database can run this module alone.
  `CREATE TABLE IF NOT EXISTS price_alerts (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     target_price REAL NOT NULL,
     condition TEXT CHECK(condition IN ('above', 'below')) NOT NULL,
     is_active BOOLEAN DEFAULT 1,
     created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
     triggered_at DATETIME,
     alert_type TEXT NOT NULL DEFAULT 'price_threshold',
     threshold_pct REAL,
     baseline_price REAL,
     metadata_json TEXT,
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
  // What the evaluator remembers between runs: one row per alert.
  `CREATE TABLE IF NOT EXISTS alert_state (
     alert_id INTEGER PRIMARY KEY,
     user_id INTEGER NOT NULL,
     state_json TEXT NOT NULL,
     last_checked_at TEXT,
     last_reason TEXT,
     updated_at TEXT NOT NULL
   )`,
  // One row per crossing. `dedupe_key` (alert, rule version, observation) is
  // what makes a replayed or concurrent evaluation unable to fire twice.
  `CREATE TABLE IF NOT EXISTS alert_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     alert_id INTEGER NOT NULL,
     rule_version INTEGER NOT NULL,
     dedupe_key TEXT NOT NULL UNIQUE,
     kind TEXT NOT NULL,
     game TEXT NOT NULL,
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     finish TEXT,
     fired_at TEXT NOT NULL,
     payload_json TEXT NOT NULL,
     read_at TEXT,
     created_at TEXT NOT NULL
   )`,
  'CREATE INDEX IF NOT EXISTS idx_alert_events_user ON alert_events(user_id, fired_at)',
  'CREATE INDEX IF NOT EXISTS idx_alert_events_alert ON alert_events(alert_id)',
  // The delivery ledger: one row per event and channel, with every attempt counted.
  `CREATE TABLE IF NOT EXISTS alert_deliveries (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     event_id INTEGER NOT NULL,
     user_id INTEGER NOT NULL,
     channel TEXT NOT NULL CHECK (channel IN ('in_app', 'email')),
     status TEXT NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
     attempts INTEGER NOT NULL DEFAULT 0,
     next_attempt_at TEXT,
     last_error TEXT,
     sent_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (event_id, channel)
   )`,
  'CREATE INDEX IF NOT EXISTS idx_alert_deliveries_due ON alert_deliveries(status, next_attempt_at)',
  'CREATE INDEX IF NOT EXISTS idx_alert_deliveries_user ON alert_deliveries(user_id, created_at)',
  // Email is opt-in: no row means in-app only.
  `CREATE TABLE IF NOT EXISTS alert_preferences (
     user_id INTEGER PRIMARY KEY,
     email_enabled INTEGER NOT NULL DEFAULT 0 CHECK (email_enabled IN (0, 1)),
     updated_at TEXT NOT NULL
   )`,
];

export const alertsMigrations: Migration[] = [
  {
    id: 180,
    name: 'alerts_crossing_engine',
    up: async (db) => {
      for (const sql of ALERT_SCHEMA) await run(db, sql);
      const existing = await columnNames(db, 'price_alerts');
      for (const [name, definition] of RULE_COLUMNS) {
        if (!existing.has(name)) {
          await run(db, `ALTER TABLE price_alerts ADD COLUMN ${name} ${definition}`);
        }
      }
      // Existing alerts keep their meaning: the dollar target and the percent
      // become the integer fields the evaluator reads. Rows are never removed.
      await run(
        db,
        `UPDATE price_alerts
            SET threshold_cents = CAST(ROUND(target_price * 100) AS INTEGER)
          WHERE threshold_cents IS NULL AND target_price IS NOT NULL AND target_price > 0`
      );
      await run(
        db,
        `UPDATE price_alerts
            SET threshold_ppm = CAST(ROUND(ABS(threshold_pct) * 10000) AS INTEGER)
          WHERE threshold_ppm IS NULL AND threshold_pct IS NOT NULL`
      );
    },
    // Dropping the ledger would lose delivery history; the added columns are harmless.
    down: async () => undefined,
  },
  {
    // Alerts stored before migration 180 had no game, so its default labelled
    // One Piece alerts as Pokémon and they looked for a price that never exists.
    // The card id says which game it is.
    id: 181,
    name: 'alerts_one_piece_game',
    up: async (db) => {
      const rows = await new Promise<Array<{ id: number; card_id: string }>>((resolve, reject) =>
        db.all(
          `SELECT id, card_id FROM price_alerts WHERE game = 'pokemon'`,
          (err, found: Array<{ id: number; card_id: string }>) =>
            err ? reject(err) : resolve(found || [])
        )
      );
      for (const row of rows) {
        if (inferVaultGame(String(row.card_id), null).game !== 'onepiece') continue;
        await run(
          db,
          `UPDATE price_alerts SET game = 'onepiece' WHERE id = ${Number(row.id)} AND game = 'pokemon'`
        );
      }
    },
    down: async () => undefined,
  },
];
