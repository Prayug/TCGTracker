import type { Migration } from '../migrationTypes';

/**
 * Market replay snapshots, decision journal and tracked calls.
 * Reserved migration ids: 220–239. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const journalMigrations: Migration[] = [];
