/**
 * Runs one job under a lease and writes what happened to the ledger.
 *
 * The runner adds the operational behaviour (lease, heartbeat, retry with
 * backoff, cancel, checkpointed steps, notification guard). What a job
 * computes stays in the job's own `run` function.
 */
import crypto from 'crypto';
import type { Database } from 'sqlite3';
import type { Clock } from './clock';
import { acquireLease, getLease, releaseLease, renewLease } from './jobLease';
import {
  annotateRun,
  beginRun,
  emptyCounters,
  finishRun,
  getRun,
  isCancelRequested,
  recordNonRun,
  saveProgress,
  type JobCheckpoint,
  type JobCounters,
  type JobStatus,
  type JobTrigger,
} from './jobLedger';
import { realNotificationsAllowed } from './notificationGuard';
import { backoffDelayMs, type Schedule } from './schedule';

export type JobKind = 'ingestion' | 'scoring' | 'report' | 'maintenance';

export type CatchUpPolicy =
  /** A missed occurrence is recorded as missed and not run late. */
  | { policy: 'skip' }
  /** Run once, late, if the newest missed occurrence is younger than this. */
  | { policy: 'once'; maxLatenessMs: number };

export interface RetryPolicy {
  /** Total attempts including the first. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface JobContext {
  readonly runId: number;
  readonly attempt: number;
  readonly clock: Clock;
  /** Aborted when the run is cancelled or its lease is lost. */
  readonly signal: AbortSignal;
  /** Add to the row counters. A counter stays unknown until something is added to it. */
  count(delta: Partial<Record<keyof JobCounters, number>>): void;
  /**
   * Run a named step once. On a retry or a resumed run, steps that already
   * finished are not run again. Returns whether the step ran this time.
   */
  step(name: string, fn: () => Promise<void>): Promise<boolean>;
  /** Job-defined resume data kept alongside the finished steps. */
  getCheckpointData<T>(): T | undefined;
  saveCheckpointData(data: unknown): Promise<void>;
  /**
   * Run something that tells a person (email, alert delivery). Not run at all
   * on a simulated clock, with a test seed or in the test environment.
   */
  notify(what: string, fn: () => Promise<void>): Promise<boolean>;
  /** A small summary shown in the ledger. */
  setResult(summary: unknown): void;
  throwIfCancelled(): void;
}

export interface JobDefinition {
  name: string;
  kind: JobKind;
  description: string;
  schedules: Schedule[];
  catchUp: CatchUpPolicy;
  retry?: RetryPolicy;
  /** How long a lease lasts without a heartbeat. Default thirty minutes. */
  leaseTtlMs?: number;
  run: (ctx: JobContext) => Promise<void>;
}

/** Thrown by a job that found nothing to do (for example: today is already ingested). */
export class JobSkipped extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'JobSkipped';
  }
}

export class JobCancelled extends Error {
  constructor(reason = 'cancelled') {
    super(reason);
    this.name = 'JobCancelled';
  }
}

export interface RunnerDeps {
  db: Database;
  clock: Clock;
  workerId: string;
  env?: NodeJS.ProcessEnv;
  log?: (level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) => void;
}

export interface RunRequest {
  trigger: JobTrigger;
  occurrenceKey?: string | null;
  /** Continue from this earlier run's checkpoint. */
  resumesRunId?: number | null;
}

export interface RunOutcome {
  status: Exclude<JobStatus, 'running' | 'missed' | 'abandoned'>;
  /** Ledger row of the last attempt (or of the skipped entry). */
  runId: number;
  attempts: number;
}

// Long enough that a job busy on the CPU between awaits does not lose its
// lease; a crashed worker blocks its job for at most this long.
export const DEFAULT_LEASE_TTL_MS = 30 * 60 * 1000;
const MAX_HEARTBEAT_MS = 60 * 1000;

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function newWorkerId(): string {
  return `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
}

export async function runJob(
  deps: RunnerDeps,
  job: JobDefinition,
  request: RunRequest
): Promise<RunOutcome> {
  const { db, clock, workerId } = deps;
  const log = deps.log ?? (() => undefined);
  const ttlMs = job.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const holder = `${workerId}/${crypto.randomBytes(6).toString('hex')}`;

  if (!(await acquireLease(db, { jobName: job.name, holder, ttlMs, now: clock.now() }))) {
    const owner = await getLease(db, job.name);
    const runId = await recordNonRun(db, {
      jobName: job.name,
      occurrenceKey: request.occurrenceKey,
      trigger: request.trigger,
      status: 'skipped',
      note: `Another worker is running this job (lease held by ${owner?.holder ?? 'unknown'}).`,
      workerId,
      now: clock.now(),
    });
    log('warn', `Job ${job.name} skipped: lease is held`, { holder: owner?.holder });
    return { status: 'skipped', runId, attempts: 0 };
  }

  const maxAttempts = Math.max(1, job.retry?.maxAttempts ?? 1);
  let checkpoint: JobCheckpoint | null = null;
  let resumesRunId = request.resumesRunId ?? null;
  if (resumesRunId != null) {
    checkpoint = (await getRun(db, resumesRunId))?.checkpoint ?? null;
  }

  let leaseLost = false;
  let currentRunId: number | null = null;
  let abort = new AbortController();
  const stopHeartbeat = clock.every(
    Math.min(MAX_HEARTBEAT_MS, Math.max(1000, Math.floor(ttlMs / 3))),
    async () => {
      try {
        const kept = await renewLease(db, { jobName: job.name, holder, ttlMs, now: clock.now() });
        if (!kept) {
          leaseLost = true;
          abort.abort();
          return;
        }
        if (currentRunId != null && (await isCancelRequested(db, currentRunId))) abort.abort();
      } catch (error) {
        log('warn', `Job ${job.name} heartbeat failed`, { error: errorText(error) });
      }
    }
  );

  try {
    for (let attempt = 1; ; attempt += 1) {
      abort = new AbortController();
      const counters = emptyCounters();
      const state: JobCheckpoint = {
        completedSteps: [...(checkpoint?.completedSteps ?? [])],
        data: checkpoint?.data,
      };
      let result: unknown;
      let suppressed = false;
      const runId = await beginRun(db, {
        jobName: job.name,
        occurrenceKey: request.occurrenceKey,
        trigger: request.trigger,
        attempt,
        workerId,
        checkpoint: state.completedSteps.length || state.data !== undefined ? state : null,
        resumesRunId,
        now: clock.now(),
      });
      currentRunId = runId;
      const signal = abort.signal;
      const hasProgress = () => state.completedSteps.length > 0 || state.data !== undefined;
      const persist = () =>
        saveProgress(db, runId, { counters, checkpoint: hasProgress() ? state : null });
      const throwIfCancelled = () => {
        if (signal.aborted) {
          throw new JobCancelled(leaseLost ? 'lease lost to another worker' : 'cancel requested');
        }
      };

      const ctx: JobContext = {
        runId,
        attempt,
        clock,
        signal,
        count(delta) {
          for (const key of Object.keys(delta) as Array<keyof JobCounters>) {
            const add = delta[key];
            if (add == null || !Number.isFinite(add)) continue;
            counters[key] = (counters[key] ?? 0) + add;
          }
        },
        async step(name, fn) {
          throwIfCancelled();
          if (state.completedSteps.includes(name)) return false;
          await fn();
          state.completedSteps.push(name);
          await persist();
          return true;
        },
        getCheckpointData<T>() {
          return state.data as T | undefined;
        },
        async saveCheckpointData(data) {
          state.data = data;
          await persist();
        },
        async notify(what, fn) {
          const decision = realNotificationsAllowed(clock, deps.env);
          if (!decision.allowed) {
            suppressed = true;
            log('info', `Job ${job.name}: "${what}" not sent (${decision.reason})`);
            return false;
          }
          await fn();
          return true;
        },
        setResult(summary) {
          result = summary;
        },
        throwIfCancelled,
      };

      let status: Exclude<JobStatus, 'running' | 'missed' | 'abandoned'> = 'succeeded';
      let error: string | null = null;
      let note: string | null = null;
      try {
        await job.run(ctx);
        // A cancel that arrived during the last step still counts.
        if (signal.aborted) {
          status = 'cancelled';
          note = leaseLost ? 'lease lost to another worker' : 'cancel requested';
        }
      } catch (caught) {
        if (caught instanceof JobSkipped) {
          status = 'skipped';
          note = caught.message;
        } else if (caught instanceof JobCancelled || signal.aborted) {
          status = 'cancelled';
          note = caught instanceof JobCancelled ? caught.message : 'cancel requested';
        } else {
          status = 'failed';
          error = errorText(caught);
        }
      }

      const willRetry = status === 'failed' && attempt < maxAttempts;
      const delayMs = willRetry
        ? backoffDelayMs(attempt, job.retry!.baseDelayMs, job.retry!.maxDelayMs)
        : 0;
      if (willRetry) note = `Retrying in ${Math.round(delayMs / 1000)}s.`;
      await finishRun(db, runId, {
        status,
        now: clock.now(),
        counters,
        checkpoint: hasProgress() ? state : null,
        result,
        error,
        note,
        notificationsSuppressed: suppressed,
      });
      currentRunId = null;
      log(status === 'failed' ? 'error' : 'info', `Job ${job.name} ${status}`, {
        runId,
        attempt,
        error,
        note,
      });

      if (!willRetry) return { status, runId, attempts: attempt };

      await clock.sleep(delayMs);
      if (leaseLost) return { status, runId, attempts: attempt };
      if (await isCancelRequested(db, runId)) {
        await annotateRun(db, runId, 'Retry cancelled.');
        return { status: 'cancelled', runId, attempts: attempt };
      }
      // The next attempt continues from the steps this one finished.
      checkpoint = hasProgress() ? state : null;
      resumesRunId = runId;
    }
  } finally {
    stopHeartbeat();
    await releaseLease(db, job.name, holder).catch(() => undefined);
  }
}
