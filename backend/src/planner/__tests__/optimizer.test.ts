import {
  boundedSelect,
  buildPool,
  cheapestFill,
  exactSelect,
  greedySelect,
  summarize,
  verifySubtotals,
  type PlanOption,
  type SelectContext,
} from '../optimizer';
import { planPage } from '../plan';
import { constraintSchema, type Candidate, type PaletteColour, type PlanBasis } from '../types';

/** Small seeded generator so every "random" case is the same on every run. */
function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const BASIS: PlanBasis = {
  purpose: 'market_mark',
  label: 'Market mark, raw near mint',
  cutoffDay: '2026-12-18',
  pricedAt: '2026-12-18T15:00:00.000Z',
  snapshotId: null,
  policyVersion: 'test',
};

function card(
  n: number,
  opts: Partial<Candidate> & { cents?: number | null; colour?: PaletteColour } = {}
): Candidate {
  return {
    cardId: `c-${String(n).padStart(2, '0')}`,
    game: 'pokemon',
    language: 'en',
    name: opts.name ?? `Card ${n}`,
    character: opts.character ?? `Character ${n}`,
    setId: 'tst',
    setName: 'Test',
    number: String(n),
    numberSort: n,
    rarity: opts.rarity ?? 'Rare Holo',
    treatments: opts.treatments ?? ['holo'],
    colours: [opts.colour ?? 'blue'],
    types: ['Water'],
    image: null,
    priceCents: opts.cents === undefined ? 100 * n : opts.cents,
    quote: null,
    owned: opts.owned ?? [],
  };
}

function option(n: number, value: number, cost: number | null, character = `ch${n}`): PlanOption {
  return {
    candidate: card(n, { character, cents: cost }),
    owned: false,
    lotId: null,
    cost,
    fit: value,
    value,
  };
}

const ctx = (slots: number, budget: number | null, distinct = false): SelectContext => ({
  slots,
  budget,
  distinctCharacters: distinct,
  takenCharacters: new Set(),
});

describe('optimizer: greedy baseline vs bounded search vs exhaustive', () => {
  it('beats greedy on a knapsack trap and matches the exact answer', () => {
    // Greedy takes the single best card and cannot afford the other two.
    const pool = [option(1, 1.0, 900), option(2, 0.9, 500), option(3, 0.9, 500)];
    const c = ctx(2, 1000);
    const greedy = greedySelect(pool, c);
    const exact = exactSelect(pool, c);
    const bounded = boundedSelect(pool, c);
    expect(greedy.options.map((o) => o.candidate.cardId)).toEqual(['c-01']);
    expect(exact.options.map((o) => o.candidate.cardId).sort()).toEqual(['c-02', 'c-03']);
    expect(bounded.objective).toBe(exact.objective);
    expect(bounded.objective).toBeGreaterThan(greedy.objective);
  });

  it('equals the exhaustive optimum on 200 seeded small cases and never loses to greedy', () => {
    const rand = lcg(20261218);
    for (let t = 0; t < 200; t += 1) {
      const n = 4 + Math.floor(rand() * 7); // 4..10 options
      const slots = 1 + Math.floor(rand() * 4);
      const budget = rand() < 0.2 ? null : 200 + Math.floor(rand() * 2000);
      const distinct = rand() < 0.4;
      const pool = Array.from({ length: n }, (_, i) =>
        option(
          i + 1,
          Math.round(rand() * 1000) / 1000,
          rand() < 0.1 ? null : 50 + Math.floor(rand() * 1200),
          `ch${Math.floor(rand() * 4)}`
        )
      ).sort((a, b) => b.value - a.value || (a.candidate.cardId < b.candidate.cardId ? -1 : 1));
      const c = ctx(slots, budget, distinct);
      const exact = exactSelect(pool, c);
      const bounded = boundedSelect(pool, c);
      const greedy = greedySelect(pool, c);
      expect(bounded.complete).toBe(true);
      expect(bounded.objective).toBeCloseTo(exact.objective, 6);
      expect(greedy.objective).toBeLessThanOrEqual(exact.objective + 1e-9);
      // Same rules hold for the bounded answer.
      const spent = bounded.options.reduce((s, o) => s + (o.cost ?? 0), 0);
      if (budget != null) expect(spent).toBeLessThanOrEqual(budget);
      expect(bounded.options.length).toBeLessThanOrEqual(slots);
      if (distinct) {
        const chars = bounded.options.map((o) => o.candidate.character);
        expect(new Set(chars).size).toBe(chars.length);
      }
    }
  });

  it('finds the cheapest fill exactly (checked by brute force)', () => {
    const rand = lcg(7);
    for (let t = 0; t < 60; t += 1) {
      const n = 3 + Math.floor(rand() * 6);
      const slots = 1 + Math.floor(rand() * 3);
      const distinct = rand() < 0.5;
      const pool = Array.from({ length: n }, (_, i) =>
        option(i + 1, 0.5, 10 + Math.floor(rand() * 500), `ch${Math.floor(rand() * 3)}`)
      );
      let best = Number.POSITIVE_INFINITY;
      for (let mask = 0; mask < 1 << n; mask += 1) {
        const picked = pool.filter((_, i) => mask & (1 << i));
        if (picked.length !== slots) continue;
        if (distinct && new Set(picked.map((o) => o.candidate.character)).size !== picked.length)
          continue;
        best = Math.min(
          best,
          picked.reduce((s, o) => s + (o.cost as number), 0)
        );
      }
      const fill = cheapestFill(pool, slots, {
        distinctCharacters: distinct,
        takenCharacters: new Set(),
      });
      if (best === Number.POSITIVE_INFINITY) expect(fill.count).toBeLessThan(slots);
      else expect(fill.cents).toBe(best);
    }
  });
});

describe('planner page', () => {
  const constraints = constraintSchema.parse({
    pockets: 9,
    palette: ['blue', 'dark'],
    budgetCents: 3000,
  });

  it('treats an unknown price as unknown, never as free', () => {
    const pool = buildPool([card(1, { cents: null }), card(2, { cents: 500 })], constraints, {
      costWeight: 0.6,
      costScale: 3000,
      pinnedCardIds: new Set(),
    });
    expect(pool.options.map((o) => o.candidate.cardId)).toEqual(['c-02']);
    expect(pool.excluded).toEqual([{ cardId: 'c-01', name: 'Card 1', reason: 'No price on file' }]);
  });

  it('leaves out a banned card by id, character or full name, owned copies included', () => {
    const cards = [
      card(1, { name: 'Garbodor VMAX', character: 'Garbodor' }),
      card(2, { name: 'Garbodor', character: 'Garbodor' }),
      card(3, { name: 'Vaporeon V', character: 'Vaporeon' }),
      card(4, { name: 'Umbreon', character: 'Umbreon', owned: [{ lotId: 'l-4', available: 1 }] }),
      card(5, { name: 'Gyarados', character: 'Gyarados' }),
    ];
    const pool = (bans: string[]) =>
      buildPool(cards, constraintSchema.parse({ bans }), {
        costWeight: 0.6,
        costScale: 3000,
        pinnedCardIds: new Set(),
      });
    const ids = (bans: string[]) =>
      pool(bans)
        .options.map((o) => o.candidate.cardId)
        .sort();
    expect(ids(['garbodor vmax'])).toEqual(['c-02', 'c-03', 'c-04', 'c-05']);
    expect(ids(['Garbodor'])).toEqual(['c-03', 'c-04', 'c-05']);
    expect(ids(['c-05', 'UMBREON'])).toEqual(['c-01', 'c-02', 'c-03']);
    expect(pool(['Vaporeon V']).excluded).toEqual([
      { cardId: 'c-03', name: 'Vaporeon V', reason: 'Banned' },
    ]);
  });

  it('keeps a One Piece crew as a hard rule, owned copies included', () => {
    const crewCard = (n: number, crews: string[], owned = false): Candidate => ({
      ...card(n, owned ? { owned: [{ lotId: `lot-${n}`, available: 1 }] } : {}),
      game: 'onepiece',
      crews,
    });
    const pool = buildPool(
      [
        crewCard(1, ['Straw Hat Crew']),
        crewCard(2, ['Whitebeard Pirates'], true),
        crewCard(3, ['Supernovas', 'Straw Hat Crew']),
        crewCard(4, []),
      ],
      { ...constraints, game: 'onepiece', crews: ['Straw Hat Crew'] },
      { costWeight: 0.6, costScale: 3000, pinnedCardIds: new Set() }
    );
    expect(pool.options.map((o) => o.candidate.cardId)).toEqual(['c-01', 'c-03']);
  });

  it('uses an owned copy once and recomputes every subtotal from the pockets', () => {
    const owned = card(3, { cents: 1200, owned: [{ lotId: 'lot-1', available: 1 }] });
    const result = planPage({
      constraints: { ...constraints, pockets: 4 },
      candidates: [
        owned,
        card(1, { cents: 100 }),
        card(2, { cents: 200 }),
        card(4, { cents: 400, colour: 'red' }),
      ],
      pinned: [],
      basis: BASIS,
    });
    const ownedPockets = result.pockets.filter((p) => p.kind === 'owned');
    expect(ownedPockets).toHaveLength(1);
    expect(ownedPockets[0]).toMatchObject({ lotId: 'lot-1', costCents: 0, priceCents: 1200 });
    expect(result.pockets.some((p) => p.cardId === 'c-04')).toBe(false); // red is off-palette
    expect(result.subtotals).toMatchObject({
      purchaseCents: 300,
      ownedValueCents: 1200,
      pageValueCents: 1500,
      empty: 1,
    });
    expect(verifySubtotals(result.subtotals, result.pockets)).toEqual([]);
    expect(verifySubtotals({ ...result.subtotals, purchaseCents: 301 }, result.pockets)).toEqual([
      { field: 'purchaseCents', stored: 301, recomputed: 300 },
    ]);
    expect(summarize(result.pockets, 3000).remainingCents).toBe(2700);
    expect(result.explanation.binding).toBe('pool');
  });

  it('keeps locked pockets and refuses to buy past a budget they already exceed', () => {
    const result = planPage({
      constraints: {
        ...constraints,
        budgetCents: 500,
        pins: [{ pocket: 4, cardId: 'c-09', lotId: null }],
      },
      candidates: [card(1, { cents: 100 }), card(2, { cents: 200 })],
      pinned: [card(9, { cents: 900 })],
      basis: BASIS,
    });
    expect(result.pockets[4]).toMatchObject({ cardId: 'c-09', locked: true, costCents: 900 });
    expect(result.subtotals.purchaseCents).toBe(900);
    expect(result.subtotals.remainingCents).toBe(-400);
    expect(result.subtotals.plannedCount).toBe(1);
    expect(result.explanation.binding).toBe('locked_over_budget');
    expect(result.explanation.relaxations[0]).toMatchObject({ kind: 'budget', cents: 900 + 300 });
  });

  it('places cards in number order when asked and is deterministic', () => {
    const input = {
      constraints: { ...constraints, pockets: 4, budgetCents: null, order: 'number' as const },
      candidates: [card(7), card(3), card(5), card(1)],
      pinned: [],
      basis: BASIS,
    };
    const a = planPage(input);
    const b = planPage({ ...input, candidates: [...input.candidates].reverse() });
    expect(a.pockets.map((p) => p.number)).toEqual(['1', '3', '5', '7']);
    expect(b).toEqual(a);
  });
});
