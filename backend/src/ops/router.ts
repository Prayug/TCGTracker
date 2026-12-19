/**
 * /api/ops: probes, the job ledger and the last-known-good snapshot files.
 *
 * Every GET here is a read. None of them starts a job, a recovery or a sync:
 * work only starts from the scheduler's own timer (see scheduler.ts).
 */
import { Router } from 'express';
import type { Database } from 'sqlite3';
import { authenticate } from '../middleware/auth';
import { requireAdmin } from '../middleware/admin';
import { createPublicSnapshotRouter } from '../routes/publicSnapshot';
import { systemClock, type Clock } from './clock';
import { listLeases } from './jobLease';
import { getRun, listRuns, requestCancel, type JobStatus } from './jobLedger';
import { checkReadiness } from './readiness';

export interface OpsRouterOptions {
  getDb: () => Database;
  expectedMigrationIds: () => number[];
  /** Directory of generated snapshot files; unset means none are served. */
  snapshotDir?: string;
  /** What the scheduler in this process would run next, when it has one. */
  describeJobs?: () => unknown;
  jobsRole?: string;
  clock?: Clock;
}

const JOB_STATUSES: JobStatus[] = [
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'skipped',
  'missed',
  'abandoned',
];

export function createOpsRouter(options: OpsRouterOptions): Router {
  const router = Router();
  const clock = options.clock ?? systemClock;
  const startedAt = clock.now();

  router.get('/livez', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'alive',
      uptimeSeconds: Math.round((clock.now() - startedAt) / 1000),
    });
  });

  router.get('/readyz', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const report = await checkReadiness({
        db: options.getDb(),
        clock,
        expectedMigrationIds: options.expectedMigrationIds(),
      });
      res.status(report.ready ? 200 : 503).json({
        status: report.ready ? 'ready' : 'not_ready',
        jobsRole: options.jobsRole ?? null,
        ...report,
      });
    } catch {
      res.status(503).json({ status: 'not_ready', checks: [] });
    }
  });

  router.get('/jobs', authenticate, requireAdmin, async (req, res) => {
    try {
      const db = options.getDb();
      const status = JOB_STATUSES.find((s) => s === req.query.status);
      const runs = await listRuns(db, {
        jobName: typeof req.query.job === 'string' ? req.query.job : undefined,
        status,
        limit: Number(req.query.limit) || 50,
      });
      res.json({
        jobsRole: options.jobsRole ?? null,
        schedule: options.describeJobs ? options.describeJobs() : null,
        leases: await listLeases(db),
        runs,
      });
    } catch {
      res.status(500).json({ error: 'Could not read the job ledger' });
    }
  });

  router.post('/jobs/runs/:id/cancel', authenticate, requireAdmin, async (req, res) => {
    const runId = Number(req.params.id);
    if (!Number.isInteger(runId) || runId <= 0) {
      res.status(400).json({ error: 'Invalid run id' });
      return;
    }
    try {
      const db = options.getDb();
      if (!(await getRun(db, runId))) {
        res.status(404).json({ error: 'No such run' });
        return;
      }
      const requested = await requestCancel(db, runId);
      res
        .status(requested ? 202 : 409)
        .json(
          requested
            ? { cancelRequested: true, note: 'The job stops at its next step boundary.' }
            : { cancelRequested: false, error: 'That run is not running or waiting to retry.' }
        );
    } catch {
      res.status(500).json({ error: 'Could not request cancel' });
    }
  });

  router.use('/snapshot', createPublicSnapshotRouter(options.snapshotDir));

  return router;
}
