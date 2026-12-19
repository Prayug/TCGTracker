/**
 * Result cache keyed by input version.
 *
 * The key covers everything that can change an answer: the task, the output
 * schema, the prompt and validator versions, the provider and model, the
 * privacy scope and a hash of the evidence. New evidence is a new key, so a
 * stale explanation can never be served for changed numbers, and one account's
 * private result can never be served to another.
 */
import { createHash } from 'crypto';
import type { Database } from 'sqlite3';
import type { AiResult, Clock } from './types';

/** Stable JSON: object keys sorted, so equal inputs hash equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function versionOf(value: unknown): string {
  return sha256(canonicalJson(value)).slice(0, 32);
}

export interface CacheKeyParts {
  task: string;
  schemaVersion: string;
  promptVersion: string;
  validatorVersion: string;
  /** `public`, or `user:<id>` for anything built from private data. */
  scope: string;
  provider: string;
  inputVersion: string;
}

export function cacheKey(parts: CacheKeyParts): string {
  return sha256(canonicalJson(parts));
}

export interface AiCache {
  get(key: string): Promise<AiResult | null>;
  set(key: string, result: AiResult, ttlMs: number, meta: CacheKeyParts): Promise<void>;
}

export class MemoryAiCache implements AiCache {
  private readonly entries = new Map<string, { result: AiResult; expiresAt: number }>();

  constructor(
    private readonly clock: Clock = Date.now,
    private readonly maxEntries = 2_000
  ) {}

  async get(key: string): Promise<AiResult | null> {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.clock()) {
      this.entries.delete(key);
      return null;
    }
    // Re-insert so the map's order tracks recency.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.result;
  }

  async set(key: string, result: AiResult, ttlMs: number): Promise<void> {
    this.entries.delete(key);
    this.entries.set(key, { result, expiresAt: this.clock() + ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

interface CacheRow {
  result_json: string;
  expires_at: number;
}

/**
 * Persists validated results in `ai_output_cache` so a restart does not spend
 * the budget again. Only validated output is ever written here.
 */
export class SqliteAiCache implements AiCache {
  private writes = 0;

  constructor(
    private readonly getDb: () => Database,
    private readonly clock: Clock = Date.now
  ) {}

  get(key: string): Promise<AiResult | null> {
    return new Promise((resolve) => {
      this.getDb().get(
        'SELECT result_json, expires_at FROM ai_output_cache WHERE cache_key = ?',
        [key],
        (err: Error | null, row: CacheRow | undefined) => {
          if (err || !row || row.expires_at <= this.clock()) return resolve(null);
          try {
            resolve(JSON.parse(row.result_json) as AiResult);
          } catch {
            resolve(null);
          }
        }
      );
    });
  }

  set(key: string, result: AiResult, ttlMs: number, meta: CacheKeyParts): Promise<void> {
    const now = this.clock();
    return new Promise((resolve) => {
      this.getDb().run(
        `INSERT INTO ai_output_cache
           (cache_key, task, scope, schema_version, input_version, provider, mode, result_json, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           result_json = excluded.result_json,
           mode = excluded.mode,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`,
        [
          key,
          meta.task,
          meta.scope,
          meta.schemaVersion,
          meta.inputVersion,
          meta.provider,
          result.mode,
          JSON.stringify(result),
          now,
          now + ttlMs,
        ],
        // A missing table (migrations not applied yet) only costs the cache.
        () => {
          // Keys change with every new input, so expired rows are swept as writes accumulate.
          this.writes += 1;
          if (this.writes % SqliteAiCache.PRUNE_EVERY === 0) {
            void this.prune().then(() => resolve());
          } else {
            resolve();
          }
        }
      );
    });
  }

  static readonly PRUNE_EVERY = 200;

  /** Removes expired rows. Returns how many were deleted. */
  prune(): Promise<number> {
    return new Promise((resolve) => {
      this.getDb().run(
        'DELETE FROM ai_output_cache WHERE expires_at <= ?',
        [this.clock()],
        function (this: { changes: number }, err: Error | null) {
          resolve(err ? 0 : this.changes);
        }
      );
    });
  }
}

/** Memory in front of a slower store. */
export class LayeredAiCache implements AiCache {
  constructor(
    private readonly front: AiCache,
    private readonly back: AiCache,
    private readonly frontTtlMs = 10 * 60 * 1000
  ) {}

  async get(key: string): Promise<AiResult | null> {
    const hit = await this.front.get(key);
    if (hit) return hit;
    const stored = await this.back.get(key);
    if (stored) {
      await this.front.set(key, stored, this.frontTtlMs, {
        task: stored.task,
        schemaVersion: stored.schemaVersion,
        promptVersion: '',
        validatorVersion: '',
        scope: '',
        provider: '',
        inputVersion: stored.inputVersion,
      });
    }
    return stored;
  }

  async set(key: string, result: AiResult, ttlMs: number, meta: CacheKeyParts): Promise<void> {
    await this.front.set(key, result, Math.min(ttlMs, this.frontTtlMs), meta);
    await this.back.set(key, result, ttlMs, meta);
  }
}
