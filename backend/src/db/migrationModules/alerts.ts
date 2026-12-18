import type { Migration } from '../migrationTypes';

/**
 * Alert crossings, cooldowns and delivery ledger.
 * Reserved migration ids: 180–199. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const alertsMigrations: Migration[] = [];
