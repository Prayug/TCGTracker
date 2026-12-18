import type { Migration } from '../migrationTypes';

/**
 * Card Show Mode sessions, stacks, offers and transactions.
 * Reserved migration ids: 200–219. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const showModeMigrations: Migration[] = [];
