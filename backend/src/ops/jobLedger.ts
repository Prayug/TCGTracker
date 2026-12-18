/**
 * The job ledger: what ran, when, why, and what it did to the data.
 *
 * Every function takes the database handle explicitly so the ledger works the
 * same from the API process, a separate worker and an in-memory test.
 */
import type { Database } from 'sqlite3';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';

export type JobTrigger = 'schedule' | 'catch_up' | 'resume' | 'manual';

export type JobStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  /** Did not run: another worker held the lease, or the job had nothing to do. */
  | 'skipped'
  /** A scheduled occurrence passed while no worker was up and was not caught up. */
  | 'missed'
  /** Was running when its worker stopped. */
  | 'abandoned';

/** Row counts a job reports. Null means the job did not say, never zero. */
export interface JobCounters {
  seen: number | null;
  changed: number | null;
  rejected: number | null;
  skipped: number | null;
}

export const emptyCounters = (): JobCounters => ({
  seen: null,
  changed: null,
  rejected: null,
  skipped: null,
});

/** Progress a run can resume from: the steps already finished, plus job data. */
export interface JobCheckpoint {
  completedSteps: string[];
  data?: unknown;
}

export interface JobRunRecord {
  id: number;
  jobName: string;
  occurrenceKey: string | null;
  trigger: JobTrigger;
  status: JobStatus;
  attempt: number;
  workerId: string | null;
  startedAt: string;
  endedAt: string | null;
  counters: JobCounters;
  checkpoint: JobCheckpoint | null;
  result: unknown;
  error: string | null;
  note: string | null;
  cancelRequested: boolean;
  notificationsSuppressed: boolean;
  resumesRunId: number | null;
  resumedByRunId: number | null;
}

interface JobRunRow {
  id: number;
  job_name: string;
  occurrence_key: string | null;
  trigger_kind: JobTrigger;
  status: JobStatus;
  attempt: number;
  worker_id: string | null;
  started_at: string;
  ended_at: string | null;
  rows_seen: number | null;
  rows_changed: number | null;
  rows_rejected: number | null;
  rows_skipped: number | null;
  checkpoint_json: string | null;
  result_json: string | null;
  error: string | null;
  note: string | null;
  cancel_requested: number;
  notifications_suppressed: number;
  resumes_run_id: number | null;
  resumed_by_run_id: number | null;
}

const MAX_TEXT = 2000;
const MAX_JSON = 8000;

const clip = (value: string, max = MAX_TEXT): string =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const parseJson = <T>(text: string | null): T | null => {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

/** A result summary small enough to keep; oversized results are replaced, not truncated mid-JSON. */
const encodeResult = (result: unknown): string | null => {
  if (result === undefined) return null;
  try {
    const text = JSON.stringify(result);
    if (text === undefined) return null;
    return text.length <= MAX_JSON ? text : JSON.stringify({ omitted: 'result too large' });
  } catch {
    return null;
  }
};

const toRecord = (row: JobRunRow): JobRunRecord => ({
  id: row.id,
  jobName: row.job_name,
  occurrenceKey: row.occurrence_key,
  trigger: row.trigger_kind,
  status: row.status,
  attempt: row.attempt,
  workerId: row.worker_id,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  counters: {
    seen: row.rows_seen,
    changed: row.rows_changed,
    rejected: row.rows_rejected,
    skipped: row.rows_skipped,
  },
  checkpoint: parseJson<JobCheckpoint>(row.checkpoint_json),
  result: parseJson<unknown>(row.result_json),
  error: row.error,
  note: row.note,
  cancelRequested: row.cancel_requested === 1,
  notificationsSuppressed: row.notifications_suppressed === 1,
  resumesRunId: row.resumes_run_id,
  resumedByRunId: row.resumed_by_run_id,
});

const iso = (ms: number): string => new Date(ms).toISOString();

export interface NewRun {
  jobName: string;
  occurrenceKey?: string | null;
  trigger: JobTrigger;
  attempt?: number;
  workerId?: string | null;
  checkpoint?: JobCheckpoint | null;
  resumesRunId?: number | null;
  now: number;
}

export async function beginRun(db: Database, run: NewRun): Promise<number> {
  const { lastID } = await runDb(
    db,
    `INSERT INTO job_runs
       (job_name, occurrence_key, trigger_kind, status, attempt, worker_id, started_at,
        checkpoint_json, resumes_run_id)
     VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?)`,
    [
      run.jobName,
      run.occurrenceKey ?? null,
      run.trigger,
      run.attempt ?? 1,
      run.workerId ?? null,
      iso(run.now),
      run.checkpoint ? JSON.stringify(run.checkpoint) : null,
      run.resumesRunId ?? null,
    ]
  );
  if (run.resumesRunId != null) {
    await runDb(db, `UPDATE job_runs SET resumed_by_run_id = ? WHERE id = ?`, [
      lastID,
      run.resumesRunId,
    ]);
  }
  return lastID;
}

/** Record an occurrence that did not run, so the gap is visible in the ledger. */
export async function recordNonRun(
  db: Database,
  entry: {
    jobName: string;
    occurrenceKey?: string | null;
    trigger: JobTrigger;
    status: 'skipped' | 'missed';
    note: string;
    workerId?: string | null;
    now: number;
  }
): Promise<number> {
  const at = iso(entry.now);
  const { lastID } = await runDb(
    db,
    `INSERT INTO job_runs
       (job_name, occurrence_key, trigger_kind, status, worker_id, started_at, ended_at, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.jobName,
      entry.occurrenceKey ?? null,
      entry.trigger,
      entry.status,
      entry.workerId ?? null,
      at,
      at,
      clip(entry.note),
    ]
  );
  return lastID;
}

export interface RunProgress {
  counters: JobCounters;
  checkpoint: JobCheckpoint | null;
}

/** Persist progress mid-run so an interrupted run shows how far it got. */
export async function saveProgress(
  db: Database,
  runId: number,
  progress: RunProgress
): Promise<void> {
  await runDb(
    db,
    `UPDATE job_runs
        SET rows_seen = ?, rows_changed = ?, rows_rejected = ?, rows_skipped = ?,
            checkpoint_json = ?
      WHERE id = ?`,
    [
      progress.counters.seen,
      progress.counters.changed,
      progress.counters.rejected,
      progress.counters.skipped,
      progress.checkpoint ? JSON.stringify(progress.checkpoint) : null,
      runId,
    ]
  );
}

export async function finishRun(
  db: Database,
  runId: number,
  outcome: {
    status: Exclude<JobStatus, 'running'>;
    now: number;
    counters: JobCounters;
    checkpoint: JobCheckpoint | null;
    result?: unknown;
    error?: string | null;
    note?: string | null;
    notificationsSuppressed?: boolean;
  }
): Promise<void> {
  await runDb(
    db,
    `UPDATE job_runs
        SET status = ?, ended_at = ?,
            rows_seen = ?, rows_changed = ?, rows_rejected = ?, rows_skipped = ?,
            checkpoint_json = ?, result_json = ?, error = ?, note = ?,
            notifications_suppressed = ?
      WHERE id = ?`,
    [
      outcome.status,
      iso(outcome.now),
      outcome.counters.seen,
      outcome.counters.changed,
      outcome.counters.rejected,
      outcome.counters.skipped,
      outcome.checkpoint ? JSON.stringify(outcome.checkpoint) : null,
      encodeResult(outcome.result),
      outcome.error ? clip(outcome.error) : null,
      outcome.note ? clip(outcome.note) : null,
      outcome.notificationsSuppressed ? 1 : 0,
      runId,
    ]
  );
}

export async function getRun(db: Database, runId: number): Promise<JobRunRecord | null> {
  const row = await getDbRow<JobRunRow>(db, `SELECT * FROM job_runs WHERE id = ?`, [runId]);
  return row ? toRecord(row) : null;
}

export async function listRuns(
  db: Database,
  filter: { jobName?: string; status?: JobStatus; limit?: number } = {}
): Promise<JobRunRecord[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.jobName) {
    where.push('job_name = ?');
    params.push(filter.jobName);
  }
  if (filter.status) {
    where.push('status = ?');
    params.push(filter.status);
  }
  const limit = Math.min(Math.max(Math.trunc(filter.limit ?? 50), 1), 500);
  const rows = await allDbRows<JobRunRow>(
    db,
    `SELECT * FROM job_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY id DESC LIMIT ?`,
    [...params, limit]
  );
  return rows.map(toRecord);
}

/**
 * Ask a job to stop. Applies to a running attempt (the worker that owns it
 * sees the flag at its next heartbeat and stops at the next step boundary) and
 * to a failed attempt that is waiting to retry (the retry does not start).
 * Returns false when there is nothing to cancel.
 */
export async function requestCancel(db: Database, runId: number): Promise<boolean> {
  const { changes } = await runDb(
    db,
    `UPDATE job_runs SET cancel_requested = 1
      WHERE id = ?
        AND (status = 'running'
             OR (status = 'failed' AND resumed_by_run_id IS NULL
                 AND EXISTS (SELECT 1 FROM job_leases l WHERE l.job_name = job_runs.job_name)))`,
    [runId]
  );
  return changes === 1;
}

/** Note on a finished row, used when a pending retry is cancelled. */
export async function annotateRun(db: Database, runId: number, note: string): Promise<void> {
  await runDb(db, `UPDATE job_runs SET note = ? WHERE id = ?`, [clip(note), runId]);
}

export async function isCancelRequested(db: Database, runId: number): Promise<boolean> {
  const row = await getDbRow<{ cancel_requested: number }>(
    db,
    `SELECT cancel_requested FROM job_runs WHERE id = ?`,
    [runId]
  );
  return row?.cancel_requested === 1;
}

/**
 * Mark runs whose worker is gone: still 'running' but the job's lease is
 * missing or expired. Their checkpoints are kept so a later run can resume.
 */
export async function reapAbandonedRuns(db: Database, now: number): Promise<JobRunRecord[]> {
  const rows = await allDbRows<JobRunRow>(
    db,
    `SELECT r.* FROM job_runs r
       LEFT JOIN job_leases l ON l.job_name = r.job_name
      WHERE r.status = 'running' AND (l.job_name IS NULL OR l.expires_at_ms <= ?)`,
    [now]
  );
  const reaped: JobRunRecord[] = [];
  for (const row of rows) {
    const { changes } = await runDb(
      db,
      `UPDATE job_runs
          SET status = 'abandoned', ended_at = ?,
              error = 'The worker stopped before this run finished.'
        WHERE id = ? AND status = 'running'`,
      [iso(now), row.id]
    );
    if (changes === 1) {
      reaped.push(toRecord({ ...row, status: 'abandoned', ended_at: iso(now) }));
    }
  }
  return reaped;
}

/** Abandoned runs nobody has resumed yet, oldest first. */
export async function listUnresumedAbandonedRuns(db: Database): Promise<JobRunRecord[]> {
  const rows = await allDbRows<JobRunRow>(
    db,
    `SELECT * FROM job_runs
      WHERE status = 'abandoned' AND resumed_by_run_id IS NULL
      ORDER BY id ASC`
  );
  return rows.map(toRecord);
}

/** Stop considering an abandoned run for resume (too old, or its job no longer resumes). */
export async function closeAbandonedRun(db: Database, runId: number, note: string): Promise<void> {
  await runDb(
    db,
    `UPDATE job_runs SET resumed_by_run_id = 0, note = ?
      WHERE id = ? AND status = 'abandoned' AND resumed_by_run_id IS NULL`,
    [clip(note), runId]
  );
}
