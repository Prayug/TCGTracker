import type { Migration } from '../migrationTypes';

/**
 * Yearbook pages and trade-match piles.
 * Reserved migration ids: 480–499. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const yearbookMigrations: Migration[] = [];
