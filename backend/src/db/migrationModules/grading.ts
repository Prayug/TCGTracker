import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';
import {
  CREATE_GRADING_REPORTS_SQL,
  CREATE_GRADING_REPORT_REVIEWS_SQL,
  GRADING_REPORTS_SUPPORT_SQL,
} from '../gradingSchema';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Grading results, capture, submissions and returned grades.
 * Reserved migration ids: 280–299. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const gradingMigrations: Migration[] = [
  {
    // grading_results (migration 19) declares its score columns NOT NULL, so an
    // axis the model withheld could only be stored as a number. New estimates go
    // to a table whose scores may be NULL, with the model output kept write-once
    // and the collector's own calls in a separate append-only table. The old
    // table and its rows are left exactly as they are and stay readable.
    id: 280,
    name: 'create_grading_reports_with_nullable_scores_and_reviews',
    up: async (db) => {
      await run(db, CREATE_GRADING_REPORTS_SQL);
      await run(db, CREATE_GRADING_REPORT_REVIEWS_SQL);
      for (const sql of GRADING_REPORTS_SUPPORT_SQL) await run(db, sql);
    },
    down: async (db) => {
      // Removes only the guards and indexes. The tables hold collectors' data
      // and are never dropped by a migration.
      await run(db, 'DROP TRIGGER IF EXISTS grading_reports_model_output_is_write_once');
      await run(db, 'DROP TRIGGER IF EXISTS grading_report_reviews_are_append_only');
      await run(db, 'DROP INDEX IF EXISTS idx_grading_reports_operation');
      await run(db, 'DROP INDEX IF EXISTS idx_grading_reports_user');
      await run(db, 'DROP INDEX IF EXISTS idx_grading_reports_card');
      await run(db, 'DROP INDEX IF EXISTS idx_grading_report_reviews_report');
    },
  },
];
