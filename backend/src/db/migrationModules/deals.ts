import type { Migration } from '../migrationTypes';

/**
 * Deal crawl snapshots, review queue and match feedback.
 * Reserved migration ids: 260–279. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const dealsMigrations: Migration[] = [];
