import type { Migration } from '../migrationTypes';

/**
 * Price observations, quote traces and mapping quarantine.
 * Reserved migration ids: 120–139. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const pricingMigrations: Migration[] = [];
