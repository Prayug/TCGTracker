import type { Migration } from '../migrationTypes';

/**
 * Simulated packs and their separate collection.
 * Reserved migration ids: 360–379. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const packsMigrations: Migration[] = [];
