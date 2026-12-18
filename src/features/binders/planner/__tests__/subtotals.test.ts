import { describe, expect, it } from 'vitest';
import { formatCents, formatDay, summarizePockets } from '../subtotals';
import type { PlannedPocket } from '../types';

const pocket = (n: number, patch: Partial<PlannedPocket>): PlannedPocket => ({
  pocket: n,
  kind: 'planned',
  locked: false,
  cardId: `c-${n}`,
  lotId: null,
  name: `Card ${n}`,
  character: `Card ${n}`,
  setId: 'tst',
  setName: 'Test',
  number: String(n),
  rarity: 'Rare',
  image: null,
  colours: ['blue'],
  priceCents: 100,
  costCents: 100,
  traceRef: null,
  observedDay: '2026-12-18',
  reason: '',
  ...patch,
});

describe('planner subtotals (client mirror of the server rules)', () => {
  const pockets: PlannedPocket[] = [
    pocket(0, { priceCents: 1850, costCents: 1850, locked: true }),
    pocket(1, { kind: 'owned', lotId: 'lot-a', priceCents: 3200, costCents: 0 }),
    pocket(2, { kind: 'owned', lotId: 'lot-b', priceCents: null, costCents: 0 }),
    pocket(3, { priceCents: null, costCents: null }),
    pocket(4, { priceCents: 650, costCents: 650 }),
    pocket(5, { kind: 'empty', cardId: null, priceCents: null, costCents: null, colours: [] }),
  ];

  it('counts owned copies at no cost and an unknown price as unknown, never zero', () => {
    expect(summarizePockets(pockets, 7500)).toEqual({
      pockets: 6,
      filled: 5,
      empty: 1,
      ownedCount: 2,
      plannedCount: 3,
      lockedCount: 1,
      purchaseCents: 2500,
      purchaseUnknownCount: 1,
      ownedValueCents: 3200,
      ownedUnknownCount: 1,
      lockedCents: 1850,
      pageValueCents: 5700,
      budgetCents: 7500,
      remainingCents: 5000,
    });
  });

  it('has no remaining amount without a budget and goes negative only past it', () => {
    expect(summarizePockets(pockets, null).remainingCents).toBeNull();
    expect(summarizePockets(pockets, 2000).remainingCents).toBe(-500);
  });

  it('formats cents and market days exactly', () => {
    expect(formatCents(123456)).toBe('$1,234.56');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(-940)).toBe('-$9.40');
    expect(formatDay('2026-12-18')).toBe('Dec 18, 2026');
  });
});
