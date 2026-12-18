import type { Migration } from '../migrationTypes';

/**
 * Binder layouts, pockets, planner and wishlist.
 * Reserved migration ids: 240–259. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const bindersMigrations: Migration[] = [];
