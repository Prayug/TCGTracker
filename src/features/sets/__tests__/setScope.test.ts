import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  assignLots,
  availableRoles,
  customScope,
  describeScopeSlots,
  dollarsToCents,
  gapsByRarity,
  isVariantPrint,
  matchingFor,
  normalizeFinishKey,
  parseScope,
  progressTimeline,
  scopeToParams,
  slotsFromCatalogCards,
  slotsFromPrints,
  stableBasketHistory,
  summarizeScope,
  type CatalogCardInput,
  type ScopeLot,
  type ScopeSlot,
  type SetScope,
} from '../scope/setScope';
import { FROZEN_EVOLVING_SKIES, frozenEvolvingSkiesCards } from './evolvingSkiesFrozen';

/** A small invented set: three commons with reverse holos, one holo rare with a reverse, one ultra. */
const catalog = (overrides: Record<string, number | null> = {}): CatalogCardInput[] => {
  const price = (slotId: string, fallback: number | null) =>
    slotId in overrides ? overrides[slotId] : fallback;
  const common = (n: number, p: number, r: number): CatalogCardInput => ({
    id: `tst-${n}`,
    rarity: 'Common',
    finishes: [
      {
        slotId: `tst-${n}::primary`,
        role: 'primary',
        finish: 'normal',
        price: price(`tst-${n}::primary`, p),
      },
      {
        slotId: `tst-${n}::reverse`,
        role: 'reverse',
        finish: 'reverseHolofoil',
        price: price(`tst-${n}::reverse`, r),
      },
    ],
  });
  return [
    common(1, 0.1, 0.25),
    common(2, 0.2, 0.35),
    common(3, 0.3, 0.45),
    {
      id: 'tst-4',
      rarity: 'Rare Holo',
      finishes: [
        {
          slotId: 'tst-4::primary',
          role: 'primary',
          finish: 'holofoil',
          price: price('tst-4::primary', 2.5),
        },
        {
          slotId: 'tst-4::reverse',
          role: 'reverse',
          finish: 'reverseHolofoil',
          price: price('tst-4::reverse', 3),
        },
      ],
    },
    {
      id: 'tst-5',
      rarity: 'Rare Ultra',
      finishes: [
        {
          slotId: 'tst-5::primary',
          role: 'primary',
          finish: 'holofoil',
          price: price('tst-5::primary', 40),
        },
      ],
    },
  ];
};

const lot = (
  cardId: string,
  finish: string | null = null,
  quantity = 1,
  acquiredOn?: string
): ScopeLot => ({
  cardId,
  finish,
  quantity,
  acquiredOn,
});

const ALL_SCOPES: SetScope[] = [
  NUMBERED_SCOPE,
  MASTER_SCOPE,
  customScope(['reverse'], null),
  customScope(['primary', 'reverse'], ['Common']),
];

const reconciles = (slots: ScopeSlot[], lots: ScopeLot[]) => {
  for (const scope of ALL_SCOPES) {
    const s = summarizeScope(slots, lots, scope);
    expect(s.owned + s.missing).toBe(s.required);
    expect(s.pricedCount + s.unpricedCount).toBe(s.required);
    expect(s.ownedValueCents + s.missingCostCents).toBe(s.valueCents);
    expect(s.missingPricedCount + s.missingUnpricedCount).toBe(s.missing);
    expect(s.statuses).toHaveLength(s.required);
  }
};

describe('keys and money', () => {
  it('normalises finish keys the catalog, the price feed and imports spell differently', () => {
    expect(normalizeFinishKey('Reverse Holofoil')).toBe('reverseholofoil');
    expect(normalizeFinishKey('reverseHolofoil')).toBe('reverseholofoil');
    expect(normalizeFinishKey('reverse_holo')).toBe('reverseholofoil');
    expect(normalizeFinishKey('1st Edition Holofoil')).toBe('1steditionholofoil');
    expect(normalizeFinishKey('')).toBeNull();
    expect(normalizeFinishKey(undefined)).toBeNull();
  });

  it('treats a missing, zero or negative price as unknown, never as zero cents', () => {
    expect(dollarsToCents(null)).toBeNull();
    expect(dollarsToCents(undefined)).toBeNull();
    expect(dollarsToCents(0)).toBeNull();
    expect(dollarsToCents(-3)).toBeNull();
    expect(dollarsToCents(Number.NaN)).toBeNull();
    expect(dollarsToCents(0.004)).toBeNull();
    expect(dollarsToCents(0.29)).toBe(29);
    expect(dollarsToCents(1.005)).toBe(100);
    expect(dollarsToCents(8028.98)).toBe(802898);
  });
});

describe('zero owned, full price coverage', () => {
  const slots = slotsFromCatalogCards(catalog());

  it('asks for one slot per number in the numbered checklist and every finish in the master set', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(numbered.required).toBe(5);
    expect(master.required).toBe(9);
    expect(describeScopeSlots(master)).toBe('5 numbered cards + 4 reverse holos');
    expect(availableRoles(slots)).toEqual(['primary', 'reverse']);
  });

  it('cost to complete equals value under every scope', () => {
    for (const scope of ALL_SCOPES) {
      const s = summarizeScope(slots, [], scope);
      expect(s.owned).toBe(0);
      expect(s.coveragePct).toBe(100);
      expect(s.costIsComplete).toBe(true);
      expect(s.missingCostCents).toBe(s.valueCents);
    }
    expect(summarizeScope(slots, [], NUMBERED_SCOPE).valueCents).toBe(4310);
    expect(summarizeScope(slots, [], MASTER_SCOPE).valueCents).toBe(4310 + 405);
    expect(summarizeScope(slots, [], customScope(['reverse'], null)).valueCents).toBe(405);
  });
});

describe('partial price coverage', () => {
  const slots = slotsFromCatalogCards(
    catalog({ 'tst-5::primary': null, 'tst-2::reverse': 0, 'tst-3::reverse': null })
  );

  it('keeps unpriced slots in every denominator and out of every sum', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    expect(numbered.required).toBe(5);
    expect(numbered.pricedCount).toBe(4);
    expect(numbered.unpricedCount).toBe(1);
    expect(numbered.coveragePct).toBe(80);
    expect(numbered.valueCents).toBe(310);
    expect(numbered.missingCostCents).toBe(310);
    expect(numbered.missingUnpricedCount).toBe(1);
    expect(numbered.costIsComplete).toBe(false);

    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(master.required).toBe(9);
    expect(master.pricedCount).toBe(6);
    expect(master.unpricedCount).toBe(3);
    expect(master.coveragePct).toBeCloseTo((6 / 9) * 100, 10);
    expect(master.valueCents).toBe(310 + 25 + 300);
  });

  it('an owned slot with no price is owned, and its value stays unknown', () => {
    const numbered = summarizeScope(slots, [lot('tst-5')], NUMBERED_SCOPE);
    expect(numbered.owned).toBe(1);
    expect(numbered.ownedValueCents).toBe(0);
    expect(numbered.ownedUnpricedCount).toBe(1);
    expect(numbered.missingUnpricedCount).toBe(0);
    expect(numbered.costIsComplete).toBe(true);
    expect(numbered.missingCostCents).toBe(310);
  });

  it('reconciles under every scope', () => {
    reconciles(slots, []);
    reconciles(slots, [lot('tst-5'), lot('tst-3', 'reverseHolofoil'), lot('tst-1')]);
  });
});

describe('a variant with no price', () => {
  it('a reverse holo the catalog lists is a required slot even when nothing prices it today', () => {
    const slots = slotsFromCatalogCards(catalog({ 'tst-1::reverse': null }));
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(master.required).toBe(9);
    expect(master.byRole.reverse?.required).toBe(4);
    expect(master.byRole.reverse?.unpricedCount).toBe(1);
    expect(master.missingUnpricedCount).toBe(1);
    expect(master.costIsComplete).toBe(false);
    expect(master.missingCostCents).toBe(master.valueCents);
  });
});

describe('a reverse-only owner', () => {
  const slots = slotsFromCatalogCards(catalog());
  const lots = [lot('tst-1', 'Reverse Holofoil')];

  it('fills the numbered pocket once', () => {
    const numbered = summarizeScope(slots, lots, NUMBERED_SCOPE);
    expect(matchingFor(NUMBERED_SCOPE)).toBe('any-print');
    expect(numbered.owned).toBe(1);
    expect(numbered.missing).toBe(4);
    expect(numbered.ownedValueCents).toBe(10);
    expect(numbered.missingCostCents).toBe(4300);
  });

  it('fills only the reverse pocket of the master set, never the standard one too', () => {
    const master = summarizeScope(slots, lots, MASTER_SCOPE);
    expect(matchingFor(MASTER_SCOPE)).toBe('exact-print');
    expect(master.owned).toBe(1);
    expect(master.byRole.primary?.owned).toBe(0);
    expect(master.byRole.reverse?.owned).toBe(1);
    expect(master.ownedValueCents).toBe(25);
    expect(master.missingCostCents).toBe(4310 + 405 - 25);
    const { copiesBySlot } = assignLots(slots, lots);
    expect([...copiesBySlot.entries()]).toEqual([['tst-1::reverse', 1]]);
  });

  it('a copy of unknown finish fills the standard pocket and leaves the reverse missing', () => {
    const master = summarizeScope(slots, [lot('tst-1')], MASTER_SCOPE);
    expect(master.byRole.primary?.owned).toBe(1);
    expect(master.byRole.reverse?.owned).toBe(0);
  });

  it('a reverse copy of a card with no reverse slot fills that card’s one pocket', () => {
    const master = summarizeScope(slots, [lot('tst-5', 'reverseHolofoil')], MASTER_SCOPE);
    expect(master.owned).toBe(1);
    expect(master.byRole.primary?.owned).toBe(1);
  });
});

describe('duplicate lots', () => {
  const slots = slotsFromCatalogCards(catalog());

  it('two lots of the same finish fill one slot and count as extra copies', () => {
    const lots = [lot('tst-2', 'normal', 1), lot('tst-2', 'normal', 3)];
    const master = summarizeScope(slots, lots, MASTER_SCOPE);
    expect(master.owned).toBe(1);
    expect(master.byRole.reverse?.owned).toBe(0);
    expect(master.duplicateCopies).toBe(3);
    const numbered = summarizeScope(slots, lots, NUMBERED_SCOPE);
    expect(numbered.owned).toBe(1);
    expect(numbered.duplicateCopies).toBe(3);
  });

  it('one lot of each finish fills two master pockets and one numbered pocket', () => {
    const lots = [lot('tst-2', 'normal'), lot('tst-2', 'reverseHolofoil')];
    expect(summarizeScope(slots, lots, MASTER_SCOPE).owned).toBe(2);
    const numbered = summarizeScope(slots, lots, NUMBERED_SCOPE);
    expect(numbered.owned).toBe(1);
    expect(numbered.duplicateCopies).toBe(1);
  });

  it('ignores empty lots and counts lots from other sets as unmatched', () => {
    const s = summarizeScope(slots, [lot('tst-1', null, 0), lot('other-9')], MASTER_SCOPE);
    expect(s.owned).toBe(0);
    expect(s.unmatchedLots).toBe(1);
  });
});

describe('custom scope', () => {
  const slots = slotsFromCatalogCards(catalog());

  it('reverse holos only', () => {
    const s = summarizeScope(
      slots,
      [lot('tst-1'), lot('tst-2', 'reverseHolofoil')],
      customScope(['reverse'], null)
    );
    expect(s.required).toBe(4);
    expect(s.owned).toBe(1);
    expect(s.valueCents).toBe(405);
    expect(s.missingCostCents).toBe(405 - 35);
  });

  it('a rarity filter narrows the required slots', () => {
    const s = summarizeScope(slots, [], customScope(['primary'], ['Common']));
    expect(s.required).toBe(3);
    expect(s.valueCents).toBe(60);
    expect(matchingFor(s.scope)).toBe('any-print');
  });

  it('round-trips through URL parameters', () => {
    for (const scope of ALL_SCOPES) {
      const params = scopeToParams(scope);
      expect(parseScope((k) => params[k] ?? null)).toEqual(scope);
    }
    expect(scopeToParams(NUMBERED_SCOPE)).toEqual({});
    expect(scopeToParams(customScope(['reverse', 'primary'], ['Rare Holo', 'Common']))).toEqual({
      scope: 'custom',
      parts: 'primary,reverse',
      rarity: 'Common~Rare Holo',
    });
    expect(parseScope(() => 'nonsense')).toEqual(NUMBERED_SCOPE);
    expect(parseScope((k) => (k === 'scope' ? 'custom' : null))).toEqual(
      customScope(['primary'], null)
    );
  });
});

describe('a One Piece set with parallels', () => {
  const prints = [
    {
      id: 'OP-91::OP91-001::Captain',
      number: 'OP91-001',
      rarity: 'L',
      price: 1.5,
      variant: false,
      sortKey: 'OP91-001',
    },
    {
      id: 'OP-91::OP91-001_p1::Captain (Parallel)',
      number: 'OP91-001',
      rarity: 'L',
      price: 60,
      variant: true,
      sortKey: 'OP91-001_p1',
    },
    {
      id: 'OP-91::OP91-002::Navigator',
      number: 'OP91-002',
      rarity: 'SR',
      price: 4,
      variant: false,
      sortKey: 'OP91-002',
    },
    {
      id: 'OP-91::OP91-002_p1::Navigator (Parallel)',
      number: 'OP91-002',
      rarity: 'SR',
      price: 25,
      variant: true,
      sortKey: 'OP91-002_p1',
    },
    {
      id: 'OP-91::OP91-002_p2::Navigator (Manga)',
      number: 'OP91-002',
      rarity: 'SR',
      price: null,
      variant: true,
      sortKey: 'OP91-002_p2',
    },
    {
      id: 'OP-91::OP91-003::Cook',
      number: 'OP91-003',
      rarity: 'C',
      price: 0.1,
      variant: false,
      sortKey: 'OP91-003',
    },
    {
      id: 'OP-91::OP91-004_p1::Sniper (Parallel)',
      number: 'OP91-004',
      rarity: 'R',
      price: 9,
      variant: true,
      sortKey: 'OP91-004_p1',
    },
  ];
  const slots = slotsFromPrints(prints);

  it('gives every number one pocket and every other print a parallel slot', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(numbered.required).toBe(4);
    expect(numbered.valueCents).toBe(150 + 400 + 10 + 900);
    expect(master.required).toBe(7);
    expect(master.byRole.parallel?.required).toBe(3);
    expect(master.byRole.parallel?.unpricedCount).toBe(1);
    expect(describeScopeSlots(master)).toBe('4 numbered cards + 3 parallels');
    expect(master.missingCostCents).toBe(master.valueCents);
    expect(master.costIsComplete).toBe(false);
  });

  it('a parallel-only owner fills the number once and only its own print in the master set', () => {
    const lots = [lot('OP-91::OP91-001_p1::Captain (Parallel)')];
    expect(summarizeScope(slots, lots, NUMBERED_SCOPE).owned).toBe(1);
    const master = summarizeScope(slots, lots, MASTER_SCOPE);
    expect(master.owned).toBe(1);
    expect(master.byRole.primary?.owned).toBe(0);
    expect(master.byRole.parallel?.owned).toBe(1);
    expect(master.ownedValueCents).toBe(6000);
    reconciles(slots, lots);
  });
});

describe('Evolving Skies frozen figures (regression only)', () => {
  const slots = slotsFromCatalogCards(
    frozenEvolvingSkiesCards().map((c) => ({
      id: c.id,
      rarity: c.rarity,
      finishes: [
        {
          slotId: `${c.id}::primary`,
          role: 'primary' as const,
          finish: 'normal',
          price: c.marketPrice,
        },
        ...(c.reverseMarketPrice > 0
          ? [
              {
                slotId: `${c.id}::reverse`,
                role: 'reverse' as const,
                finish: 'reverseHolofoil',
                price: c.reverseMarketPrice,
              },
            ]
          : []),
      ],
    }))
  );

  it('the $43.99 gap was a master-set value shown beside a numbered-checklist cost', () => {
    const numbered = summarizeScope(slots, [], NUMBERED_SCOPE);
    const master = summarizeScope(slots, [], MASTER_SCOPE);
    expect(numbered.required).toBe(237);
    expect(numbered.valueCents).toBe(FROZEN_EVOLVING_SKIES.primaryCents);
    expect(master.required).toBe(237 + 132);
    expect(master.valueCents).toBe(FROZEN_EVOLVING_SKIES.masterCents);
    expect(master.valueCents - numbered.missingCostCents).toBe(4399);
    // Same scope on both sides: no gap.
    expect(numbered.missingCostCents).toBe(numbered.valueCents);
    expect(master.missingCostCents).toBe(master.valueCents);
    expect(master.byRole.reverse?.valueCents).toBe(FROZEN_EVOLVING_SKIES.reverseCents);
  });
});

describe('stable-basket history', () => {
  const slots = slotsFromCatalogCards(catalog());
  const basket = slots.filter((s) => s.role === 'primary');
  const obs = (slotId: string, date: string, cents: number) => ({
    slotId,
    date,
    priceCents: cents,
  });

  it('sums the same slots at every point and carries a price until the next observation', () => {
    const h = stableBasketHistory(
      basket,
      [
        obs('tst-1::primary', '2026-12-01', 10),
        obs('tst-2::primary', '2026-12-01', 20),
        obs('tst-3::primary', '2026-12-01', 30),
        obs('tst-4::primary', '2026-12-01', 250),
        obs('tst-5::primary', '2026-12-01', 4000),
        obs('tst-5::primary', '2026-12-03', 4100),
        obs('tst-1::primary', '2026-12-05', 15),
        obs('tst-1::reverse', '2026-12-05', 999),
      ],
      1
    );
    expect(h.points).toEqual([
      { date: '2026-12-01', valueCents: 4310 },
      { date: '2026-12-03', valueCents: 4410 },
      { date: '2026-12-05', valueCents: 4415 },
    ]);
    expect(h.stableCount).toBe(5);
    expect(h.slotCoveragePct).toBe(100);
    expect(h.valueCoveragePct).toBe(100);
    expect(h.meetsCoverageRule).toBe(true);
  });

  it('starts once enough of the basket is priced and leaves late slots out of every point', () => {
    const h = stableBasketHistory(
      basket,
      [
        obs('tst-1::primary', '2026-12-01', 10),
        obs('tst-2::primary', '2026-12-02', 20),
        obs('tst-3::primary', '2026-12-02', 30),
        obs('tst-4::primary', '2026-12-03', 250),
        obs('tst-1::primary', '2026-12-04', 12),
        obs('tst-5::primary', '2026-12-06', 4000),
        obs('tst-4::primary', '2026-12-07', 260),
      ],
      0.8
    );
    expect(h.startDate).toBe('2026-12-03');
    expect(h.points).toEqual([
      { date: '2026-12-03', valueCents: 310 },
      { date: '2026-12-04', valueCents: 312 },
      { date: '2026-12-07', valueCents: 322 },
    ]);
    expect(h.stableCount).toBe(4);
    expect(h.excludedLateStart).toBe(1);
    expect(h.slotCoveragePct).toBe(80);
    // The late slot is the $40 card: by value the stable basket is a small share.
    expect(h.valueCoveragePct).toBeCloseTo((310 / 4310) * 100, 6);
    expect(h.meetsCoverageRule).toBe(false);
  });

  it('returns no points when too little of the basket was ever priced', () => {
    const h = stableBasketHistory(basket, [obs('tst-1::primary', '2026-12-01', 10)]);
    expect(h.points).toEqual([]);
    expect(h.meetsCoverageRule).toBe(false);
    expect(h.excludedNoHistory).toBe(4);
    expect(h.observedCount).toBe(1);
    expect(stableBasketHistory([], []).meetsCoverageRule).toBe(false);
  });
});

describe('progress as holdings changed', () => {
  const slots = slotsFromCatalogCards(catalog());

  it('steps by purchase date and keeps undated lots as the baseline', () => {
    const lots = [
      lot('tst-1'),
      lot('tst-2', null, 1, '2026-03-02'),
      lot('tst-2', 'reverseHolofoil', 1, '2026-03-02T10:00:00Z'),
      lot('tst-2', null, 1, '2026-04-01'),
      lot('tst-4', 'holofoil', 1, '2026-05-09'),
    ];
    expect(progressTimeline(slots, lots, MASTER_SCOPE)).toEqual({
      undatedOwned: 1,
      points: [
        { date: '2026-03-02', owned: 3, required: 9 },
        { date: '2026-05-09', owned: 4, required: 9 },
      ],
    });
    expect(progressTimeline(slots, lots, NUMBERED_SCOPE).points).toEqual([
      { date: '2026-03-02', owned: 2, required: 5 },
      { date: '2026-05-09', owned: 3, required: 5 },
    ]);
  });
});

describe('gaps by rarity', () => {
  it('splits the missing slots of a scope by rarity, scarcest rarity first, unpriced kept apart', () => {
    const slots = slotsFromCatalogCards(catalog({ 'tst-3::reverse': null }));
    const lots = [lot('tst-1', 'normal'), lot('tst-4', 'holofoil')];
    const master = summarizeScope(slots, lots, MASTER_SCOPE);
    const gaps = gapsByRarity(master);
    expect(gaps.map((g) => g.rarity)).toEqual(['Rare Ultra', 'Rare Holo', 'Common']);

    const [ultra, holo, common] = gaps;
    expect(ultra).toMatchObject({ required: 1, missing: 1, missingCostCents: 4000 });
    expect(holo).toMatchObject({ required: 2, owned: 1, missing: 1, missingCostCents: 300 });
    expect(common).toMatchObject({
      required: 6,
      owned: 1,
      missing: 5,
      missingPricedCount: 4,
      missingUnpricedCount: 1,
      missingCostCents: 25 + 20 + 35 + 30,
    });
    // The rows are the scope, cut another way: they add back up to it.
    expect(gaps.reduce((n, g) => n + g.missing, 0)).toBe(master.missing);
    expect(gaps.reduce((n, g) => n + g.missingCostCents, 0)).toBe(master.missingCostCents);
  });

  it('leaves out a rarity with nothing missing', () => {
    const slots = slotsFromCatalogCards(catalog());
    const numbered = summarizeScope(slots, [lot('tst-5')], NUMBERED_SCOPE);
    expect(gapsByRarity(numbered).map((g) => g.rarity)).toEqual(['Rare Holo', 'Common']);
  });
});

describe('variant prints', () => {
  it('reads a parallel from its image id, and from its name when there is no image id', () => {
    expect(isVariantPrint({ number: 'OP91-001', imageId: 'OP91-001' })).toBe(false);
    expect(isVariantPrint({ number: 'OP91-001', imageId: 'OP91-001_p1' })).toBe(true);
    expect(isVariantPrint({ number: 'OP91-067', name: 'Deckhand (067)' })).toBe(false);
    expect(isVariantPrint({ number: 'OP91-067', name: 'Deckhand (067) (Parallel)' })).toBe(true);
    expect(isVariantPrint({ name: 'Deckhand' })).toBe(false);
  });
});

describe('one module, two homes', () => {
  it('the backend copy is byte-identical to the frontend copy', () => {
    const here = readFileSync(
      resolve(process.cwd(), 'src/features/sets/scope/setScope.ts'),
      'utf8'
    );
    const there = readFileSync(resolve(process.cwd(), 'backend/src/services/setScope.ts'), 'utf8');
    expect(there).toBe(here);
  });
});
