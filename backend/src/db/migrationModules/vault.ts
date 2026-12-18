import type { Migration } from '../migrationTypes';

/**
 * Vault lots, versioned mutations, tombstones and account sync.
 * Reserved migration ids: 100–119. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const vaultMigrations: Migration[] = [];
