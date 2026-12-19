import { describe, expect, it } from 'vitest';
import type { MoversResult, TopMoverEntry } from '../../../services/moversApi';
import {
  beginVisit,
  centsByPrint,
  chooseFeature,
  compareVisits,
  forKey,
  lastVisitKey,
  printKey,
  quoteIsForFinish,
  rankingFor,
  selectFeatured,
  targetsReached,
  uniquePrints,
  visitBaselineKey,
  type BatchAnswer,
  type KeyValueStore,
  type TargetWatch,
  type VisitSnapshot,
} from '../homeModel';

const entry = (over: Partial<TopMoverEntry>): TopMoverEntry => ({
  productName: 'Umbreon VMAX',
  currentPrice: 100,
  previousPrice: 90,
  changePercent: 11.1,
  uniqueIdentifier: null,
  subTypeName: 'Holofoil',
  groupName: 'Evolving Skies',
  imageSmall: null,
  imageLarge: null,
  cardId: 'swsh7-215',
  setId: 'swsh7',
  setName: 'Evolving Skies',
  cardNumber: '215',
  rarity: null,
  tcgplayerProductId: null,
  tcgplayerPrices: null,
  productId: 1,
  ...over,
});

describe('selectFeatured', () => {
  const ranking = [
    entry({ uniqueIdentifier: 'a', cardId: 'a', currentPrice: 6, previousPrice: 3 }), // +$3, +100%
    entry({ uniqueIdentifier: 'b', cardId: 'b', currentPrice: 1482, previousPrice: 1096.73 }), // +$385.27
    entry({ uniqueIdentifier: 'c', cardId: 'c', currentPrice: 400, previousPrice: 800 }), // -$400
    entry({ uniqueIdentifier: 'd', cardId: null, currentPrice: 9000, previousPrice: 1 }), // sealed: no card id
    entry({ uniqueIdentifier: 'e', cardId: 'e', currentPrice: 4.5, previousPrice: 1 }), // under the floor
    entry({
      uniqueIdentifier: 'f',
      cardId: 'f',
      grader: 'PSA',
      currentPrice: 9000,
      previousPrice: 10,
    }),
  ];

  it('features the largest dollar move either way, not the largest percent', () => {
    const pick = selectFeatured(ranking)!;
    expect(pick.entry.cardId).toBe('c');
    expect(pick.changeCents).toBe(-40000);
    expect(pick.pct).toBeCloseTo(-50);
  });

  it('gives the same print in any input order (stable on refresh)', () => {
    const reversed = selectFeatured([...ranking].reverse())!;
    expect(reversed.entry.cardId).toBe('c');
    const tieA = entry({ uniqueIdentifier: 'm', cardId: 'm', currentPrice: 20, previousPrice: 10 });
    const tieB = entry({ uniqueIdentifier: 'k', cardId: 'k', currentPrice: 30, previousPrice: 40 });
    expect(selectFeatured([tieA, tieB])!.entry.cardId).toBe('k');
    expect(selectFeatured([tieB, tieA])!.entry.cardId).toBe('k');
  });

  it('measures in cents, so float noise never decides', () => {
    const pick = selectFeatured([
      entry({ uniqueIdentifier: 'x', currentPrice: 1482, previousPrice: 1096.73 }),
    ])!;
    expect(pick.changeCents).toBe(38527);
  });

  it('returns null when nothing qualifies, instead of inventing a move', () => {
    expect(selectFeatured([])).toBeNull();
    expect(
      selectFeatured([entry({ currentPrice: 50, previousPrice: 50 }), entry({ previousPrice: 0 })])
    ).toBeNull();
  });
});

describe('chooseFeature', () => {
  const big = entry({
    uniqueIdentifier: 'big',
    cardId: 'big',
    currentPrice: 400,
    previousPrice: 800,
  });
  const small = entry({
    uniqueIdentifier: 'small',
    cardId: 'small',
    currentPrice: 20,
    previousPrice: 10,
  });
  const base = {
    pick: null,
    lotIds: ['lot-1', 'lot-2'],
    topLotId: 'lot-1',
    ranking: [small, big],
    rankingLoading: false,
  };

  it('features the largest move, and the same one on every refresh', () => {
    const a = chooseFeature(base);
    const b = chooseFeature({ ...base, ranking: [big, small] });
    expect(a).toEqual({ kind: 'featured', move: expect.objectContaining({ changeCents: -40000 }) });
    expect(b).toEqual(a);
  });

  it('keeps what the visitor picked while it still exists, then falls back', () => {
    expect(chooseFeature({ ...base, pick: 'lot:lot-2' })).toEqual({
      kind: 'picked-lot',
      lotId: 'lot-2',
    });
    expect(chooseFeature({ ...base, pick: 'move:small' })).toEqual({
      kind: 'picked-move',
      entry: small,
    });
    // A sold lot or a print that left the ranking is not featured from a stale pick.
    expect(chooseFeature({ ...base, pick: 'lot:sold' })?.kind).toBe('featured');
    expect(chooseFeature({ ...base, pick: 'move:gone' })?.kind).toBe('featured');
  });

  it('features nothing while the first answer is on its way, so a normal load never swaps prints', () => {
    expect(chooseFeature({ ...base, ranking: [], rankingLoading: true })).toBeNull();
  });

  it('features the top holding only once the ranking is late or missing', () => {
    expect(chooseFeature({ ...base, ranking: [] })).toEqual({
      kind: 'top-holding',
      lotId: 'lot-1',
    });
    expect(chooseFeature({ ...base, ranking: [], topLotId: null })).toBeNull();
  });

  it('never features the other game’s ranking after a switch', () => {
    const late: MoversResult = {
      data: { date: '2026-12-18', days: 7, game: 'pokemon', gainers: [big], losers: [] },
      origin: 'live',
      fetchedAt: 0,
      failure: null,
      computing: false,
      retryAfterMs: null,
    };
    const choice = chooseFeature({
      ...base,
      lotIds: [],
      topLotId: null,
      ranking: rankingFor('onepiece', late),
    });
    expect(choice).toBeNull();
  });
});

describe('game switch', () => {
  const result = (game: string | undefined): MoversResult => ({
    data: {
      date: '2026-12-18',
      days: 7,
      game,
      gainers: [entry({ uniqueIdentifier: 'p', cardId: 'p' })],
      losers: [],
    },
    origin: 'live',
    fetchedAt: 0,
    failure: null,
    computing: false,
    retryAfterMs: null,
  });

  it('never features a ranking answered for the other game', () => {
    expect(rankingFor('onepiece', result('pokemon'))).toEqual([]);
    expect(rankingFor('pokemon', result('pokemon'))).toHaveLength(1);
    expect(rankingFor('pokemon', null)).toEqual([]);
  });

  it('reads a late answer for an earlier key as not loaded', () => {
    const late = { key: 'pokemon:swsh7-215', value: { price: 1482 } };
    expect(forKey(late, 'onepiece:OP05-119')).toBeUndefined();
    expect(forKey(late, 'pokemon:swsh7-215')).toEqual({ price: 1482 });
    expect(forKey(null, 'pokemon:swsh7-215')).toBeUndefined();
  });
});

describe('compareVisits', () => {
  const snap = (at: string, holdings: VisitSnapshot['holdings']): VisitSnapshot => ({
    at,
    game: 'pokemon',
    holdings,
  });
  const lot = (lotId: string, quantity: number, unitCents: number | null, name = lotId) => ({
    lotId,
    cardId: `card-${lotId}`,
    name,
    quantity,
    unitCents,
  });

  it('keeps market movement apart from purchases and sales', () => {
    const prev = snap('2026-12-10T09:00:00.000Z', [
      lot('umbreon', 1, 100000, 'Umbreon VMAX'),
      lot('pikachu', 3, 2000),
      lot('sold', 1, 5000),
    ]);
    const now = snap('2026-12-18T09:00:00.000Z', [
      lot('umbreon', 1, 148200, 'Umbreon VMAX'), // +$482 market
      lot('pikachu', 2, 2500), // one sold, two held: +$10 market
      lot('bought', 2, 3000), // purchase, not market change
    ]);
    const change = compareVisits(prev, now);
    expect(change.since).toBe('2026-12-10T09:00:00.000Z');
    expect(change.marketChangeCents).toBe(48200 + 1000);
    expect(change.pricedLots).toBe(2);
    expect(change.addedCopies).toBe(2);
    expect(change.addedValueCents).toBe(6000);
    expect(change.removedCopies).toBe(2); // one pikachu and the sold lot
    expect(change.contributor).toEqual({
      lotId: 'umbreon',
      cardId: 'card-umbreon',
      name: 'Umbreon VMAX',
      quantity: 1,
      changeCents: 48200,
    });
  });

  it('leaves unknown prices out of the change and counts them, never as zero', () => {
    const prev = snap('2026-12-10T09:00:00.000Z', [lot('a', 1, null), lot('b', 1, 1000)]);
    const now = snap('2026-12-18T09:00:00.000Z', [
      lot('a', 1, 90000),
      lot('b', 1, null),
      lot('new', 1, null),
    ]);
    const change = compareVisits(prev, now);
    expect(change.marketChangeCents).toBe(0);
    expect(change.pricedLots).toBe(0);
    expect(change.unknownLots).toBe(2);
    expect(change.addedValueCents).toBeNull();
    expect(change.addedUnpriced).toBe(1);
    expect(change.contributor).toBeNull();
  });

  it('names a falling contributor when it moved most', () => {
    const prev = snap('2026-12-10T09:00:00.000Z', [lot('up', 1, 1000), lot('down', 2, 5000)]);
    const now = snap('2026-12-18T09:00:00.000Z', [lot('up', 1, 1500), lot('down', 2, 4000)]);
    const change = compareVisits(prev, now);
    expect(change.marketChangeCents).toBe(500 - 2000);
    expect(change.contributor?.lotId).toBe('down');
    expect(change.contributor?.changeCents).toBe(-2000);
  });
});

describe('beginVisit', () => {
  const store = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return {
      data,
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
    };
  };
  const snap = (at: string, unitCents: number): VisitSnapshot => ({
    at,
    game: 'pokemon',
    holdings: [{ lotId: 'a', cardId: 'a', name: 'A', quantity: 1, unitCents }],
  });

  it('has no baseline on the first visit, then compares with the stored one', () => {
    const local = store();
    expect(beginVisit(local, store(), snap('2026-12-10T09:00:00.000Z', 100))).toBeNull();
    const baseline = beginVisit(local, store(), snap('2026-12-18T09:00:00.000Z', 200));
    expect(baseline?.at).toBe('2026-12-10T09:00:00.000Z');
  });

  it('keeps the same baseline for a refresh in the same session', () => {
    const local = store();
    const session = store();
    beginVisit(local, store(), snap('2026-12-10T09:00:00.000Z', 100));
    const first = beginVisit(local, session, snap('2026-12-18T09:00:00.000Z', 200));
    const refresh = beginVisit(local, session, snap('2026-12-18T09:05:00.000Z', 210));
    expect(first?.at).toBe('2026-12-10T09:00:00.000Z');
    expect(refresh?.at).toBe('2026-12-10T09:00:00.000Z');
    expect(JSON.parse(local.data.get(lastVisitKey('pokemon'))!).at).toBe(
      '2026-12-18T09:05:00.000Z'
    );
  });

  it('ignores a damaged or other-game record', () => {
    const local = store();
    local.setItem(lastVisitKey('pokemon'), '{not json');
    expect(beginVisit(local, store(), snap('2026-12-18T09:00:00.000Z', 1))).toBeNull();
    const other = store();
    other.setItem(
      lastVisitKey('pokemon'),
      JSON.stringify({ ...snap('2026-12-01', 1), game: 'onepiece' })
    );
    const session = store();
    expect(beginVisit(other, session, snap('2026-12-18T09:00:00.000Z', 1))).toBeNull();
    expect(session.data.get(visitBaselineKey('pokemon'))).toBe('null');
  });
});

describe('quoteIsForFinish', () => {
  const first = { finish: 'holofoil', printing: { edition: 'first_edition' } };
  const unlimited = { finish: 'holofoil', printing: { edition: 'unlimited' } };

  it('accepts a first edition quote for a first edition mover (edition is named apart)', () => {
    // The mover says "1st Edition Holofoil"; the quote says finish holofoil, edition first_edition.
    expect(quoteIsForFinish(first, '1stEditionHolofoil')).toBe(true);
  });

  it('refuses a quote for another edition or finish of the same card', () => {
    expect(quoteIsForFinish(unlimited, '1stEditionHolofoil')).toBe(false);
    expect(quoteIsForFinish(first, 'holofoil')).toBe(false);
    expect(quoteIsForFinish(first, 'unlimitedHolofoil')).toBe(false);
    expect(quoteIsForFinish({ finish: 'holofoil' }, 'reverseHolofoil')).toBe(false);
  });

  it('matches spelling variants of the same finish and accepts the default when none is asked', () => {
    expect(quoteIsForFinish(unlimited, 'unlimitedHolofoil')).toBe(true);
    expect(quoteIsForFinish(unlimited, 'holofoil')).toBe(true);
    expect(quoteIsForFinish({ finish: 'reverseholofoil' }, 'reverseHolofoil')).toBe(true);
    expect(quoteIsForFinish(first, null)).toBe(true);
  });
});

describe("today's prices for holdings", () => {
  const answer = (over: Partial<BatchAnswer>): BatchAnswer => ({
    cardId: 'swsh7-215',
    found: true,
    quote: { price: 1096.73, finishDefaulted: false },
    ...over,
  });

  it('converts to integer cents without float noise', () => {
    const asked = [{ cardId: 'swsh7-215', finish: 'holofoil' }];
    expect(centsByPrint(asked, [answer({})]).get('swsh7-215|holofoil')).toBe(109673);
  });

  it('reads unpriced, missing, ambiguous, misaligned and defaulted-finish answers as unknown, never 0', () => {
    const asked = [
      { cardId: 'swsh7-152', finish: null },
      { cardId: 'gone', finish: null },
      { cardId: 'OP05-119', finish: null },
      { cardId: 'swsh7-95', finish: null },
      { cardId: 'base1-4', finish: '1stEditionHolofoil' },
      { cardId: 'base1-2', finish: null },
    ];
    const cents = centsByPrint(asked, [
      answer({ cardId: 'swsh7-152', quote: { price: null } }),
      answer({ cardId: 'gone', found: false, quote: undefined }),
      answer({ cardId: 'OP05-119', ambiguous: true }),
      answer({ cardId: 'swsh7-94' }), // an answer for another card is not this card's price
      answer({ cardId: 'base1-4', quote: { price: 486, finishDefaulted: true } }),
      answer({ cardId: 'base1-2', quote: { price: 0 } }),
    ]);
    for (const p of asked) expect(cents.get(printKey(p))).toBeNull();
    expect(centsByPrint([{ cardId: 'x', finish: null }], []).get('x|')).toBeNull();
  });

  it('accepts the default finish when the holding records none', () => {
    const asked = [{ cardId: 'swsh7-215', finish: null }];
    const cents = centsByPrint(asked, [answer({ quote: { price: 1482, finishDefaulted: true } })]);
    expect(cents.get('swsh7-215|')).toBe(148200);
  });

  it('asks for each print once, in the same order whatever order the holdings are in', () => {
    const a = { cardId: 'b', finish: 'holofoil' };
    const b = { cardId: 'a', finish: null };
    expect(uniquePrints([a, b, a])).toEqual([b, a]);
    expect(uniquePrints([b, a])).toEqual(uniquePrints([a, b]));
  });
});

describe('targetsReached', () => {
  const watch = (id: string, targetCents: number): TargetWatch => ({
    id,
    cardId: id,
    finish: null,
    name: id,
    targetCents,
  });

  it('counts a price exactly at the target, not one cent over, and never an unknown price', () => {
    const prices = new Map<string, number | null>([
      ['at|', 5000],
      ['over|', 5001],
      ['unknown|', null],
    ]);
    const reached = targetsReached(
      [watch('at', 5000), watch('over', 5000), watch('unknown', 5000), watch('absent', 5000)],
      prices
    );
    expect(reached.map((r) => r.id)).toEqual(['at']);
    expect(reached[0].priceCents).toBe(5000);
  });

  it('puts the print furthest under its target first, ties by id', () => {
    const prices = new Map<string, number | null>([
      ['a|', 900],
      ['b|', 500],
      ['c|', 500],
    ]);
    const order = targetsReached([watch('c', 1000), watch('a', 1000), watch('b', 1000)], prices);
    expect(order.map((r) => r.id)).toEqual(['b', 'c', 'a']);
  });
});
