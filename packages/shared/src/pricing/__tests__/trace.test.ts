import { describe, expect, it } from 'vitest';
import { marketDayOfInstant, sha256Hex, traceRefFor } from '../index';

describe('trace references', () => {
  it('match the published SHA-256 of "abc"', () => {
    expect(traceRefFor('abc')).toBe('qt1-ba7816bf8f01cfea414140de');
  });

  it('hash through the runtime digest when one is given', () => {
    const seen: string[] = [];
    const ref = traceRefFor('canonical', (text) => {
      seen.push(text);
      return sha256Hex(text);
    });
    expect(seen).toEqual(['canonical']);
    expect(ref).toBe(traceRefFor('canonical'));
  });
});

describe('market day of an instant', () => {
  it('keeps each time zone apart, in any order', () => {
    const instant = '2026-12-19T03:00:00Z';
    expect(marketDayOfInstant(instant)).toBe('2026-12-18');
    expect(marketDayOfInstant(instant, 'Asia/Tokyo')).toBe('2026-12-19');
    expect(marketDayOfInstant(instant)).toBe('2026-12-18');
  });
});
