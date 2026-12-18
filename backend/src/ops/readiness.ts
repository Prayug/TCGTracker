/**
 * Liveness and readiness. Both are reads: neither starts ingestion, recovery
 * or any other work, so an uptime monitor or a load balancer can call them as
 * often as it likes.
 *
 *   liveness  – the process is up and answering HTTP. No database access.
 *   readiness – the database answers promptly and the schema is current, so
 *               requests can be served. After a restart SQLite may spend a
 *               while replaying its write-ahead log; until the first query
 *               returns, the process is alive but not ready.
 */
import type { Database } from 'sqlite3';
import { allDbRows, getDbRow } from '../utils/dbAsync';
import type { Clock } from './clock';

export interface ReadinessCheck {
  name: 'database' | 'migrations';
  ok: boolean;
  detail: string;
  durationMs: number;
}

export interface ReadinessReport {
  ready: boolean;
  checkedAt: string;
  checks: ReadinessCheck[];
}

export interface ReadinessOptions {
  db: Database;
  clock: Clock;
  /** Migration ids the running code expects to be applied. */
  expectedMigrationIds: number[];
  /** How long the database may take to answer before it counts as not ready. */
  timeoutMs?: number;
}

export const DEFAULT_READINESS_TIMEOUT_MS = 2000;

class Timeout extends Error {}

const withTimeout = async <T>(work: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Timeout()), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export async function checkReadiness(options: ReadinessOptions): Promise<ReadinessReport> {
  const { db, clock, expectedMigrationIds } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  const checks: ReadinessCheck[] = [];

  let started = Date.now();
  let databaseOk = false;
  try {
    await withTimeout(getDbRow(db, 'SELECT 1 AS ok'), timeoutMs);
    databaseOk = true;
    checks.push({
      name: 'database',
      ok: true,
      detail: 'answered',
      durationMs: Date.now() - started,
    });
  } catch (error) {
    checks.push({
      name: 'database',
      ok: false,
      detail:
        error instanceof Timeout
          ? `no answer within ${timeoutMs} ms (busy, or still replaying its write-ahead log)`
          : 'query failed',
      durationMs: Date.now() - started,
    });
  }

  started = Date.now();
  if (!databaseOk) {
    checks.push({ name: 'migrations', ok: false, detail: 'not checked', durationMs: 0 });
  } else {
    try {
      const applied = new Set(
        (
          await withTimeout(
            allDbRows<{ id: number }>(db, 'SELECT id FROM migrations'),
            timeoutMs
          )
        ).map((row) => row.id)
      );
      const missing = expectedMigrationIds.filter((id) => !applied.has(id));
      checks.push({
        name: 'migrations',
        ok: missing.length === 0,
        detail:
          missing.length === 0
            ? `${expectedMigrationIds.length} applied`
            : `${missing.length} not applied yet`,
        durationMs: Date.now() - started,
      });
    } catch {
      checks.push({
        name: 'migrations',
        ok: false,
        detail: 'migration ledger not readable',
        durationMs: Date.now() - started,
      });
    }
  }

  return {
    ready: checks.every((check) => check.ok),
    checkedAt: new Date(clock.now()).toISOString(),
    checks,
  };
}
