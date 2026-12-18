/**
 * The last-known-good snapshot format.
 *
 * A snapshot is a directory of JSON files: one per scope, named with the
 * first 16 hex digits of its SHA-256 so a file never changes once written,
 * plus `manifest.json`, which lists the scopes with their full hashes, the
 * time of the newest source data, and when the snapshot stops being worth
 * showing. The frontend reader (src/services/lastKnownGood) validates the
 * same structure; change both together and bump SNAPSHOT_VERSION.
 */
import crypto from 'crypto';

export const SNAPSHOT_FORMAT = 'tcgtracker.last-known-good';
export const SNAPSHOT_VERSION = 1;
export const SNAPSHOT_MANIFEST_NAME = 'manifest.json';
export const SNAPSHOT_FILE_PATTERN = /^[a-z0-9-]+\.[0-9a-f]{16}\.json$/;

/**
 * Why a scope may be published.
 *   catalog-facts      – names, numbers, sets, release dates and links to the
 *                        publishers' own card images: facts about the cards.
 *   derived-aggregate  – statistics this project computes across thousands of
 *                        prints (counts, medians, breadth). No single
 *                        product's price can be read back out of them.
 */
export type SnapshotRedistribution = 'catalog-facts' | 'derived-aggregate';

export type SnapshotCoverage =
  /** Every row the source holds for this scope. */
  | 'complete'
  /** Some of the source could not be included; the payload says what. */
  | 'partial'
  /** The source holds nothing for this scope. A real zero, not an error. */
  | 'empty';

export interface SnapshotScopeEntry {
  file: string;
  bytes: number;
  sha256: string;
  /** Newest source observation in this scope, ISO-8601, or null when the source has none. */
  sourceTime: string | null;
  rows: number;
  coverage: SnapshotCoverage;
  redistribution: SnapshotRedistribution;
  description: string;
}

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT;
  version: typeof SNAPSHOT_VERSION;
  generatedAt: string;
  /** Newest source observation across all scopes. */
  sourceTime: string | null;
  expiresAt: string;
  scopes: Record<string, SnapshotScopeEntry>;
  /** Data deliberately left out, and why, so an absence is never mistaken for a gap. */
  excluded: Array<{ scope: string; reason: string }>;
  integrity: { algorithm: 'sha256'; manifest: string };
}

/** JSON with object keys sorted, so the same value always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export const sha256Hex = (data: string | Buffer): string =>
  crypto.createHash('sha256').update(data).digest('hex');

/** Hash of everything in the manifest except the integrity block itself. */
export function manifestHash(manifest: Omit<SnapshotManifest, 'integrity'>): string {
  const { integrity: _ignored, ...rest } = manifest as SnapshotManifest;
  return sha256Hex(canonicalJson(rest));
}

export const scopeFileName = (scope: string, sha256: string): string =>
  `${scope.replace(/[^a-z0-9]+/g, '-')}.${sha256.slice(0, 16)}.json`;
