/**
 * Cross-process job leases.
 *
 * `withDbJobLock` only serialises work inside one Node process. A lease is a
 * row in the database, so an API process and a separate worker (or two
 * workers started by mistake) agree on who runs a job. A lease that is not
 * renewed expires, so a crashed worker cannot hold a job forever.
 */
import type { Database } from 'sqlite3';
import { allDbRows, getDbRow, runDb } from '../utils/dbAsync';

export interface JobLease {
  jobName: string;
  holder: string;
  acquiredAtMs: number;
  heartbeatAtMs: number;
  expiresAtMs: number;
}

interface LeaseRow {
  job_name: string;
  holder: string;
  acquired_at_ms: number;
  heartbeat_at_ms: number;
  expires_at_ms: number;
}

const toLease = (row: LeaseRow): JobLease => ({
  jobName: row.job_name,
  holder: row.holder,
  acquiredAtMs: row.acquired_at_ms,
  heartbeatAtMs: row.heartbeat_at_ms,
  expiresAtMs: row.expires_at_ms,
});

/**
 * Take the lease if it is free or expired. One statement, so two workers
 * racing for the same job cannot both win.
 */
export async function acquireLease(
  db: Database,
  request: { jobName: string; holder: string; ttlMs: number; now: number }
): Promise<boolean> {
  const { jobName, holder, ttlMs, now } = request;
  await runDb(
    db,
    `INSERT INTO job_leases (job_name, holder, acquired_at_ms, heartbeat_at_ms, expires_at_ms)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(job_name) DO UPDATE SET
       holder = excluded.holder,
       acquired_at_ms = excluded.acquired_at_ms,
       heartbeat_at_ms = excluded.heartbeat_at_ms,
       expires_at_ms = excluded.expires_at_ms
     WHERE job_leases.expires_at_ms <= excluded.acquired_at_ms`,
    [jobName, holder, now, now, now + ttlMs]
  );
  // `changes` is not reliable for a no-op upsert across SQLite versions; read
  // back who owns the row.
  const current = await getLease(db, jobName);
  return current?.holder === holder;
}

/** Extend a lease this holder still owns. False means it was lost to another worker. */
export async function renewLease(
  db: Database,
  request: { jobName: string; holder: string; ttlMs: number; now: number }
): Promise<boolean> {
  const { changes } = await runDb(
    db,
    `UPDATE job_leases SET heartbeat_at_ms = ?, expires_at_ms = ?
      WHERE job_name = ? AND holder = ? AND expires_at_ms > ?`,
    [request.now, request.now + request.ttlMs, request.jobName, request.holder, request.now]
  );
  return changes === 1;
}

export async function releaseLease(db: Database, jobName: string, holder: string): Promise<void> {
  await runDb(db, `DELETE FROM job_leases WHERE job_name = ? AND holder = ?`, [jobName, holder]);
}

export async function getLease(db: Database, jobName: string): Promise<JobLease | null> {
  const row = await getDbRow<LeaseRow>(db, `SELECT * FROM job_leases WHERE job_name = ?`, [
    jobName,
  ]);
  return row ? toLease(row) : null;
}

export async function listLeases(db: Database): Promise<JobLease[]> {
  const rows = await allDbRows<LeaseRow>(db, `SELECT * FROM job_leases ORDER BY job_name`);
  return rows.map(toLease);
}
