import { describe, expect, it } from 'vitest';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  slotsFromCatalogCards,
  slotsFromPrints,
  summarizeScope,
  type ScopeLot,
} from '../scope/setScope';
import {
  budgetPlan,
  completionPercent,
  completionPerDollar,
  gapGroupOf,
  rarestGaps,
} from '../scope/gaps';
import { slotDisplayName } from '../scope/setView';

// Invented cards and prices. One card per rarity shape, two of them unpriced.
const finishes = (id: string, primary: number | null, reverse?: number | null) => [
  { slotId: `${id}::primary`, role: 'primary' as const, finish: 'normal', price: primary },
  ...(reverse !== undefined
    ? [
        {
          slotId: `${id}::reverse`,
          role: 'reverse' as const,
          finish: 'reverseholofoil',
          price: reverse,
        },
      ]
    : []),
];

const pokemonCards = [
  { id: 'gp-1', rarity: 'Common', finishes: finishes('gp-1', 0.1, 0.25) },
  { id: 'gp-2', rarity: 'Common', finishes: finishes('gp-2', 0.12, 0.3) },
  { id: 'gp-3', rarity: 'Common', finishes: finishes('gp-3', null, null) },
  { id: 'gp-4', rarity: 'Uncommon', finishes: finishes('gp-4', 0.2, 0.4) },
  { id: 'gp-5', rarity: 'Rare Holo', finishes: finishes('gp-5', 3, 4) },
  { id: 'gp-6', rarity: 'Rare Secret', finishes: finishes('gp-6', 120) },
  { id: 'gp-7', rarity: 'Rare Secret', finishes: finishes('gp-7', null) },
];

const pokemon = (scope = NUMBERED_SCOPE, lots: ScopeLot[] = []) =>
  summarizeScope(slotsFromCatalogCards(pokemonCards), lots, scope);

// A One Piece set: OP-number 119 has a base print and three parallels.
const onePiece = (lots: ScopeLot[] = []) =>
  summarizeScope(
    slotsFromPrints([
      {
        id: 'G-1',
        number: 'GP01-001',
        rarity: 'L',
        price: 0.5,
        variant: false,
        sortKey: 'GP01-001',
      },
      {
        id: 'G-2',
        number: 'GP01-002',
        rarity: 'C',
        price: 0.1,
        variant: false,
        sortKey: 'GP01-002',
      },
      {
        id: 'G-119',
        number: 'GP01-119',
        rarity: 'SEC',
        price: 40,
        variant: false,
        sortKey: 'GP01-119',
      },
      {
        id: 'G-119p1',
        number: 'GP01-119',
        rarity: 'SEC',
        price: 90,
        variant: true,
        sortKey: 'GP01-119_p1',
      },
      {
        id: 'G-119p2',
        number: 'GP01-119',
        rarity: 'SEC',
        price: null,
        variant: true,
        sortKey: 'GP01-119_p2',
      },
      {
        id: 'G-119p3',
        number: 'GP01-119',
        rarity: 'SEC',
        price: 600,
        variant: true,
        sortKey: 'GP01-119_p3',
      },
    ]),
    lots,
    MASTER_SCOPE
  );

describe('rarest gaps', () => {
  it('puts the rarities with the fewest slots first and keeps unpriced gaps counted', () => {
    const gaps = rarestGaps(pokemon());
    expect(gaps.map((g) => [g.group, g.required, g.missing.length])).toEqual([
      ['Rare Holo', 1, 1],
      ['Uncommon', 1, 1],
      ['Rare Secret', 2, 2],
      ['Common', 3, 3],
    ]);
    const secret = gaps.find((g) => g.group === 'Rare Secret')!;
    expect(secret.missingCostCents).toBe(12000);
    expect(secret.missingPricedCount).toBe(1);
    expect(secret.missingUnpricedCount).toBe(1);
    expect(secret.missing.map((s) => s.slot.slotId)).toEqual(['gp-6::primary', 'gp-7::primary']);
  });

  it('breaks a tie in slots by the copies already held, and drops groups with no gap', () => {
    const lots: ScopeLot[] = [{ cardId: 'gp-4', finish: 'normal', quantity: 2 }];
    const gaps = rarestGaps(pokemon(NUMBERED_SCOPE, lots));
    expect(gaps.map((g) => g.group)).toEqual(['Rare Holo', 'Rare Secret', 'Common']);
    const withCopies = rarestGaps(
      pokemon(NUMBERED_SCOPE, [{ cardId: 'gp-5', finish: 'normal', quantity: 1 }])
    );
    // Uncommon and Rare Holo both have one slot; the held Rare Holo has no gap left.
    expect(withCopies[0].group).toBe('Uncommon');
  });

  it('files master-set reverse holos and One Piece parallels as their own groups', () => {
    const master = rarestGaps(pokemon(MASTER_SCOPE)).map((g) => g.group);
    expect(master).toContain('Common, reverse holo');
    const op = rarestGaps(onePiece());
    expect(op.map((g) => [g.group, g.required])).toEqual([
      ['C', 1],
      ['L', 1],
      ['SEC', 1],
      ['SEC, parallel', 3],
    ]);
    const parallels = op.find((g) => g.group === 'SEC, parallel')!;
    expect(parallels.missingUnpricedCount).toBe(1);
    expect(parallels.missingCostCents).toBe(69000);
    expect(gapGroupOf(parallels.missing[0])).toBe('SEC, parallel');
  });
});

describe('best completion per dollar', () => {
  it('ranks groups by cost per priced slot and leaves all-unpriced groups unranked', () => {
    const { ranked, unpriced } = completionPerDollar(pokemon());
    expect(ranked.map((r) => [r.group, r.missingPricedCount, r.costCents, r.centsPerSlot])).toEqual(
      [
        ['Common', 2, 22, 11],
        ['Uncommon', 1, 20, 20],
        ['Rare Holo', 1, 300, 300],
        ['Rare Secret', 1, 12000, 12000],
      ]
    );
    // Common: 2 of 7 slots for $0.22 is 2/7*100 points per $0.22.
    expect(ranked[0].pointsPerHundredDollars).toBeCloseTo((2 / 7) * 100 * (10000 / 22), 6);
    expect(ranked[0].missingUnpricedCount).toBe(1);
    expect(unpriced).toEqual([]);
  });

  it('reports a group whose every missing slot is unpriced as unknown, not as free', () => {
    const lots: ScopeLot[] = [{ cardId: 'gp-6', finish: 'normal', quantity: 1 }];
    const { ranked, unpriced } = completionPerDollar(pokemon(NUMBERED_SCOPE, lots));
    expect(ranked.map((r) => r.group)).not.toContain('Rare Secret');
    expect(unpriced).toEqual([{ group: 'Rare Secret', missing: 1 }]);
  });

  it('works on One Piece parallels', () => {
    const { ranked } = completionPerDollar(onePiece());
    expect(ranked.map((r) => [r.group, r.centsPerSlot])).toEqual([
      ['C', 10],
      ['L', 50],
      ['SEC', 4000],
      ['SEC, parallel', 34500],
    ]);
  });
});

describe('budget plan', () => {
  it('buys the cheapest priced missing slots until the next would not fit', () => {
    const plan = budgetPlan(pokemon(), 50);
    expect(plan.slots.map((s) => s.slot.slotId)).toEqual([
      'gp-1::primary',
      'gp-2::primary',
      'gp-4::primary',
    ]);
    expect(plan.spentCents).toBe(42);
    expect(plan.leftCents).toBe(8);
    expect(plan.ownedAfter - plan.ownedBefore).toBe(3);
    expect(plan.unpricedMissing).toBe(2);
    expect(plan.priceyLeft).toBe(2);
    expect(completionPercent(plan.ownedAfter, plan.required)).toBe(42);
  });

  it('never spends on an unpriced slot and buys nothing with no budget', () => {
    expect(budgetPlan(pokemon(), 0).slots).toEqual([]);
    const all = budgetPlan(pokemon(), 1_000_000);
    expect(all.slots).toHaveLength(5);
    expect(all.spentCents).toBe(10 + 12 + 20 + 300 + 12000);
    expect(all.unpricedMissing).toBe(2);
    expect(completionPercent(all.ownedAfter, all.required)).toBe(71);
  });

  it('plans across One Piece prints by their own prices', () => {
    const lots: ScopeLot[] = [{ cardId: 'G-2', finish: null, quantity: 1 }];
    expect(budgetPlan(onePiece(lots), 10_000).slots.map((s) => s.slot.cardId)).toEqual([
      'G-1',
      'G-119',
    ]);
    const plan = budgetPlan(onePiece(lots), 15_000);
    expect(plan.slots.map((s) => s.slot.cardId)).toEqual(['G-1', 'G-119', 'G-119p1']);
    expect(plan.spentCents).toBe(50 + 4000 + 9000);
    expect(plan.leftCents).toBe(1950);
    expect(plan.unpricedMissing).toBe(1);
  });
});

describe('slot names in lists', () => {
  const view = (name: string, tag: string | null) =>
    ({ card: { name }, tag }) as unknown as Parameters<typeof slotDisplayName>[0];

  it('says what sets a print apart once', () => {
    expect(slotDisplayName(view('Gull', null))).toBe('Gull');
    expect(slotDisplayName(view('Gull', 'Reverse holo'))).toBe('Gull (Reverse holo)');
    expect(slotDisplayName(view('Ivankov (Parallel)', 'Parallel'))).toBe('Ivankov (Parallel)');
    expect(slotDisplayName(view('Kuma (Parallel)', 'Parallel p1'))).toBe('Kuma (Parallel p1)');
  });
});
