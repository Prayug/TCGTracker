/**
 * The process-wide runtime used by product code: the configured provider (or
 * none), a memory cache in front of `ai_output_cache`, and a run ledger in
 * `ai_run_log`. Tests build their own runtime with `createAiRuntime`.
 */
import type { Database } from 'sqlite3';
import { getDb } from '../db/database';
import { LayeredAiCache, MemoryAiCache, SqliteAiCache } from './cache';
import { resolveConfiguredProvider } from './provider';
import { AiRuntime, createAiRuntime, RunLog, RunLogEntry } from './runner';

/**
 * Records that a task ran and how it ended. No prompt, no output text and no
 * evidence is stored: only counts, codes and versions.
 */
export class SqliteRunLog implements RunLog {
  constructor(private readonly db: () => Database) {}

  record(entry: RunLogEntry): Promise<void> {
    return new Promise((resolve) => {
      this.db().run(
        `INSERT INTO ai_run_log
           (task, user_id, mode, fallback_reason, provider, model, latency_ms,
            accepted_claims, withheld_claims, withheld_codes, input_version, cached, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.task,
          entry.userId,
          entry.mode,
          entry.fallbackReason,
          entry.provider,
          entry.model,
          entry.latencyMs,
          entry.acceptedClaims,
          entry.withheldClaims,
          JSON.stringify(entry.withheldCodes),
          entry.inputVersion,
          entry.cached ? 1 : 0,
          entry.at,
        ],
        // The ledger is best effort; a missing table must not fail a request.
        () => resolve()
      );
    });
  }
}

let runtime: AiRuntime | null = null;

export function getDefaultAiRuntime(): AiRuntime {
  if (!runtime) {
    runtime = createAiRuntime({
      provider: resolveConfiguredProvider(),
      cache: new LayeredAiCache(new MemoryAiCache(), new SqliteAiCache(getDb)),
      log: new SqliteRunLog(getDb),
    });
  }
  return runtime;
}

/** Replaces the process-wide runtime. Pass `null` to rebuild it from configuration. */
export function setDefaultAiRuntime(next: AiRuntime | null): void {
  runtime = next;
}
