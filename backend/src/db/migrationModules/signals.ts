import type { Migration } from '../migrationTypes';

/**
 * Derived collector signals from existing data.
 * Reserved migration ids: 500–519. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const signalsMigrations: Migration[] = [];
