import type { Migration } from '../migrationTypes';

/**
 * Movers, market summaries and public snapshots.
 * Reserved migration ids: 140–159. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const marketMigrations: Migration[] = [];
