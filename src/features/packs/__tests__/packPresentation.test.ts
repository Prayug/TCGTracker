import { describe, expect, it } from 'vitest';
import {
  bracketChance,
  formatBracketRange,
  formatChance,
  formatGradePremium,
  getPullTheme,
  packModeSummary,
  pullVisualKind,
} from '../packPresentation';
import { PackPull } from '../../../types/pokemon';
import type { CatalogMode } from '../types';

function mode(
  rows: Array<[minCents: number, maxCents: number, configured: number, effective: number | null]>
): CatalogMode {
  return {
    brackets: rows.map(([minCents, maxCents, configuredPercent, effectivePercent], index) => ({
      index,
      minCents,
      maxCents,
      configuredPercent,
      candidates: effectivePercent == null ? null : effectivePercent > 0 ? 3 : 0,
      available: effectivePercent == null ? null : effectivePercent > 0,
      effectivePercent,
      expectedValueCents: null,
    })),
    available: rows.every((row) => row[3] == null) ? null : rows.some((row) => (row[3] ?? 0) > 0),
    expectedValueCents: null,
    beatCostPercent: null,
    net: null,
  };
}

describe('packModeSummary', () => {
  it('reads the floor and top pull from the brackets that can be rolled', () => {
    const summary = packModeSummary(
      mode([
        [40000, 60000, 35, 35],
        [60000, 80000, 35, 35],
        [250000, 500000, 0.5, 0.5],
      ])
    );
    expect(summary).toEqual({
      floorCents: 40000,
      topCents: 500000,
      emptyBrackets: 0,
      poolKnown: true,
    });
  });

  it('leaves switched-off brackets out of the range and counts them', () => {
    const summary = packModeSummary(
      mode([
        [1200, 1900, 40.6, 0],
        [1900, 2500, 30.6, 54.6],
        [2500, 5000, 25.4, 45.4],
        [5000, 10000, 3, 0],
      ])
    );
    expect(summary).toEqual({
      floorCents: 1900,
      topCents: 5000,
      emptyBrackets: 2,
      poolKnown: true,
    });
  });

  it('says the pool is not known while the odds are still loading', () => {
    const summary = packModeSummary(mode([[1200, 1900, 100, null]]));
    expect(summary.poolKnown).toBe(false);
    expect(summary.emptyBrackets).toBe(0);
  });
});

describe('formatChance', () => {
  it('prints chances without trailing zeros and keeps tiny ones visible', () => {
    expect(formatChance(40.6)).toBe('40.6%');
    expect(formatChance(30)).toBe('30%');
    expect(formatChance(0.1)).toBe('0.1%');
    expect(formatChance(61.5151)).toBe('61.5%');
    expect(formatChance(0.04)).toBe('0.04%');
    expect(formatChance(0)).toBe('0%');
  });

  it('prefers the chance the pool really rolls over the listed one', () => {
    const [bracket] = mode([[1200, 1900, 40.6, 61.5]]).brackets;
    expect(bracketChance(bracket)).toBe(61.5);
    const [loading] = mode([[1200, 1900, 40.6, null]]).brackets;
    expect(bracketChance(loading)).toBe(40.6);
  });
});

describe('getPullTheme', () => {
  const base = {
    pack: {
      id: 'p',
      name: 'Gold Pack',
      tier: 'gold',
      price: 500,
      averageValue: 500,
      cardsPerPack: 1,
      valueRanges: [],
    },
    cards: [],
    totalValue: 800,
    profit: 300,
    openedAt: '',
  } as unknown as PackPull;

  it('uses foil accents for raw pulls', () => {
    expect(pullVisualKind({ pullKind: 'raw' })).toBe('raw');
    expect(getPullTheme({ ...base, pullKind: 'raw' }).hitLabel).toBe('Pulled');
  });

  it('uses gold accents for PSA 10 slabs', () => {
    const theme = getPullTheme({ ...base, pullKind: 'slab', grader: 'PSA', grade: '10' });
    expect(theme.kind).toBe('psa');
    expect(theme.label).toBe('PSA 10');
    expect(theme.hitLabel).toBe('PSA 10');
  });

  it('uses cyan accents for CGC slabs', () => {
    expect(getPullTheme({ ...base, pullKind: 'slab', grader: 'CGC', grade: '10' }).kind).toBe(
      'cgc'
    );
  });
});

describe('formatGradePremium', () => {
  it('formats the slab multiple vs raw', () => {
    expect(formatGradePremium(993.22, 146.5)).toBe('6.8× raw');
  });
});

describe('formatBracketRange', () => {
  it('uses an en dash between compact currency bounds', () => {
    expect(formatBracketRange(40000, 60000)).toBe('$400–600');
    expect(formatBracketRange(50, 500)).toBe('$0.50–5');
    expect(formatBracketRange(1000000, 5000000)).toBe('$10,000–50,000');
  });
});
