import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Market replay snapshots, decision journal and tracked calls.
 * Reserved migration ids: 220–239. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const journalMigrations: Migration[] = [
  {
    id: 220,
    name: 'replay_frozen_records',
    up: async (db) => {
      // What the app said about one print at one moment, stored as the exact
      // bytes that were hashed. The table holds no account, cost or collection
      // data, so it never has to be edited when an account is removed; the
      // personal side lives in journal_entries. Append-only: the triggers
      // below refuse every UPDATE and DELETE, whatever code issues it.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS replay_frozen_records (
           id TEXT PRIMARY KEY,
           created_at TEXT NOT NULL,
           source TEXT NOT NULL,
           game TEXT NOT NULL,
           card_id TEXT NOT NULL,
           finish TEXT,
           as_of_day TEXT NOT NULL,
           schema_version TEXT NOT NULL,
           payload TEXT NOT NULL,
           payload_sha256 TEXT NOT NULL
         )`
      );
      await run(
        db,
        `CREATE INDEX IF NOT EXISTS idx_replay_frozen_print
           ON replay_frozen_records(game, card_id, as_of_day)`
      );
      // INSERT OR REPLACE removes the old row without firing a delete trigger,
      // so a second insert under an existing id is skipped before it starts.
      await run(
        db,
        `CREATE TRIGGER IF NOT EXISTS replay_frozen_records_no_replace
           BEFORE INSERT ON replay_frozen_records
           WHEN EXISTS (SELECT 1 FROM replay_frozen_records WHERE id = NEW.id)
         BEGIN
           SELECT RAISE(IGNORE);
         END`
      );
      await run(
        db,
        `CREATE TRIGGER IF NOT EXISTS replay_frozen_records_no_update
           BEFORE UPDATE ON replay_frozen_records
         BEGIN
           SELECT RAISE(ABORT, 'replay_frozen_records is append-only');
         END`
      );
      await run(
        db,
        `CREATE TRIGGER IF NOT EXISTS replay_frozen_records_no_delete
           BEFORE DELETE ON replay_frozen_records
         BEGIN
           SELECT RAISE(ABORT, 'replay_frozen_records is append-only');
         END`
      );
    },
    down: async () => {
      // Frozen records are kept; down migrations never drop tables here.
    },
  },
  {
    id: 221,
    name: 'journal_entries',
    up: async (db) => {
      // One personal decision, owned by one account, pointing at the frozen
      // record of what the app said. Money is integer cents; NULL is unknown.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS journal_entries (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           user_id INTEGER NOT NULL,
           created_at TEXT NOT NULL,
           action TEXT NOT NULL
             CHECK (action IN ('bought', 'passed', 'graded', 'traded', 'watched')),
           game TEXT NOT NULL,
           card_id TEXT NOT NULL,
           finish TEXT,
           reason TEXT NOT NULL,
           target_cents INTEGER,
           paid_cents INTEGER,
           horizon_days INTEGER NOT NULL,
           frozen_record_id TEXT NOT NULL,
           decided_on TEXT NOT NULL
         )`
      );
      await run(
        db,
        `CREATE INDEX IF NOT EXISTS idx_journal_entries_user
           ON journal_entries(user_id, created_at)`
      );
    },
    down: async () => {
      // Journal entries are user data; down migrations never drop them.
    },
  },
];
