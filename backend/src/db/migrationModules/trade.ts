import type { Migration } from '../migrationTypes';

/**
 * Trades, drafts and share tokens.
 * Reserved migration ids: 300–319. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const tradeMigrations: Migration[] = [];
