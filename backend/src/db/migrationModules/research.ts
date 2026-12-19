import type { Migration } from '../migrationTypes';
import { labelMigrations } from '../../research/labels/migrations';

/**
 * Forecast labels, calibration artifacts and scorecards.
 * Reserved migration ids: 160–179. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const researchMigrations: Migration[] = [
  // 160–169: label provenance and calibration artifacts (research/labels/migrations.ts).
  ...labelMigrations,
];
