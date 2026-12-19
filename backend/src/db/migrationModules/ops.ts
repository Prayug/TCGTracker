import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, (err) => (err ? reject(err) : resolve())));

/**
 * The job ledger. Additive only: no existing table is read or changed.
 *
 * `job_runs` is the visible history (one row per attempt, plus rows for
 * occurrences that were skipped or missed so a gap is never silent). Row
 * counters are NULL until a job reports them: unknown is not zero.
 * `job_leases` is the cross-process lock: one row per job, owned until it
 * expires. `job_schedule_state` remembers the last occurrence each schedule
 * served, which is what makes catch-up after a restart possible.
 */
const OPS_JOB_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS job_runs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     job_name TEXT NOT NULL,
     occurrence_key TEXT,
     trigger_kind TEXT NOT NULL
       CHECK (trigger_kind IN ('schedule', 'catch_up', 'resume', 'manual')),
     status TEXT NOT NULL
       CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled', 'skipped', 'missed', 'abandoned')),
     attempt INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
     worker_id TEXT,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     rows_seen INTEGER,
     rows_changed INTEGER,
     rows_rejected INTEGER,
     rows_skipped INTEGER,
     checkpoint_json TEXT,
     result_json TEXT,
     error TEXT,
     note TEXT,
     cancel_requested INTEGER NOT NULL DEFAULT 0,
     notifications_suppressed INTEGER NOT NULL DEFAULT 0,
     resumes_run_id INTEGER,
     resumed_by_run_id INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS idx_job_runs_job_started ON job_runs(job_name, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_job_runs_status ON job_runs(status)`,
  `CREATE TABLE IF NOT EXISTS job_leases (
     job_name TEXT PRIMARY KEY,
     holder TEXT NOT NULL,
     acquired_at_ms INTEGER NOT NULL,
     heartbeat_at_ms INTEGER NOT NULL,
     expires_at_ms INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS job_schedule_state (
     schedule_key TEXT PRIMARY KEY,
     last_occurrence_key TEXT,
     last_fired_at_ms INTEGER,
     updated_at TEXT NOT NULL
   )`,
];

/**
 * Job ledger, leases and public snapshot bookkeeping.
 * Reserved migration ids: 440–459. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const opsMigrations: Migration[] = [
  {
    id: 440,
    name: 'ops_job_ledger',
    up: async (db) => {
      for (const sql of OPS_JOB_SCHEMA) await run(db, sql);
    },
    // The ledger is operational history, not user data, but dropping it would
    // lose the record of what ran; rolling back leaves it in place.
    down: async () => undefined,
  },
];
