import { readFileSync } from 'fs';
import { resolve } from 'path';
import { computeSetSummary, type SetCardDto } from '../setTrackerService';
import { MASTER_SCOPE, NUMBERED_SCOPE, customScope, type SetScope } from '../setScope';

/**
 * Frozen regression figures for Evolving Skies as the set page once showed
 * them: 0 of 237 owned, set value $8,028.98 including 132 reverse holos, cost
 * to complete $7,984.99. Synthetic cards; only the totals are the observed
 * ones. Never use these as live constants.
 */
const FROZEN = {
  cardCount: 237,
  reverseCount: 132,
  primaryCents: 798_499,
  reverseCents: 4_399,
  masterCents: 802_898,
};

const frozenCards = (): SetCardDto[] => {
  const cards: SetCardDto[] = [];
  for (let i = 1; i <= FROZEN.cardCount; i++) {
    const primary = i < FROZEN.cardCount ? 3_383 : FROZEN.primaryCents - 3_383 * 236;
    const hasReverse = i <= FROZEN.reverseCount;
    const reverse = !hasReverse
      ? 0
      : i < FROZEN.reverseCount
        ? 33
        : FROZEN.reverseCents - 33 * (FROZEN.reverseCount - 1);
    cards.push({
      id: `swsh7-${i}`,
      name: `Frozen card ${i}`,
      number: String(i),
      rarity: hasReverse ? 'Common' : 'Rare Ultra',
      marketPrice: primary / 100,
      reverseMarketPrice: reverse / 100,
      hasPriceData: true,
      priceSource: 'market_sync',
      priceDate: '2026-12-17',
      images: { small: '', large: '' },
      set: { id: 'swsh7', name: 'Evolving Skies', releaseDate: '2021/08/27', total: 237 },
    });
  }
  return cards;
};

describe('Evolving Skies reconciliation (frozen figures)', () => {
  it('the $43.99 gap was a master-set value beside a numbered-checklist cost', () => {
    const summary = computeSetSummary(frozenCards(), new Set(), new Set());
    expect(summary.ownedCount).toBe(0);
    expect(Math.round(summary.masterSetValue * 100)).toBe(FROZEN.masterCents);
    expect(Math.round(summary.checklistValue * 100)).toBe(FROZEN.primaryCents);
    expect(Math.round((summary.masterSetValue - summary.checklistValue) * 100)).toBe(4399);
  });

  it('with nothing owned and every slot priced, cost to complete equals value under each scope', () => {
    const scopes: SetScope[] = [NUMBERED_SCOPE, MASTER_SCOPE, customScope(['reverse'], null)];
    const expected = [FROZEN.primaryCents, FROZEN.masterCents, FROZEN.reverseCents];
    scopes.forEach((scope, i) => {
      const summary = computeSetSummary(frozenCards(), new Set(), new Set(), { scope });
      expect(summary.ownedCount).toBe(0);
      expect(summary.slotCoveragePct).toBe(100);
      expect(summary.valueCents).toBe(expected[i]);
      expect(summary.missingCostCents).toBe(summary.valueCents);
      expect(Math.round(summary.costToComplete * 100)).toBe(Math.round(summary.setValue * 100));
    });
    const master = computeSetSummary(frozenCards(), new Set(), new Set(), { scope: MASTER_SCOPE });
    expect(master.requiredCount).toBe(237 + 132);
  });
});

describe('one module, two homes', () => {
  it('the backend copy of setScope.ts is byte-identical to the frontend copy', () => {
    const backendCopy = readFileSync(resolve(__dirname, '../setScope.ts'), 'utf8');
    const frontendCopy = readFileSync(
      resolve(__dirname, '../../../../src/features/sets/scope/setScope.ts'),
      'utf8'
    );
    expect(backendCopy).toBe(frontendCopy);
  });
});
