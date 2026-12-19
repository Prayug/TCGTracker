/**
 * Last-known-good public data: the compact snapshot files the backend's
 * `publicSnapshot` command writes (manifest.json plus one hashed file per
 * scope). A screen calls `readLastKnownGood(scope)` when its live request
 * fails, and shows the result as a dated, stale copy next to a way to retry
 * the live data. It never replaces live data on its own.
 *
 * Nothing is trusted on the way in: the manifest must have the expected
 * format and version, its integrity hash must match, it must not have
 * expired, and the scope file's bytes must match the SHA-256 the manifest
 * names. Any failure is an `unavailable` result with a reason, never an empty
 * success.
 *
 * Where the files come from: VITE_LAST_KNOWN_GOOD_URL when the site is built
 * with it (a static location that outlives the API), otherwise the API's own
 * /api/ops/snapshot route.
 */
import { buildApiUrl } from '@/config/env';

export const SNAPSHOT_FORMAT = 'tcgtracker.last-known-good';
export const SNAPSHOT_VERSION = 1;
const FILE_PATTERN = /^[a-z0-9-]+\.[0-9a-f]{16}\.json$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export type SnapshotCoverage = 'complete' | 'partial' | 'empty';

export interface SnapshotScopeEntry {
  file: string;
  bytes: number;
  sha256: string;
  sourceTime: string | null;
  rows: number;
  coverage: SnapshotCoverage;
  redistribution: 'catalog-facts' | 'derived-aggregate';
  description: string;
}

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  generatedAt: string;
  sourceTime: string | null;
  expiresAt: string;
  scopes: Record<string, SnapshotScopeEntry>;
  excluded: Array<{ scope: string; reason: string }>;
  integrity: { algorithm: 'sha256'; manifest: string };
}

export type LastKnownGoodUnavailableReason =
  /** Nothing is published at the configured location. */
  | 'not-published'
  /** The location could not be reached at all. */
  | 'unreachable'
  /** The manifest is malformed, of another format or version, or fails its integrity hash. */
  | 'invalid-manifest'
  /** The manifest is past its expiry; its data is too old to show as last known good. */
  | 'expired'
  /** The manifest has no such scope (it may have been left out on purpose). */
  | 'unknown-scope'
  /** The scope file is missing, or its bytes do not match the manifest's hash. */
  | 'corrupt-scope'
  /** This page cannot check hashes (Web Crypto needs a secure page: https or localhost). */
  | 'unverifiable';

export interface LastKnownGoodCopy<T> {
  status: 'stale';
  scope: string;
  data: T;
  /** Newest source observation in this scope, or null when the source had none. */
  sourceTime: string | null;
  generatedAt: string;
  expiresAt: string;
  coverage: SnapshotCoverage;
  rows: number;
  /** How old the copy is at read time, from its generation time. */
  ageMs: number;
}

export interface LastKnownGoodUnavailable {
  status: 'unavailable';
  scope: string;
  reason: LastKnownGoodUnavailableReason;
}

export type LastKnownGoodResult<T> = LastKnownGoodCopy<T> | LastKnownGoodUnavailable;

export interface ReadLastKnownGoodOptions {
  /** Directory URL holding manifest.json; defaults as described above. */
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Injected clock, for expiry and age. */
  now?: () => number;
  signal?: AbortSignal;
}

export function defaultSnapshotBaseUrl(): string {
  const configured = (import.meta.env.VITE_LAST_KNOWN_GOOD_URL as string | undefined)?.trim();
  return configured ? configured : buildApiUrl('/api/ops/snapshot');
}

/** JSON with object keys sorted; the same function the generator hashes with. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Hash of everything in the manifest except its integrity block. */
export async function manifestHash(manifest: Omit<SnapshotManifest, 'integrity'>): Promise<string> {
  const { integrity: _ignored, ...rest } = manifest as SnapshotManifest;
  return sha256Hex(canonicalJson(rest));
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isIsoTime = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

function isScopeEntry(value: unknown): value is SnapshotScopeEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.file === 'string' &&
    FILE_PATTERN.test(value.file) &&
    typeof value.sha256 === 'string' &&
    SHA256_PATTERN.test(value.sha256) &&
    // The file name carries the start of its own hash.
    value.file.endsWith(`.${value.sha256.slice(0, 16)}.json`) &&
    isCount(value.bytes) &&
    isCount(value.rows) &&
    (value.sourceTime === null || isIsoTime(value.sourceTime)) &&
    (value.coverage === 'complete' || value.coverage === 'partial' || value.coverage === 'empty') &&
    (value.redistribution === 'catalog-facts' || value.redistribution === 'derived-aggregate')
  );
}

/** Shape, format, version and integrity. Expiry is checked separately. */
export async function validateManifest(value: unknown): Promise<SnapshotManifest | null> {
  if (!isRecord(value)) return null;
  if (value.format !== SNAPSHOT_FORMAT || value.version !== SNAPSHOT_VERSION) return null;
  if (!isIsoTime(value.generatedAt) || !isIsoTime(value.expiresAt)) return null;
  if (value.sourceTime !== null && !isIsoTime(value.sourceTime)) return null;
  if (!isRecord(value.scopes) || !Object.values(value.scopes).every(isScopeEntry)) return null;
  if (!Array.isArray(value.excluded)) return null;
  const integrity = value.integrity;
  if (!isRecord(integrity) || integrity.algorithm !== 'sha256') return null;
  if (typeof integrity.manifest !== 'string') return null;
  const expected = await manifestHash(value as unknown as SnapshotManifest);
  return expected === integrity.manifest ? (value as unknown as SnapshotManifest) : null;
}

type Fetched =
  | { ok: true; bytes: ArrayBuffer; contentType: string }
  | { ok: false; reason: 'missing' | 'unreachable' };

async function fetchBytes(
  url: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined
): Promise<Fetched> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal, headers: { Accept: 'application/json' } });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    return { ok: false, reason: 'unreachable' };
  }
  if (!response.ok) return { ok: false, reason: 'missing' };
  return {
    ok: true,
    bytes: await response.arrayBuffer(),
    contentType: response.headers.get('content-type') ?? '',
  };
}

/**
 * The one function screens call: the last-known-good copy of a public scope
 * (`home`, `sets.pokemon.en`, `lookup.onepiece`, `market.cohorts`, ...), or
 * the reason there is none. Aborting the signal rejects with the AbortError.
 */
export async function readLastKnownGood<T = unknown>(
  scope: string,
  options: ReadLastKnownGoodOptions = {}
): Promise<LastKnownGoodResult<T>> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  if (!globalThis.crypto?.subtle) {
    // Unchecked files are never shown, so without a hash function there is no copy.
    return { status: 'unavailable', scope, reason: 'unverifiable' };
  }
  const base = (options.baseUrl ?? defaultSnapshotBaseUrl()).replace(/\/+$/, '');
  const unavailable = (reason: LastKnownGoodUnavailableReason): LastKnownGoodUnavailable => ({
    status: 'unavailable',
    scope,
    reason,
  });

  const fetchedManifest = await fetchBytes(`${base}/manifest.json`, fetchImpl, options.signal);
  if (!fetchedManifest.ok) {
    return unavailable(fetchedManifest.reason === 'unreachable' ? 'unreachable' : 'not-published');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(fetchedManifest.bytes));
  } catch {
    // A static host's page fallback answers 200 with HTML when nothing is published.
    return unavailable(
      fetchedManifest.contentType.includes('html') ? 'not-published' : 'invalid-manifest'
    );
  }
  const manifest = await validateManifest(parsed);
  if (!manifest) return unavailable('invalid-manifest');
  const readAt = now();
  if (readAt >= Date.parse(manifest.expiresAt)) return unavailable('expired');
  const entry = Object.prototype.hasOwnProperty.call(manifest.scopes, scope)
    ? manifest.scopes[scope]
    : undefined;
  if (!entry) return unavailable('unknown-scope');

  const fetchedScope = await fetchBytes(`${base}/${entry.file}`, fetchImpl, options.signal);
  if (!fetchedScope.ok) {
    return unavailable(fetchedScope.reason === 'unreachable' ? 'unreachable' : 'corrupt-scope');
  }
  if ((await sha256Hex(fetchedScope.bytes)) !== entry.sha256) return unavailable('corrupt-scope');
  let data: T;
  try {
    data = JSON.parse(new TextDecoder().decode(fetchedScope.bytes)) as T;
  } catch {
    return unavailable('corrupt-scope');
  }
  return {
    status: 'stale',
    scope,
    data,
    sourceTime: entry.sourceTime,
    generatedAt: manifest.generatedAt,
    expiresAt: manifest.expiresAt,
    coverage: entry.coverage,
    rows: entry.rows,
    ageMs: Math.max(0, readAt - Date.parse(manifest.generatedAt)),
  };
}
