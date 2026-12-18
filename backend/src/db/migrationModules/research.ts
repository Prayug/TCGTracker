import type { Migration } from '../migrationTypes';

/**
 * Forecast labels, calibration artifacts and scorecards.
 * Reserved migration ids: 160–179. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const researchMigrations: Migration[] = [];
