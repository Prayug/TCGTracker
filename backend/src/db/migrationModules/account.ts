import type { Migration } from '../migrationTypes';

/**
 * Accounts, sessions, settings and privacy.
 * Reserved migration ids: 400–419. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const accountMigrations: Migration[] = [];
