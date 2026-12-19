import { ODDS_SCALE, PACK_DEFINITIONS, validatePackDefinition } from '../packConfig';

describe('play-money pack configuration', () => {
  it.each(PACK_DEFINITIONS.map((pack) => [pack.id, pack] as const))(
    '%s lists chances that sum to exactly 100% over contiguous brackets',
    (_id, pack) => {
      expect(validatePackDefinition(pack)).toEqual([]);
      for (const mode of ['normal', 'boosted'] as const) {
        const total = pack.brackets[mode].reduce((sum, bracket) => sum + bracket.weight, 0);
        expect(total).toBe(ODDS_SCALE);
      }
    }
  );

  it('reports a pack whose listed chances do not add up', () => {
    const [starter] = PACK_DEFINITIONS;
    const broken = {
      ...starter,
      brackets: {
        ...starter.brackets,
        // The Bronze boosted table shipped like this: rows summing to 99%.
        boosted: starter.brackets.boosted.map((bracket, index) =>
          index === 0 ? { ...bracket, weight: bracket.weight - 10 } : bracket
        ),
      },
    };
    expect(validatePackDefinition(broken)).toEqual([
      'starter-25 boosted: chances sum to 99%, not 100%',
    ]);
  });

  it('reports gaps and overlaps between brackets', () => {
    const [starter] = PACK_DEFINITIONS;
    const rows = starter.brackets.normal;
    const gapped = {
      ...starter,
      brackets: {
        ...starter.brackets,
        normal: rows.map((bracket, index) =>
          index === 1 ? { ...bracket, minCents: bracket.minCents + 100 } : bracket
        ),
      },
    };
    expect(validatePackDefinition(gapped)).toEqual([
      'starter-25 normal bracket 1: gap or overlap with the one below',
    ]);
  });

  it('keeps every price as whole cents', () => {
    for (const pack of PACK_DEFINITIONS) {
      expect(Number.isInteger(pack.priceCents)).toBe(true);
      for (const mode of ['normal', 'boosted'] as const) {
        for (const bracket of pack.brackets[mode]) {
          expect(Number.isInteger(bracket.minCents)).toBe(true);
          expect(Number.isInteger(bracket.maxCents)).toBe(true);
        }
      }
    }
  });
});
