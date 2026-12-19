import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const columnsOf = (db: Database, table: string): Promise<string[]> =>
  new Promise((resolve, reject) => {
    db.all(`PRAGMA table_info(${table})`, (err, rows: Array<{ name: string }>) =>
      err ? reject(err) : resolve((rows ?? []).map((row) => row.name))
    );
  });

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Share tokens, sessions and audit records.
 * Reserved migration ids: 460–479. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const securityMigrations: Migration[] = [
  {
    id: 460,
    name: 'users_sessions_valid_after',
    up: async (db) => {
      // Sign-ins issued before this instant (a password change) stop working.
      // NULL means every unexpired session is still good, as before.
      const columns = await columnsOf(db, 'users');
      if (columns.length > 0 && !columns.includes('sessions_valid_after')) {
        await run(db, 'ALTER TABLE users ADD COLUMN sessions_valid_after TEXT');
      }
    },
    // The column holds no user data of its own; leaving it in place is safe.
    down: async () => undefined,
  },
];
