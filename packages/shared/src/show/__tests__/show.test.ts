import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHOW_SETTINGS,
  allocateBundle,
  analyzeStack,
  budgetAfter,
  buildSellerOffer,
  compareCashAndTrade,
  mainReasonToWalkAway,
  maxOfferForStack,
  referenceFromQuote,
  splitAcrossCopies,
  summarizeDay,
  unexpectedSellerKeys,
  type ShowSettings,
  type ShowStackItem,
} from '../index';
import { DEFAULT_COST_ASSUMPTIONS, NO_SALE_COSTS, netSale } from '../../cost';
import { resolveQuote } from '../../pricing';
import { identityFor, observation, request } from '../../pricing/__tests__/support';

function item(
  itemId: string,
  unitCents: number | null,
  extra: Partial<ShowStackItem> = {}
): ShowStackItem {
  return {
    itemId,
    game: 'pokemon',
    cardId: `card-${itemId}`,
    cardName: `Card ${itemId}`,
    variant: 'holofoil',
    condition: 'Near Mint',
    quantity: 1,
    askCents: null,
    reference: {
      unitCents,
      receipt:
        unitCents == null
          ? null
          : {
              traceRef: `trace-${itemId}`,
              purpose: 'market_mark',
              line: 'receipt line',
              day: '2026-12-17',
              stale: false,
            },
      unknownReason: unitCents == null ? 'No price is known.' : null,
    },
    unknownTreatment: null,
    ...extra,
  };
}

const collecting: ShowSettings = { ...DEFAULT_SHOW_SETTINGS, collectingCeilingPpm: 1_000_000 };

describe('bundle allocation', () => {
  it('runs the acceptance story: $300 budget, $60 and $40 references, an unknown, a $90 bundle', () => {
    const lines = [
      { itemId: 'a', quantity: 1, weightUnitCents: 6_000 },
      { itemId: 'b', quantity: 1, weightUnitCents: 4_000 },
      { itemId: 'c', quantity: 1, weightUnitCents: null },
    ];

    // The unknown is not given a zero or a share: the allocation is refused.
    const refused = allocateBundle(9_000, lines);
    expect(refused.status).toBe('needs-choice');
    expect(refused.status === 'needs-choice' && refused.missingItemIds).toEqual(['c']);

    const chosen = allocateBundle(9_000, [
      lines[0],
      lines[1],
      { ...lines[2], choice: { kind: 'manual', totalCents: 1_000 } },
    ]);
    expect(chosen.status).toBe('ok');
    if (chosen.status !== 'ok') return;
    expect(chosen.lines.map((line) => line.totalCents)).toEqual([4_800, 3_200, 1_000]);
    expect(chosen.lines.map((line) => line.basis)).toEqual([
      'reference-weight',
      'reference-weight',
      'manual',
    ]);
    expect(chosen.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(9_000);
    expect(budgetAfter(30_000, 9_000)).toEqual({
      budgetCents: 30_000,
      spentCents: 9_000,
      leftCents: 21_000,
      overCents: 0,
    });
  });

  it('gives leftover cents to the largest remainders, earliest line first on ties', () => {
    const even = allocateBundle(100, [
      { itemId: 'a', quantity: 1, weightUnitCents: 1 },
      { itemId: 'b', quantity: 1, weightUnitCents: 1 },
      { itemId: 'c', quantity: 1, weightUnitCents: 1 },
    ]);
    expect(even.status === 'ok' && even.lines.map((line) => line.totalCents)).toEqual([34, 33, 33]);

    const uneven = allocateBundle(1_000, [
      { itemId: 'a', quantity: 1, weightUnitCents: 100 },
      { itemId: 'b', quantity: 1, weightUnitCents: 200 },
      { itemId: 'c', quantity: 1, weightUnitCents: 400 },
    ]);
    // 142.86, 285.71, 571.43 floor to 998: the two spare cents go to the largest remainders (a, then b).
    expect(uneven.status === 'ok' && uneven.lines.map((line) => line.totalCents)).toEqual([
      143, 286, 571,
    ]);
  });

  it('splits a line into lots whose per-copy costs sum to the line exactly', () => {
    expect(splitAcrossCopies(100, 3)).toEqual([
      { quantity: 1, unitCents: 34 },
      { quantity: 2, unitCents: 33 },
    ]);
    expect(splitAcrossCopies(90, 3)).toEqual([{ quantity: 3, unitCents: 30 }]);
    const result = allocateBundle(1_001, [
      { itemId: 'a', quantity: 3, weightUnitCents: 500 },
      { itemId: 'b', quantity: 2, weightUnitCents: 250 },
    ]);
    if (result.status !== 'ok') throw new Error('expected an allocation');
    for (const line of result.lines) {
      expect(line.lots.reduce((sum, lot) => sum + lot.unitCents * lot.quantity, 0)).toBe(
        line.totalCents
      );
      expect(line.lots.reduce((sum, lot) => sum + lot.quantity, 0)).toBe(line.quantity);
    }
    expect(result.lines.reduce((sum, line) => sum + line.totalCents, 0)).toBe(1_001);
  });

  it('supports an own weight, an equal share and an explicit free card', () => {
    const own = allocateBundle(9_000, [
      { itemId: 'a', quantity: 1, weightUnitCents: 6_000 },
      {
        itemId: 'c',
        quantity: 1,
        weightUnitCents: null,
        choice: { kind: 'own-weight', unitCents: 3_000 },
      },
    ]);
    expect(own.status === 'ok' && own.lines.map((line) => line.totalCents)).toEqual([6_000, 3_000]);

    const equal = allocateBundle(9_000, [
      { itemId: 'a', quantity: 1, weightUnitCents: 6_000 },
      { itemId: 'b', quantity: 1, weightUnitCents: 4_000 },
      { itemId: 'c', quantity: 1, weightUnitCents: null, choice: { kind: 'equal-share' } },
    ]);
    expect(equal.status === 'ok' && equal.lines.map((line) => line.totalCents)).toEqual([
      3_600, 2_400, 3_000,
    ]);

    const free = allocateBundle(9_000, [
      { itemId: 'a', quantity: 1, weightUnitCents: 6_000 },
      {
        itemId: 'c',
        quantity: 1,
        weightUnitCents: null,
        choice: { kind: 'manual', totalCents: 0 },
      },
    ]);
    expect(free.status === 'ok' && free.lines.map((line) => line.totalCents)).toEqual([9_000, 0]);
  });

  it('refuses amounts that cannot add up to the bundle price', () => {
    const over = allocateBundle(9_000, [
      { itemId: 'a', quantity: 1, weightUnitCents: 6_000 },
      {
        itemId: 'c',
        quantity: 1,
        weightUnitCents: null,
        choice: { kind: 'manual', totalCents: 9_500 },
      },
    ]);
    expect(over).toMatchObject({
      status: 'invalid',
      reason: 'fixed-exceeds-total',
      differenceCents: 500,
    });

    const short = allocateBundle(9_000, [
      {
        itemId: 'a',
        quantity: 1,
        weightUnitCents: 6_000,
        choice: { kind: 'manual', totalCents: 5_000 },
      },
      {
        itemId: 'c',
        quantity: 1,
        weightUnitCents: null,
        choice: { kind: 'manual', totalCents: 1_000 },
      },
    ]);
    expect(short).toMatchObject({
      status: 'invalid',
      reason: 'fixed-short-of-total',
      differenceCents: 3_000,
    });

    const zeroWeights = allocateBundle(9_000, [
      {
        itemId: 'c',
        quantity: 1,
        weightUnitCents: null,
        choice: { kind: 'own-weight', unitCents: 0 },
      },
    ]);
    expect(zeroWeights).toMatchObject({ status: 'invalid', reason: 'no-weight-for-remainder' });
    expect(allocateBundle(0, [])).toMatchObject({ status: 'invalid', reason: 'no-lines' });
    expect(() => allocateBundle(90.5, [{ itemId: 'a', quantity: 1, weightUnitCents: 1 }])).toThrow(
      RangeError
    );
  });
});

describe('stack analysis', () => {
  const ten = [
    item('1', 20_000),
    item('2', 10_000),
    item('3', 5_000),
    item('4', 2_000),
    item('5', 1_000),
    item('6', 1_000),
    item('7', 500),
    item('8', 500),
    item('9', null),
    item('10', null, { quantity: 2 }),
  ];

  it('names the three cards driving the value, the concentration and the unpriced share', () => {
    const analysis = analyzeStack(ten);
    expect(analysis.copies).toBe(11);
    expect(analysis.valueCents).toBe(40_000);
    expect(analysis.drivers.map((driver) => driver.itemId)).toEqual(['1', '2', '3']);
    expect(analysis.topShareBps).toBe(5_000);
    expect(analysis.top3ShareBps).toBe(8_750);
    expect(analysis.unpricedCopies).toBe(3);
    expect(analysis.unpricedCopiesBps).toBe(2_727);
    expect(analysis.undecidedItemIds).toEqual(['9', '10']);
    // No individual seller price was entered: blank, not zero.
    expect(analysis.asks).toEqual({ statedCents: 0, statedLines: 0, blankLines: 10 });
  });

  it('breaks driver ties by stack order and reports nothing valued as null', () => {
    const tied = analyzeStack([item('x', 100), item('y', 100), item('z', 100), item('w', 100)]);
    expect(tied.drivers.map((driver) => driver.itemId)).toEqual(['x', 'y', 'z']);
    const empty = analyzeStack([item('u', null)]);
    expect(empty.valueCents).toBeNull();
    expect(empty.topShareBps).toBeNull();
    expect(empty.unpricedCopiesBps).toBe(10_000);
  });

  it('withholds a maximum offer until every unknown has a decision', () => {
    const undecided = maxOfferForStack(ten, collecting, 100_000);
    expect(undecided.status).toBe('needs-decision');
    expect(undecided.maxOfferCents).toBeNull();
    expect(undecided.supportedCents).toBe(40_000);

    const decided = ten.map((entry) =>
      entry.itemId === '9'
        ? { ...entry, unknownTreatment: { kind: 'leave-out' as const } }
        : entry.itemId === '10'
          ? { ...entry, unknownTreatment: { kind: 'own-value' as const, unitCents: 250 } }
          : entry
    );
    const offer = maxOfferForStack(decided, collecting, 100_000);
    expect(offer).toMatchObject({ status: 'ok', maxOfferCents: 40_500, boundBy: 'value' });
    expect(offer.leftOutItemIds).toEqual(['9']);
    expect(offer.items.find((entry) => entry.itemId === '10')?.valueBasis).toBe('own-value');
  });

  it('revises the maximum offer the moment a card is removed', () => {
    const priced = ten.slice(0, 8);
    const before = maxOfferForStack(priced, collecting);
    const after = maxOfferForStack(
      priced.filter((entry) => entry.itemId !== '1'),
      collecting
    );
    expect(before.maxOfferCents).toBe(40_000);
    expect(after.maxOfferCents).toBe(20_000);
  });

  it('applies the collecting discount, the personal ceiling and the budget, and says which bound', () => {
    const priced = ten.slice(0, 8);
    const discounted = maxOfferForStack(priced, { ...collecting, collectingCeilingPpm: 850_000 });
    expect(discounted.maxOfferCents).toBe(34_000);
    const capped = maxOfferForStack(priced, { ...collecting, offerCeilingCents: 25_000 }, 100_000);
    expect(capped).toMatchObject({ maxOfferCents: 25_000, boundBy: 'offer-ceiling' });
    const broke = maxOfferForStack(priced, { ...collecting, offerCeilingCents: 25_000 }, 12_000);
    expect(broke).toMatchObject({ maxOfferCents: 12_000, boundBy: 'budget' });
  });

  it('values resale through the shared cost engine: reference less selling costs less target', () => {
    const settings: ShowSettings = {
      ...DEFAULT_SHOW_SETTINGS,
      mode: 'resale',
      resaleTargetProfitPpm: 200_000,
    };
    const offer = maxOfferForStack([item('a', 10_000)], settings);
    const net = netSale(10_000, DEFAULT_COST_ASSUMPTIONS.rawSale).netCents;
    // 100.00 - 13.25 fee - 0.30 fixed - 1.00 postage = 85.45; less the 20.00 target.
    expect(net).toBe(8_545);
    expect(offer.items[0]).toMatchObject({
      valuedAs: 'resale',
      unitCeilingCents: 6_545,
      afterFeeUnitCents: 8_545,
    });
    expect(offer.maxOfferCents).toBe(6_545);
    // A card too cheap to clear its selling costs is worth offering nothing for.
    const cheap = maxOfferForStack([item('b', 100)], settings);
    expect(cheap.items[0].unitCeilingCents).toBe(0);
    expect(cheap.items[0].note).toMatch(/Selling costs/);
  });

  it('values grading over supplied odds and says when it had to fall back to resale', () => {
    const settings: ShowSettings = {
      ...DEFAULT_SHOW_SETTINGS,
      mode: 'grading',
      gradingTargetProfitPpm: 0,
    };
    const graded = item('g', 10_000, {
      grading: {
        grader: 'psa',
        outcomes: [
          { key: '10', label: 'PSA 10', salePriceCents: 40_000, probabilityPpm: 500_000 },
          { key: '9', label: 'PSA 9', salePriceCents: 15_000, probabilityPpm: 500_000 },
        ],
      },
    });
    const offer = maxOfferForStack([graded, item('plain', 10_000)], settings);
    expect(offer.items[0].valuedAs).toBe('grading');
    expect(offer.items[0].unitCeilingCents).toBeGreaterThan(10_000);
    expect(offer.items[1].valuedAs).toBe('resale');
    expect(offer.gradingFallbackItemIds).toEqual(['plain']);

    // Odds are never invented: without them the card is valued as a raw resale and says so.
    const noOdds = item('n', 10_000, {
      grading: {
        grader: 'psa',
        outcomes: [{ key: '10', label: 'PSA 10', salePriceCents: 40_000 }],
      },
    });
    const fallback = maxOfferForStack([noOdds], settings);
    expect(fallback.items[0].valuedAs).toBe('resale');
    expect(fallback.items[0].note).toMatch(/raw resale/);
  });

  it('gives one main reason to walk away, in a fixed order', () => {
    const priced = ten.slice(0, 8);
    const base = { items: priced, settings: collecting, budgetLeftCents: 30_000 };
    expect(mainReasonToWalkAway({ ...base, priceCents: 35_000 })).toMatchObject({
      code: 'over-budget',
      severity: 'stop',
      gapCents: 5_000,
    });
    expect(mainReasonToWalkAway({ ...base, items: ten, priceCents: 20_000 })?.code).toBe(
      'unknown-undecided'
    );
    expect(
      mainReasonToWalkAway({ ...base, budgetLeftCents: 100_000, priceCents: 45_000 })
    ).toMatchObject({ code: 'over-value', gapCents: 5_000 });
    expect(
      mainReasonToWalkAway({
        items: priced,
        settings: { ...collecting, offerCeilingCents: 20_000 },
        budgetLeftCents: 100_000,
        priceCents: 21_000,
      })
    ).toMatchObject({ code: 'over-offer-ceiling', gapCents: 1_000 });
    // Within every limit, but one card is most of the value.
    expect(
      mainReasonToWalkAway({
        items: [item('big', 9_000), item('small', 1_000)],
        settings: collecting,
        budgetLeftCents: 100_000,
        priceCents: 5_000,
      })
    ).toMatchObject({ code: 'concentrated', severity: 'caution' });
    expect(
      mainReasonToWalkAway({
        items: [item('a', 5_000), item('b', 5_000)],
        settings: collecting,
        budgetLeftCents: 100_000,
        priceCents: 5_000,
      })
    ).toBeNull();
    expect(
      mainReasonToWalkAway({
        items: [item('a', null, { unknownTreatment: { kind: 'leave-out' } })],
        settings: collecting,
        budgetLeftCents: null,
        priceCents: null,
      })?.code
    ).toBe('nothing-valued');
  });

  it('states the unpriced share of a pile as it is, never as "most" for one card in three', () => {
    const leftOut = (id: string) => item(id, null, { unknownTreatment: { kind: 'leave-out' } });
    const reason = (items: ShowStackItem[]) =>
      mainReasonToWalkAway({
        items,
        settings: collecting,
        budgetLeftCents: 100_000,
        priceCents: 5_000,
      });
    // The brief's table: $60 and $40 references and one card with no price, left out.
    expect(reason([item('a', 6_000), item('b', 4_000), leftOut('c')])).toMatchObject({
      code: 'mostly-unpriced',
      message:
        '1 of 3 cards has no market price, so part of this pile rests on your own judgement.',
    });
    expect(reason([item('a', 6_000), leftOut('b'), leftOut('c')])?.message).toBe(
      '2 of 3 cards have no market price, so most of this pile rests on your own judgement.'
    );
  });
});

describe('reference values', () => {
  const card = {
    game: 'pokemon' as const,
    language: 'en',
    setId: 'base1',
    setName: 'Base',
    catalogId: 'base1-4',
    name: 'Charizard',
    number: '4',
  };
  const holo = identityFor(card, 'holofoil');
  const ask = (amount: string | null) =>
    resolveQuote(request(holo, 'market_mark', '2026-12-18'), [
      observation({ identity: holo, feed: 'tcgdex', amount, day: '2026-12-17' }),
    ]);

  it('takes a resolved US dollar quote as cents and keeps its receipt', () => {
    const quote = ask('60.00');
    expect(quote.status).toBe('resolved');
    const reference = referenceFromQuote(quote);
    expect(reference.unitCents).toBe(6_000);
    expect(reference.receipt?.traceRef).toBe(quote.traceRef);
    expect(reference.receipt?.line).toContain('$60.00');
    expect(reference.receipt?.day).toBe('2026-12-17');
    expect(reference.unknownReason).toBeNull();
  });

  it('keeps an unknown quote unknown instead of turning it into zero', () => {
    const none = resolveQuote(request(holo, 'market_mark', '2026-12-18'), []);
    expect(none.status).toBe('unknown');
    const unknown = referenceFromQuote(none);
    expect(unknown.unitCents).toBeNull();
    expect(unknown.unknownReason).toBeTruthy();
    // A source row with no figure is not a price of zero either.
    expect(referenceFromQuote(ask(null)).unitCents).toBeNull();
  });
});

describe('cash versus cash plus trade credit', () => {
  it('compares each seller percentage with paying cash', () => {
    const comparison = compareCashAndTrade({
      bundlePriceCents: 9_000,
      tradeItems: [
        { itemId: 't1', cardName: 'Trade one', quantity: 1, referenceUnitCents: 5_000 },
        { itemId: 't2', cardName: 'Trade two', quantity: 2, referenceUnitCents: 1_000 },
        { itemId: 't3', cardName: 'No price', quantity: 1, referenceUnitCents: null },
      ],
      sellerPercentsPpm: [500_000, 700_000, 900_000],
      saleTerms: NO_SALE_COSTS,
    });
    expect(comparison.tradeValueCents).toBe(7_000);
    expect(comparison.unpricedItemIds).toEqual(['t3']);
    expect(comparison.scenarios.map((s) => [s.creditCents, s.cashCents])).toEqual([
      [3_500, 5_500],
      [4_900, 4_100],
      [6_300, 2_700],
    ]);
    // With no selling costs the cards are worth their full value, so any credit under 100% loses.
    expect(comparison.scenarios.every((s) => s.better === 'cash')).toBe(true);
    expect(comparison.breakEvenPercentPpm).toBe(1_000_000);
  });

  it('finds the percentage where trading beats selling the cards yourself', () => {
    const comparison = compareCashAndTrade({
      bundlePriceCents: 9_000,
      tradeItems: [
        { itemId: 't1', cardName: 'Trade one', quantity: 1, referenceUnitCents: 10_000 },
      ],
      sellerPercentsPpm: [800_000, 854_500, 900_000],
      saleTerms: DEFAULT_COST_ASSUMPTIONS.rawSale,
    });
    // Selling it would leave 85.45, so 85.45% credit is the break-even.
    expect(comparison.tradeNetIfSoldCents).toBe(8_545);
    expect(comparison.breakEvenPercentPpm).toBe(854_500);
    expect(comparison.scenarios.map((s) => s.better)).toEqual(['cash', 'even', 'trade']);
    expect(comparison.scenarios[2]).toMatchObject({
      creditCents: 9_000,
      cashCents: 0,
      unusedCreditCents: 0,
    });
  });

  it('reports credit that buys nothing', () => {
    const comparison = compareCashAndTrade({
      bundlePriceCents: 1_000,
      tradeItems: [{ itemId: 't1', cardName: 'Big', quantity: 1, referenceUnitCents: 5_000 }],
      sellerPercentsPpm: [800_000],
      saleTerms: NO_SALE_COSTS,
    });
    expect(comparison.scenarios[0]).toMatchObject({ cashCents: 0, unusedCreditCents: 3_000 });
    expect(comparison.breakEvenPercentPpm).toBeNull();
  });
});

describe('end of day', () => {
  it('keeps paper gains apart from money actually earned', () => {
    const summary = summarizeDay({
      budgetCents: 30_000,
      declinedOffers: 1,
      transactions: [
        {
          transactionId: 't1',
          undone: false,
          cashCents: 9_000,
          tradeCreditCents: 0,
          acquired: [
            { quantity: 1, costCents: 4_800, referenceUnitCents: 6_000 },
            { quantity: 1, costCents: 3_200, referenceUnitCents: 4_000 },
            { quantity: 1, costCents: 1_000, referenceUnitCents: null },
          ],
          tradedAway: [],
        },
        {
          transactionId: 't2',
          undone: false,
          cashCents: 2_000,
          tradeCreditCents: 3_000,
          acquired: [{ quantity: 2, costCents: 5_000, referenceUnitCents: 2_000 }],
          tradedAway: [
            { quantity: 1, creditCents: 2_000, costUnitCents: 1_200 },
            { quantity: 1, creditCents: 1_000, costUnitCents: null },
          ],
        },
        {
          transactionId: 't3',
          undone: true,
          cashCents: 5_000,
          tradeCreditCents: 0,
          acquired: [{ quantity: 1, costCents: 5_000, referenceUnitCents: 9_000 }],
          tradedAway: [],
        },
      ],
    });
    expect(summary).toMatchObject({
      transactions: 2,
      undoneTransactions: 1,
      declinedOffers: 1,
      cardsAcquired: 5,
      cashSpentCents: 11_000,
      tradeCreditCents: 3_000,
      cardsTradedAway: 2,
      budgetLeftCents: 19_000,
      overBudgetCents: 0,
      paperGainCents: 14_000 - 13_000,
    });
    expect(summary.market).toEqual({
      comparableCopies: 4,
      comparableCostCents: 13_000,
      comparableReferenceCents: 14_000,
      unpricedCopies: 1,
      unpricedCostCents: 1_000,
    });
    expect(summary.realized).toEqual({
      proceedsCents: 2_000,
      basisCents: 1_200,
      earnedCents: 800,
      unknownCostCopies: 1,
      unknownCostCreditCents: 1_000,
    });
  });

  it('says nothing was earned or gained when there is nothing to compare', () => {
    const summary = summarizeDay({ budgetCents: 10_000, declinedOffers: 0, transactions: [] });
    expect(summary.paperGainCents).toBeNull();
    expect(summary.realized.earnedCents).toBeNull();
    expect(summary.budgetLeftCents).toBe(10_000);
  });
});

describe('seller-facing offer', () => {
  it('carries only the card list and the offer', () => {
    const offer = buildSellerOffer({
      cards: [
        {
          name: 'Charizard',
          quantity: 1,
          condition: 'Near Mint',
          imageUrl: 'javascript:alert(1)',
          // Private fields on the source must not travel.
          ...({ referenceUnitCents: 6_000, askCents: 5_000, costCents: 4_800 } as object),
        },
      ],
      cashCents: 9_000,
      tradeCreditCents: 0,
      createdAt: '2026-12-18T10:00:00.000Z',
      expiresAt: '2026-12-18T12:00:00.000Z',
    });
    expect(unexpectedSellerKeys(offer)).toEqual([]);
    expect(offer.cards[0].imageUrl).toBeNull();
    expect(offer.offer).toEqual({ cashCents: 9_000, tradeCreditCents: 0, totalCents: 9_000 });
    expect(JSON.stringify(offer)).not.toMatch(/reference|ask|cost|budget|margin/i);
    expect(unexpectedSellerKeys({ ...offer, budgetCents: 1 })).toEqual(['budgetCents']);
  });
});
