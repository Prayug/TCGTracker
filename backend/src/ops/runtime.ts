/**
 * Process-level job settings: which role this process plays and, when it
 * schedules jobs, the scheduler it is running (so the ledger endpoint can
 * show what fires next).
 */
import type { JobScheduler } from './scheduler';

/**
 *   all    – this process serves requests and runs the scheduled jobs;
 *   serve  – this process serves requests only;
 *   worker – this process runs the scheduled jobs only.
 */
export type JobsRole = 'all' | 'serve' | 'worker';

export function readJobsRole(envVars: NodeJS.ProcessEnv = process.env): JobsRole {
  const value = (envVars.TCG_JOBS_ROLE || 'all').trim().toLowerCase();
  if (value === 'all' || value === 'serve' || value === 'worker') return value;
  throw new Error(`TCG_JOBS_ROLE must be all, serve or worker (got "${envVars.TCG_JOBS_ROLE}")`);
}

let activeScheduler: JobScheduler | null = null;

export function setActiveScheduler(scheduler: JobScheduler | null): void {
  activeScheduler = scheduler;
}

export function getActiveScheduler(): JobScheduler | null {
  return activeScheduler;
}
