import { describe, expect, it } from 'vitest';
import {
  buildResearchReceipt,
  canonicalJson,
  contentFingerprint,
  explainGap,
  failureTypes,
  matchAlternatives,
  maxEntryForExit,
  quantile,
  recordSha256,
  replayCostTerms,
  resultAfterCosts,
  scoreAction,
  scoreAdvice,
  sortEntries,
  stanceOf,
  type FrozenRecord,
  type OutcomeView,
  type ResolvedOutcome,
  type SortableEntry,
} from '../index';

const COSTS = replayCostTerms();

const resolved = (entryCents: number, exitCents: number): ResolvedOutcome => ({
  status: 'resolved',
  asOfDay: '2026-06-01',
  horizonDays: 30,
  maturesOn: '2026-07-04',
  labelPolicy: 'forecast-label/1',
  basis: 'raw:tcgcsv',
  exitDay: '2026-07-01',
  lagDays: 0,
  unchangedSinceEntry: false,
  path: [],
  result: resultAfterCosts(entryCents, exitCents, COSTS),
  versusPassCents: resultAfterCosts(entryCents, exitCents, COSTS).netResultCents,
  alternative: { rule: '', peer: null, status: 'none', result: null, versusCents: null },
  explanation: explainGap({ expected: null, actual: { entryCents, exitCents }, costs: COSTS }),
});
const IMMATURE: OutcomeView = { status: 'immature', maturesOn: '2026-07-04', daysUntilMature: 9 };
const MISSING: OutcomeView = {
  status: 'missing',
  maturesOn: '2026-07-04',
  reason: 'no_quote_after_entry',
};

describe('canonical bytes', () => {
  it('does not depend on key order and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: undefined }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"z":1}]},"b":1}'
    );
    expect(contentFingerprint({ a: 1, b: 2 })).toBe(contentFingerprint({ b: 2, a: 1 }));
    expect(contentFingerprint({ a: 1 })).not.toBe(contentFingerprint({ a: 2 }));
    expect(recordSha256('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });
});

describe('result after costs', () => {
  it('uses the shared selling and shipping assumptions, in whole cents', () => {
    // $100.00 + $1.00 shipping in; $120.00 less 13.25% ($15.90), $0.30 and $1.00 postage out.
    expect(resultAfterCosts(10_000, 12_000, COSTS)).toEqual({
      entryCents: 10_000,
      exitCents: 12_000,
      cashCostCents: 10_100,
      netProceedsCents: 10_280,
      feesCents: 1_720,
      grossResultCents: 2_000,
      netResultCents: 180,
      netReturnPpm: 17_822,
    });
    // A flat price loses the costs.
    expect(resultAfterCosts(10_000, 10_000, COSTS).netResultCents).toBe(-1_555);
  });

  it('finds the highest entry an exit supports', () => {
    const max = maxEntryForExit(12_000, COSTS);
    expect(max).toBe(10_180);
    expect(resultAfterCosts(max, 12_000, COSTS).netResultCents).toBe(0);
    expect(resultAfterCosts(max + 1, 12_000, COSTS).netResultCents).toBe(-1);
    expect(maxEntryForExit(50, COSTS)).toBe(0);
  });

  it('takes quantiles by nearest rank', () => {
    const values = [-30, -10, 0, 5, 10, 20, 40, 60, 80, 100];
    expect([quantile(values, 10), quantile(values, 50), quantile(values, 90)]).toEqual([
      -30, 10, 80,
    ]);
    expect(() => quantile([], 50)).toThrow();
  });
});

describe('which assumption broke', () => {
  const expected = {
    entryCents: 10_000,
    exitLowCents: 9_000,
    exitMidCents: 10_500,
    exitHighCents: 11_500,
  };
  const explain = (entryCents: number, exitCents: number) =>
    explainGap({ expected, actual: { entryCents, exitCents }, costs: COSTS });

  it('splits the gap exactly into the exit and the entry', () => {
    for (const [entry, exit] of [
      [10_000, 12_000],
      [9_431, 12_000],
      [11_250, 8_000],
      [10_000, 10_500],
      [7_777, 10_499],
    ]) {
      const result = explain(entry, exit);
      expect(result.contributions.reduce((sum, c) => sum + c.cents, 0)).toBe(result.gapCents);
      expect(result.realizedNetCents).toBe(resultAfterCosts(entry, exit, COSTS).netResultCents);
      expect(result.expectedNetCents).toBe(resultAfterCosts(10_000, 10_500, COSTS).netResultCents);
    }
  });

  it('names the larger contributor', () => {
    expect(explain(10_000, 8_000).broken.code).toBe('price_direction');
    expect(explain(10_000, 13_000).broken.code).toBe('price_beyond_range');
    expect(explain(10_000, 11_000).broken.code).toBe('range_held');
    // Paid $30.00 over the quote while the exit was $1.00 off the midpoint.
    const overpaid = explain(13_000, 10_600);
    expect(overpaid.broken).toMatchObject({ code: 'entry_price', contributionCents: -3_000 });
    expect(
      explainGap({ expected: null, actual: { entryCents: 1, exitCents: 2 }, costs: COSTS }).broken
        .code
    ).toBe('no_expectation');
  });
});

describe('matched alternative', () => {
  it('keeps half to double the price, closest first, ties by series id', () => {
    const picked = matchAlternatives(10_000, [
      { seriesId: 'd', priceCents: 30_000 },
      { seriesId: 'c', priceCents: 10_200 },
      { seriesId: 'b', priceCents: 9_800 },
      { seriesId: 'a', priceCents: 4_999 },
      { seriesId: 'e', priceCents: 5_000 },
      { seriesId: 'f', priceCents: 20_000 },
      { seriesId: 'g', priceCents: 0 },
    ]);
    expect(picked.map((p) => p.seriesId)).toEqual(['b', 'c', 'e', 'f']);
  });
});

describe('scoring', () => {
  it('scores the advice on buying at the quote', () => {
    expect(scoreAdvice('buy', resolved(10_000, 12_000))).toEqual({
      state: 'scored',
      stance: 'buy',
      verdict: 'right',
      errorCents: 0,
      avoidedLossCents: 0,
    });
    expect(scoreAdvice('buy', resolved(10_000, 10_000))).toMatchObject({
      verdict: 'wrong',
      errorCents: 1_555,
    });
    expect(scoreAdvice('pass', resolved(10_000, 10_000))).toMatchObject({
      verdict: 'right',
      errorCents: 0,
      avoidedLossCents: 1_555,
    });
    expect(scoreAdvice('pass', resolved(10_000, 12_000))).toMatchObject({
      verdict: 'wrong',
      errorCents: 180,
    });
    expect(scoreAdvice('withheld', resolved(10_000, 12_000))).toEqual({
      state: 'not_scored',
      reason: 'no_call',
    });
    expect(scoreAdvice('buy', IMMATURE)).toEqual({
      state: 'not_scored',
      reason: 'outcome_immature',
    });
    expect(scoreAdvice('buy', MISSING)).toEqual({ state: 'not_scored', reason: 'outcome_missing' });
  });

  it('scores my action on my own numbers, apart from the advice', () => {
    const outcome = resolved(10_000, 12_000);
    // The app said pass and was wrong; I bought anyway, for less, and was right.
    expect(
      scoreAction('bought', outcome, { paidCents: 9_431, stance: 'pass', costs: COSTS })
    ).toEqual({
      state: 'scored',
      verdict: 'right',
      errorCents: 0,
      realizedCents: 749,
      followedAdvice: false,
    });
    expect(
      scoreAction('bought', outcome, { paidCents: null, stance: 'buy', costs: COSTS })
    ).toMatchObject({
      realizedCents: 180,
      followedAdvice: true,
    });
    expect(
      scoreAction('watched', outcome, { paidCents: null, stance: 'buy', costs: COSTS })
    ).toEqual({
      state: 'scored',
      verdict: 'wrong',
      errorCents: 180,
      realizedCents: 0,
      followedAdvice: false,
    });
    expect(
      scoreAction('passed', resolved(10_000, 9_000), {
        paidCents: null,
        stance: 'withheld',
        costs: COSTS,
      })
    ).toMatchObject({ verdict: 'right', errorCents: 0, followedAdvice: null });
    for (const action of ['graded', 'traded'] as const) {
      expect(
        scoreAction(action, outcome, { paidCents: null, stance: 'buy', costs: COSTS })
      ).toEqual({
        state: 'not_scored',
        reason: 'needs_own_outcome',
      });
    }
    expect(scoreAction('bought', IMMATURE, { paidCents: 1, stance: 'buy', costs: COSTS })).toEqual({
      state: 'not_scored',
      reason: 'outcome_immature',
    });
  });
});

describe('journal sorting', () => {
  const entry = (
    id: number,
    stance: 'buy' | 'pass',
    exitCents: number | null,
    broken: SortableEntry['brokenAssumption']
  ): SortableEntry => {
    const outcome = exitCents == null ? IMMATURE : resolved(10_000, exitCents);
    return {
      id,
      createdAt: `2026-06-0${id}T00:00:00.000Z`,
      outcome,
      advice: scoreAdvice(stance, outcome),
      mine: { state: 'not_scored', reason: 'needs_own_outcome' },
      brokenAssumption: broken,
    };
  };
  const entries = [
    entry(1, 'buy', 9_000, 'price_direction'),
    entry(2, 'pass', 7_000, 'price_beyond_range'),
    entry(3, 'buy', 5_000, 'price_direction'),
    entry(4, 'pass', 12_000, 'range_held'),
    entry(5, 'buy', null, null),
  ];
  const order = (sort: Parameters<typeof sortEntries>[1]): number[] =>
    sortEntries(entries, sort).map((e) => e.id);

  it('orders by recency, error size, avoided loss and failure type', () => {
    expect(order('recent')).toEqual([5, 4, 3, 2, 1]);
    // Buy calls that lost the most first; the unscored entry last.
    expect(order('largest_errors')).toEqual([3, 1, 4, 2, 5]);
    // The pass call that avoided the largest loss first.
    expect(order('useful_warnings')[0]).toBe(2);
    expect(order('useful_warnings')[4]).toBe(5);
    expect(order('failure_types').slice(0, 3)).toEqual([3, 1, 2]);
  });

  it('counts recurring failure types and leaves out calls that held', () => {
    expect(failureTypes(entries).map((f) => [f.code, f.count])).toEqual([
      ['price_direction', 2],
      ['price_beyond_range', 1],
    ]);
    expect(sortEntries(entries, 'recent')).not.toBe(entries);
  });
});

describe('research receipt', () => {
  it('is built from an allow-list and prefers what the screen said', () => {
    const view = {
      print: { game: 'pokemon', cardId: 'tst1-1', finish: 'holofoil' },
      asOfDay: '2026-06-01',
      horizonDays: 30,
      quote: {
        amountCents: 10_000,
        kind: 'market_mark',
        feed: 'tcgcsv',
        freshness: 'fresh',
        observedDay: '2026-06-01',
        traceRef: 'trace',
        receipt: {
          line: { text: '$100.00 · Holofoil · Near Mint · Jun 1, 2026' },
          print: { name: 'Emberfox', setName: 'Test Skies', number: '1' },
        },
      },
      peers: [],
      gradePremium: null,
      evidence: [],
      forecast: { interval: null },
      entry: { stance: 'above_entry' },
      uncertainty: { level: 'withheld' },
      gaps: [],
      versions: { code: null },
      dataFingerprint: 'abc',
    };
    const record = {
      id: 'frz_1',
      sha256: 'sha',
      createdAt: '2026-06-01T15:00:00.000Z',
      asOfDay: '2026-06-01',
      payload: { schema: 'frozen-record/1', createdAt: '', source: 'research', view, said: null },
      // A field a careless caller bolted on must not travel.
      ownerEmail: 'someone@example.test',
    } as unknown as FrozenRecord;
    expect(stanceOf(record)).toBe('pass');
    const receipt = buildResearchReceipt(record);
    expect(receipt.print).toEqual({
      game: 'pokemon',
      cardId: 'tst1-1',
      finish: 'holofoil',
      name: 'Emberfox',
      setName: 'Test Skies',
      number: '1',
    });
    expect(receipt.recommendation).toEqual({ stance: 'pass', label: null, warnings: [] });
    expect(JSON.stringify(receipt)).not.toContain('example.test');

    const said = { recommendation: { stance: 'buy', label: 'Fair', warnings: ['Thin', 7] } };
    const spoken = { ...record, payload: { ...record.payload, said } } as unknown as FrozenRecord;
    expect(buildResearchReceipt(spoken).recommendation).toEqual({
      stance: 'buy',
      label: 'Fair',
      warnings: ['Thin'],
    });
  });
});
