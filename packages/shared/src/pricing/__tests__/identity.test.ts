import { describe, expect, it } from 'vitest';
import {
  assetLabel,
  formatMarketDay,
  identityKey,
  isoDayOf,
  daysBetween,
  marketDayOfInstant,
  normalizeCardNumber,
  parseSlabGrade,
  parseVariantKey,
  scopeMismatches,
} from '../index';
import { NEAR_MINT, identityFor, slab } from './support';

describe('card number normalization', () => {
  it('keeps the original and never drops leading zeros', () => {
    const number = normalizeCardNumber('001/198');
    expect(number).toMatchObject({
      original: '001/198',
      key: '001/198',
      collector: '001',
      setTotal: '198',
      digits: '001',
      looseKey: '1',
    });
    expect(normalizeCardNumber('1')?.key).toBe('1');
    expect(normalizeCardNumber('001')?.key).not.toBe(normalizeCardNumber('1')?.key);
  });

  it('keeps suffixes, prefixes and promo punctuation', () => {
    expect(normalizeCardNumber('4a')).toMatchObject({
      original: '4a',
      key: '4A',
      digits: '4',
      suffix: 'A',
    });
    expect(normalizeCardNumber('TG30/TG30')).toMatchObject({
      collector: 'TG30',
      setTotal: 'TG30',
      prefix: 'TG',
      digits: '30',
    });
    expect(normalizeCardNumber('SWSH001')).toMatchObject({ prefix: 'SWSH', digits: '001' });
    expect(normalizeCardNumber('SV-P 012')?.key).toBe('SV-P 012');
    expect(normalizeCardNumber('001/SV-P')).toMatchObject({ collector: '001', setTotal: 'SV-P' });
    expect(normalizeCardNumber(' #215 ')).toMatchObject({ original: ' #215 ', key: '215' });
  });

  it('keeps a parallel marker as its own field, distinct from the base print', () => {
    const base = normalizeCardNumber('OP01-120');
    const parallel = normalizeCardNumber('OP01-120_p1');
    expect(base).toMatchObject({ key: 'OP01-120', parallel: null, prefix: 'OP01-', digits: '120' });
    expect(parallel).toMatchObject({ key: 'OP01-120_P1', parallel: 'p1', digits: '120' });
    expect(parallel?.key).not.toBe(base?.key);
    expect(parallel?.looseKey).not.toBe(base?.looseKey);
  });

  it('returns null for a missing number instead of inventing one', () => {
    expect(normalizeCardNumber(null)).toBeNull();
    expect(normalizeCardNumber('   ')).toBeNull();
  });
});

describe('variant and grade parsing', () => {
  it('splits edition from finish', () => {
    expect(parseVariantKey('1stEditionHolofoil')).toEqual({
      edition: 'first_edition',
      finish: 'holofoil',
    });
    expect(parseVariantKey('unlimitedHolofoil')).toEqual({
      edition: 'unlimited',
      finish: 'holofoil',
    });
    expect(parseVariantKey('holofoil')).toEqual({ edition: 'unlimited', finish: 'holofoil' });
    expect(parseVariantKey('Reverse Holofoil')).toEqual({
      edition: 'unlimited',
      finish: 'reverseholofoil',
    });
    expect(parseVariantKey('1stEdition')).toEqual({ edition: 'first_edition', finish: 'normal' });
    expect(parseVariantKey(undefined)).toEqual({ edition: 'unlimited', finish: 'normal' });
  });

  it('treats Cardmarket channel labels as the finish they describe', () => {
    expect(parseVariantKey('cardmarket')).toEqual({ edition: 'unlimited', finish: 'normal' });
    expect(parseVariantKey('cardmarketholo')).toEqual({ edition: 'unlimited', finish: 'holofoil' });
  });

  it('separates two labels that share a numeric grade', () => {
    expect(parseSlabGrade('bgs', '10 black')).toEqual({
      company: 'bgs',
      grade: '10',
      designation: 'black_label',
    });
    expect(parseSlabGrade('BGS', '10')).toEqual({ company: 'bgs', grade: '10', designation: null });
    expect(parseSlabGrade('cgc', '10 pristine')).toEqual({
      company: 'cgc',
      grade: '10',
      designation: 'pristine',
    });
    expect(parseSlabGrade('Beckett', '9.5')).toEqual({
      company: 'bgs',
      grade: '9.5',
      designation: null,
    });
    expect(assetLabel(slab('bgs', '10 black'))).toBe('BGS 10 Black Label');
    expect(assetLabel(slab('cgc', '10 pristine'))).toBe('CGC 10 Pristine');
    expect(assetLabel(NEAR_MINT)).toBe('Near Mint');
  });
});

describe('scope comparison', () => {
  const pikachuBase = {
    game: 'pokemon' as const,
    language: 'en',
    setId: 'base1',
    setName: 'Base',
    catalogId: 'base1-58',
    name: 'Pikachu',
    number: '58/102',
  };

  it('is exact only when every level matches', () => {
    const a = identityFor(pikachuBase, 'normal');
    expect(scopeMismatches(a, identityFor(pikachuBase, 'normal'))).toEqual([]);
    expect(identityKey(a)).toBe(identityKey(identityFor(pikachuBase, 'normal')));
  });

  it('never joins on a shared name and number', () => {
    // Same name, same printed number, different release.
    const other = { ...pikachuBase, setId: 'base4', setName: 'Base Set 2', catalogId: 'base4-58' };
    expect(
      scopeMismatches(identityFor(pikachuBase, 'normal'), identityFor(other, 'normal'))
    ).toEqual(['different_set', 'different_card']);
  });

  it('names each level that differs', () => {
    const want = identityFor(pikachuBase, 'normal');
    expect(
      scopeMismatches(want, identityFor({ ...pikachuBase, language: 'ja' }, 'normal'))
    ).toEqual(['different_language']);
    expect(scopeMismatches(want, identityFor(pikachuBase, '1stEdition'))).toEqual([
      'different_edition',
    ]);
    expect(scopeMismatches(want, identityFor(pikachuBase, 'reverseHolofoil'))).toEqual([
      'different_finish',
    ]);
    expect(
      scopeMismatches(want, identityFor({ ...pikachuBase, stamp: 'prerelease' }, 'normal'))
    ).toEqual(['different_stamp']);
    expect(scopeMismatches(want, identityFor({ ...pikachuBase, signed: true }, 'normal'))).toEqual([
      'different_signature',
    ]);
    expect(
      scopeMismatches(want, identityFor(pikachuBase, 'normal', { kind: 'raw', condition: 'mixed' }))
    ).toEqual(['mixed_condition']);
    expect(scopeMismatches(want, identityFor(pikachuBase, 'normal', slab('psa', '10')))).toEqual([
      'different_asset_kind',
    ]);
    expect(
      scopeMismatches(
        identityFor(pikachuBase, 'normal', slab('bgs', '10')),
        identityFor(pikachuBase, 'normal', slab('bgs', '10 black'))
      )
    ).toEqual(['different_grade_designation']);
  });
});

describe('market days', () => {
  it('reads a date-only string as written, with no timezone shift', () => {
    expect(isoDayOf('2026-12-18')).toBe('2026-12-18');
    expect(isoDayOf('2026-12-18 09:21:49')).toBe('2026-12-18');
    expect(formatMarketDay('2026-12-18')).toBe('Dec 18, 2026');
    expect(formatMarketDay('2026-01-05')).toBe('Jan 5, 2026');
    expect(formatMarketDay(null)).toBeNull();
    expect(daysBetween('2026-12-05', '2026-12-18')).toBe(13);
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2);
  });

  it('files an instant under the US Eastern market day', () => {
    // 03:30 UTC on the 18th is still the 17th in New York.
    expect(marketDayOfInstant('2026-12-18T03:30:00Z')).toBe('2026-12-17');
    expect(marketDayOfInstant('2026-12-18T20:00:00Z')).toBe('2026-12-18');
    // SQLite timestamps are UTC.
    expect(marketDayOfInstant('2026-12-18 09:21:49')).toBe('2026-12-18');
    expect(marketDayOfInstant('2026-12-18')).toBe('2026-12-18');
  });
});
