import type { Migration } from '../migrationTypes';

/**
 * Indexes and storage maintenance.
 * Reserved migration ids: 320–339. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const perfMigrations: Migration[] = [];
