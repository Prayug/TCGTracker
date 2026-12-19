import type { Migration } from '../migrationTypes';

/**
 * Catalog search indexes.
 * Reserved migration ids: 420–439. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const searchMigrations: Migration[] = [];
