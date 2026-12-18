import { beforeEach, describe, expect, it } from 'vitest';
import { isSavedToVault, markSavedToVault } from '../savedCopies';

describe('one photographed copy, one vault lot', () => {
  beforeEach(() => localStorage.clear());

  it('remembers an estimate once it was saved, across reloads', () => {
    expect(isSavedToVault('r1')).toBe(false);
    markSavedToVault('r1');
    markSavedToVault('r1');
    expect(isSavedToVault('r1')).toBe(true);
    expect(isSavedToVault('r2')).toBe(false);
    expect(JSON.parse(localStorage.getItem('tcg_grade_saved_to_vault_v1') ?? '[]')).toEqual([
      'r1',
    ]);
  });

  it('ignores junk in storage and a missing id', () => {
    localStorage.setItem('tcg_grade_saved_to_vault_v1', '{"not":"a list"}');
    expect(isSavedToVault('r1')).toBe(false);
    expect(isSavedToVault(null)).toBe(false);
    markSavedToVault(undefined);
    markSavedToVault('r3');
    expect(isSavedToVault('r3')).toBe(true);
  });

  it('keeps the list bounded', () => {
    for (let i = 0; i < 520; i += 1) markSavedToVault(`id-${i}`);
    const ids = JSON.parse(localStorage.getItem('tcg_grade_saved_to_vault_v1') ?? '[]');
    expect(ids).toHaveLength(500);
    expect(isSavedToVault('id-519')).toBe(true);
    expect(isSavedToVault('id-0')).toBe(false);
  });
});
