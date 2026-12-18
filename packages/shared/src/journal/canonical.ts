import { sha256Hex } from '../pricing';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = canonical(item);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  return value;
}

/** Stable JSON: object keys sorted, `undefined` dropped, non-finite numbers spelled out. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/** SHA-256 of the stored bytes of a frozen record. */
export function recordSha256(payloadText: string): string {
  return sha256Hex(payloadText);
}

/** Short content fingerprint of any JSON-able value. */
export function contentFingerprint(value: unknown): string {
  return sha256Hex(canonicalJson(value)).slice(0, 24);
}
