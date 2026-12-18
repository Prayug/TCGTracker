import type { Migration } from '../migrationTypes';

/**
 * AI explanations, evidence and caches.
 * Reserved migration ids: 340–359. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const aiMigrations: Migration[] = [];
