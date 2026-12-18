import type { Migration } from '../migrationTypes';

/**
 * Grading results, capture, submissions and returned grades.
 * Reserved migration ids: 280–299. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const gradingMigrations: Migration[] = [];
