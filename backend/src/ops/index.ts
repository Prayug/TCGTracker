/**
 * The ops router as the API mounts it: probes, job ledger, snapshot files.
 *
 *   TCG_PUBLIC_SNAPSHOT_DIR  directory of generated last-known-good files to
 *                            serve under /api/ops/snapshot (optional).
 */
import { getDb } from '../db/database';
import { migrations } from '../db/migrations';
import { createOpsRouter } from './router';
import { getActiveScheduler, readJobsRole } from './runtime';

export { createDeviceHistoryLimiter } from './computeLimiter';

const jobsRole = (): string => {
  try {
    return readJobsRole();
  } catch {
    return 'invalid';
  }
};

export const opsRouter = createOpsRouter({
  getDb,
  expectedMigrationIds: () => migrations.map((migration) => migration.id),
  snapshotDir: process.env.TCG_PUBLIC_SNAPSHOT_DIR || undefined,
  describeJobs: () => getActiveScheduler()?.describe() ?? null,
  jobsRole: jobsRole(),
});
