import type { Migration } from '../migrationTypes';

/**
 * Share tokens, sessions and audit records.
 * Reserved migration ids: 460–479. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const securityMigrations: Migration[] = [];
