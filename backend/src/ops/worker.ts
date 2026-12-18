/**
 * The job worker: scheduled ingestion, scoring and reports in their own
 * process, so a long ingest never competes with a request for the event loop.
 *
 *   node dist/ops/worker.js              run the scheduler until stopped
 *   node dist/ops/worker.js ledger [N]   print the last N ledger rows
 *   node dist/ops/worker.js cancel <id>  ask a running job to stop
 *
 * Start the API with TCG_JOBS_ROLE=serve when a worker is running. If both
 * are left to schedule by mistake, the leases still let only one of them run
 * each job.
 */
// Keep this first: it validates and scrubs the environment for isolated mode.
import '../isolated/preflight';
import { initializeDatabase, getDb } from '../db/database';
import { runMigrations } from '../db/migrations';
import { readIsolation } from '../isolated/isolation';
import { AlertService } from '../services/alertService';
import { logger } from '../utils/logger';
import { listRuns, requestCancel } from './jobLedger';

async function openDatabase(): Promise<void> {
  await initializeDatabase();
  await runMigrations(getDb());
}

async function printLedger(limit: number): Promise<void> {
  const runs = await listRuns(getDb(), { limit });
  for (const run of runs) {
    const c = run.counters;
    const show = (n: number | null) => (n == null ? '-' : String(n));
    process.stdout.write(
      `${String(run.id).padStart(6)}  ${run.startedAt}  ${run.jobName.padEnd(24)} ${run.status.padEnd(10)} ` +
        `${run.trigger.padEnd(8)} seen=${show(c.seen)} changed=${show(c.changed)} ` +
        `rejected=${show(c.rejected)} skipped=${show(c.skipped)}` +
        `${run.error ? `  error: ${run.error}` : ''}${run.note ? `  (${run.note})` : ''}\n`
    );
  }
  if (runs.length === 0) process.stdout.write('The ledger is empty.\n');
}

async function runWorker(): Promise<void> {
  const isolation = readIsolation();
  if (!isolation.jobsEnabled) {
    logger.info('Scheduled jobs are off (isolated mode); the worker has nothing to do');
    return;
  }
  const alertService = new AlertService(getDb());
  await alertService.init();
  const { startJobs } = await import('../jobs');
  const running = startJobs(alertService);
  logger.info('Job worker started');

  const stop = (signal: string) => {
    logger.info(`${signal} received — job worker stopping`);
    running.stop();
    // Jobs in flight are left to their leases: they expire, the runs are
    // recorded as abandoned, and resumable ones continue at the next start.
    process.exit(0);
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

async function main(): Promise<void> {
  const [command, argument] = process.argv.slice(2);
  // Reading the ledger or flagging a cancel never migrates the database.
  if (command === 'ledger') {
    await printLedger(Number(argument) || 30);
    process.exit(0);
  }
  if (command === 'cancel') {
    const requested = await requestCancel(getDb(), Number(argument));
    process.stdout.write(
      requested ? 'Cancel requested.\n' : 'That run is not running or waiting to retry.\n'
    );
    process.exit(requested ? 0 : 1);
  }
  if (command && command !== 'run') {
    process.stderr.write('usage: worker.js [ledger [N] | cancel <run id>]\n');
    process.exit(2);
  }
  await openDatabase();
  await runWorker();
}

main().catch((error) => {
  logger.error('Job worker failed to start', { error: (error as Error).message });
  process.exit(1);
});
