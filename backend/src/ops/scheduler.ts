/**
 * Decides when jobs are due and hands them to the runner.
 *
 * Nothing here is driven by a request: a job starts only from `tick()`, which
 * the owning process calls on a timer. Each schedule's last served occurrence
 * is stored in the database, so after a restart the scheduler can tell an
 * occurrence that was missed from one that already ran, and two processes
 * ticking at once cannot both claim the same occurrence.
 */
import type { Database } from 'sqlite3';
import { getDbRow, runDb } from '../utils/dbAsync';
import type { Clock } from './clock';
import {
  closeAbandonedRun,
  listUnresumedAbandonedRuns,
  reapAbandonedRuns,
  recordNonRun,
  type JobTrigger,
} from './jobLedger';
import { runJob, type JobDefinition, type RunOutcome, type RunnerDeps } from './jobRunner';
import {
  latestOccurrence,
  nextOccurrence,
  validateSchedule,
  type IntervalSchedule,
  type WallClockSchedule,
} from './schedule';

export interface SchedulerOptions extends RunnerDeps {
  jobs: JobDefinition[];
  /**
   * How late an occurrence may start and still count as on time. Later than
   * this it is a catch-up (or a miss, per the job's policy).
   */
  onTimeWindowMs?: number;
}

export const DEFAULT_ON_TIME_WINDOW_MS = 15 * 60 * 1000;

interface ScheduleStateRow {
  last_occurrence_key: string | null;
  last_fired_at_ms: number | null;
}

interface DueRun {
  job: JobDefinition;
  trigger: JobTrigger;
  occurrenceKey: string | null;
  /** When it was due; late runs are started in this order. */
  dueAt: number;
  resumesRunId?: number;
}

export interface JobScheduler {
  /** Look for due work once. Resolves when the decisions are recorded, not when jobs finish. */
  tick(): Promise<void>;
  /** Resolves when every job started so far has finished. */
  idle(): Promise<void>;
  /** When each schedule fires next, for display. */
  describe(): Array<{
    job: string;
    kind: string;
    description: string;
    catchUp: string;
    next: string | null;
  }>;
}

const iso = (ms: number): string => new Date(ms).toISOString();

export function createScheduler(options: SchedulerOptions): JobScheduler {
  const { db, clock, jobs } = options;
  const onTimeWindowMs = options.onTimeWindowMs ?? DEFAULT_ON_TIME_WINDOW_MS;
  const log = options.log ?? (() => undefined);
  const startedAt = clock.now();

  const names = new Set<string>();
  for (const job of jobs) {
    if (names.has(job.name)) throw new Error(`Duplicate job name ${job.name}`);
    names.add(job.name);
    job.schedules.forEach(validateSchedule);
  }

  // A wall-clock schedule cannot become due before its next occurrence, so it
  // is not looked at again (no time-zone arithmetic, no queries) until then.
  const quietUntil = new Map<string, number>();

  const inFlight = new Set<Promise<unknown>>();
  // Late work (catch-up and resumed runs) goes through one queue in due order,
  // so a restart replays the night in sequence instead of all at once.
  let lateQueue: Promise<unknown> = Promise.resolve();
  let ticking: Promise<void> | null = null;

  const track = (promise: Promise<unknown>): void => {
    inFlight.add(promise);
    void promise.finally(() => inFlight.delete(promise));
  };

  const start = (due: DueRun): Promise<RunOutcome | void> =>
    runJob(options, due.job, {
      trigger: due.trigger,
      occurrenceKey: due.occurrenceKey,
      resumesRunId: due.resumesRunId,
    }).catch((error) => {
      log('error', `Job ${due.job.name} could not be started`, {
        error: error instanceof Error ? error.message : String(error),
      });
    });

  const readState = (key: string) =>
    getDbRow<ScheduleStateRow>(
      db,
      `SELECT last_occurrence_key, last_fired_at_ms FROM job_schedule_state WHERE schedule_key = ?`,
      [key]
    );

  /** First sight of a schedule: remember where it stands without running anything. */
  const insertState = async (
    key: string,
    occurrenceKey: string | null,
    firedAt: number | null
  ): Promise<boolean> => {
    const { changes } = await runDb(
      db,
      `INSERT OR IGNORE INTO job_schedule_state
         (schedule_key, last_occurrence_key, last_fired_at_ms, updated_at)
       VALUES (?, ?, ?, ?)`,
      [key, occurrenceKey, firedAt, iso(clock.now())]
    );
    return changes === 1;
  };

  /** Claim an occurrence. Only one process gets `true` for a given key. */
  const claimOccurrence = async (key: string, occurrenceKey: string): Promise<boolean> => {
    const { changes } = await runDb(
      db,
      `UPDATE job_schedule_state
          SET last_occurrence_key = ?, last_fired_at_ms = ?, updated_at = ?
        WHERE schedule_key = ?
          AND (last_occurrence_key IS NULL OR last_occurrence_key < ?)`,
      [occurrenceKey, clock.now(), iso(clock.now()), key, occurrenceKey]
    );
    return changes === 1;
  };

  const claimInterval = async (key: string, everyMs: number): Promise<boolean> => {
    const now = clock.now();
    const { changes } = await runDb(
      db,
      `UPDATE job_schedule_state
          SET last_fired_at_ms = ?, updated_at = ?
        WHERE schedule_key = ?
          AND (last_fired_at_ms IS NULL OR last_fired_at_ms <= ?)`,
      [now, iso(now), key, now - everyMs]
    );
    return changes === 1;
  };

  const checkWallClock = async (
    job: JobDefinition,
    key: string,
    schedule: WallClockSchedule
  ): Promise<DueRun | null> => {
    const now = clock.now();
    if (now < (quietUntil.get(key) ?? 0)) return null;
    const occurrence = latestOccurrence(schedule, now);
    quietUntil.set(key, nextOccurrence(schedule, now)?.at ?? 0);
    if (!occurrence) return null;
    const lateness = now - occurrence.at;
    const state = await readState(key);

    if (!state) {
      // A schedule nobody has served yet has no history to catch up on. It
      // still fires if this very tick is its time.
      const onTime = lateness <= onTimeWindowMs;
      const inserted = await insertState(key, occurrence.key, onTime ? now : null);
      if (!inserted || !onTime) return null;
      return { job, trigger: 'schedule', occurrenceKey: occurrence.key, dueAt: occurrence.at };
    }
    if (state.last_occurrence_key != null && state.last_occurrence_key >= occurrence.key) {
      return null;
    }
    if (!(await claimOccurrence(key, occurrence.key))) return null;

    if (lateness <= onTimeWindowMs) {
      return { job, trigger: 'schedule', occurrenceKey: occurrence.key, dueAt: occurrence.at };
    }
    if (job.catchUp.policy === 'once' && lateness <= job.catchUp.maxLatenessMs) {
      return { job, trigger: 'catch_up', occurrenceKey: occurrence.key, dueAt: occurrence.at };
    }
    await recordNonRun(db, {
      jobName: job.name,
      occurrenceKey: occurrence.key,
      trigger: 'schedule',
      status: 'missed',
      note:
        job.catchUp.policy === 'skip'
          ? `No worker was running at ${iso(occurrence.at)}; this job is not run late.`
          : `No worker was running at ${iso(occurrence.at)} and the catch-up window had passed.`,
      workerId: options.workerId,
      now,
    });
    return null;
  };

  const checkInterval = async (
    job: JobDefinition,
    key: string,
    schedule: IntervalSchedule
  ): Promise<DueRun | null> => {
    const now = clock.now();
    if (now - startedAt < schedule.initialDelayMs) return null;
    if (!(await readState(key))) await insertState(key, null, null);
    if (!(await claimInterval(key, schedule.everyMs))) return null;
    return { job, trigger: 'schedule', occurrenceKey: null, dueAt: now };
  };

  /** Runs left half-done by a worker that stopped: continue them or close them. */
  const collectResumes = async (): Promise<DueRun[]> => {
    const now = clock.now();
    const reaped = await reapAbandonedRuns(db, now);
    for (const run of reaped) {
      log('warn', `Job ${run.jobName} run ${run.id} was abandoned by its worker`);
    }
    const resumes: DueRun[] = [];
    for (const run of await listUnresumedAbandonedRuns(db)) {
      const job = jobs.find((candidate) => candidate.name === run.jobName);
      const startedAtMs = Date.parse(run.startedAt);
      if (!job) continue; // Another worker's job; leave it for the process that owns it.
      if (job.catchUp.policy !== 'once') {
        await closeAbandonedRun(db, run.id, 'Not resumed: this job is not run late.');
      } else if (now - startedAtMs > job.catchUp.maxLatenessMs) {
        await closeAbandonedRun(db, run.id, 'Not resumed: too old to continue.');
      } else {
        // Marked as taken before it is queued so a second tick cannot queue it again.
        await closeAbandonedRun(db, run.id, 'Resume queued.');
        resumes.push({
          job,
          trigger: 'resume',
          occurrenceKey: run.occurrenceKey,
          dueAt: startedAtMs,
          resumesRunId: run.id,
        });
      }
    }
    return resumes;
  };

  const tickOnce = async (): Promise<void> => {
    const due: DueRun[] = await collectResumes();
    for (const job of jobs) {
      for (let index = 0; index < job.schedules.length; index += 1) {
        const schedule = job.schedules[index];
        const key = `${job.name}#${index}`;
        const found =
          schedule.kind === 'wallClock'
            ? await checkWallClock(job, key, schedule)
            : await checkInterval(job, key, schedule);
        if (found) due.push(found);
      }
    }

    for (const run of due.filter((d) => d.trigger === 'schedule')) track(start(run));

    const late = due.filter((d) => d.trigger !== 'schedule').sort((a, b) => a.dueAt - b.dueAt);
    for (const run of late) {
      lateQueue = lateQueue.then(() => start(run));
      track(lateQueue);
    }
  };

  return {
    tick() {
      // Ticks never overlap: a slow tick is simply the only one running.
      if (!ticking) {
        ticking = tickOnce().finally(() => {
          ticking = null;
        });
      }
      return ticking;
    },
    async idle() {
      if (ticking) await ticking;
      while (inFlight.size > 0) await Promise.all([...inFlight]);
    },
    describe() {
      const now = clock.now();
      return jobs.map((job) => {
        const upcoming = job.schedules
          .map((schedule) =>
            schedule.kind === 'wallClock'
              ? (nextOccurrence(schedule, now)?.at ?? null)
              : now + schedule.everyMs
          )
          .filter((at): at is number => at != null);
        return {
          job: job.name,
          kind: job.kind,
          description: job.description,
          catchUp:
            job.catchUp.policy === 'skip'
              ? 'not run late'
              : `run once if missed by up to ${Math.round(job.catchUp.maxLatenessMs / 3_600_000)}h`,
          next: upcoming.length ? iso(Math.min(...upcoming)) : null,
        };
      });
    },
  };
}
