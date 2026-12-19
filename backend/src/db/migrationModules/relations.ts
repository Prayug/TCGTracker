import type { Migration } from '../migrationTypes';

/**
 * Print relationships, yearbook and trade match.
 * Reserved migration ids: 380–399. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const relationsMigrations: Migration[] = [];
