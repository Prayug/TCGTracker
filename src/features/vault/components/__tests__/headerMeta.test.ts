import { describe, expect, it } from 'vitest';
import { vaultHeaderMeta } from '../headerMeta';

describe('the Vault header count line', () => {
  it('uses singular forms for one card, one copy and one set', () => {
    expect(vaultHeaderMeta(1, 1, 1)).toBe('1 card · 1 copy · 1 set');
  });

  it('uses plural forms otherwise', () => {
    expect(vaultHeaderMeta(2, 6, 3)).toBe('2 cards · 6 copies · 3 sets');
    expect(vaultHeaderMeta(1, 4, 1)).toBe('1 card · 4 copies · 1 set');
  });

  it('says the set is not recorded rather than counting an unknown set', () => {
    expect(vaultHeaderMeta(2, 4, 0)).toBe('2 cards · 4 copies · set not recorded');
  });
});
