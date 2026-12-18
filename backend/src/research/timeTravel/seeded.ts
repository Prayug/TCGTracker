/**
 * Deterministic sampling and fingerprints for research runs. No Math.random:
 * the same seed and the same inputs always give the same sample.
 */
import { createHash } from 'crypto';

/** FNV-1a 32-bit hash of `seed:value`, as an unsigned integer. */
export function seededHash(seed: number | string, value: string): number {
  const text = `${seed}:${value}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Picks `size` ids by ranking each on its own seeded hash. The result does not
 * depend on input order, and adding an unrelated id can only displace the
 * highest-ranked pick, so samples at different cutoffs stay comparable.
 * Returned in ascending id order.
 */
export function seededSample(
  ids: readonly string[],
  size: number,
  seed: number | string
): string[] {
  const unique = [...new Set(ids)];
  if (size <= 0) return [];
  const ranked = unique
    .map((id) => ({ id, rank: seededHash(seed, id) }))
    .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ranked
    .slice(0, size)
    .map((r) => r.id)
    .sort();
}

/** Small deterministic generator (mulberry32) for synthetic fixtures; values in [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  return value;
}

/** Stable JSON: object keys sorted, non-finite numbers spelled out. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/** Short content fingerprint (sha256, first 16 hex chars) of any JSON-able value. */
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 16);
}
