import {
  CohortTable,
  computeSeriesStats,
  dayNumber,
  isoDate,
  liquidityProxy,
  priceTier,
  systematicSample,
  type Observation,
} from '../seriesStats';

const D0 = dayNumber('2026-03-01') as number;

function obs(pairs: Array<[number, number]>): Observation[] {
  return pairs.map(([offset, cents]) => ({ day: D0 + offset, cents }));
}

describe('series statistics', () => {
  it('converts dates to day numbers and back', () => {
    expect(dayNumber('1970-01-02')).toBe(1);
    expect(dayNumber('2026-03-01T10:00:00Z')).toBe(D0);
    expect(dayNumber('March 1')).toBeNull();
    expect(isoDate(D0)).toBe('2026-03-01');
  });

  it('returns nothing for an empty series', () => {
    expect(computeSeriesStats([])).toBeNull();
  });

  it('counts a repeated price as one piece of information', () => {
    // Ten daily quotes at $5.00: no change, and stale after the first week.
    const stats = computeSeriesStats(obs(Array.from({ length: 10 }, (_, i) => [i, 500])))!;
    expect(stats.observations).toBe(10);
    expect(stats.priceChanges).toBe(0);
    // Days 0..7 are within 7 days of the first appearance; days 8 and 9 are stale.
    expect(stats.nonStaleObservations).toBe(8);
    expect(stats.coverage).toBe(1);
    expect(stats.medianCents).toBe(500);
  });

  it('counts changes, freshness after a change, and missing days', () => {
    const stats = computeSeriesStats(
      obs([
        [0, 100],
        [1, 100],
        [10, 100], // stale: 10 days since the price last moved
        [11, 120], // change
        [12, 120],
        [20, 120], // stale again: 9 days since the change
        [21, 100], // change back
      ])
    )!;
    expect(stats.priceChanges).toBe(2);
    expect(stats.nonStaleObservations).toBe(5);
    expect(stats.firstDay).toBe(D0);
    expect(stats.lastDay).toBe(D0 + 21);
    expect(stats.coverage).toBeCloseTo(7 / 22, 12);
    expect(stats.medianCents).toBe(100);
  });

  it('resolves a window only inside the shared label policy window', () => {
    // A much later quote closes every window, so an early outcome is final rather than immature.
    const windows = (horizon: 7 | 30, endOffset: number) =>
      computeSeriesStats(
        obs([
          [0, 100],
          [endOffset, 100],
          [400, 100],
        ])
      )!.resolvedWindows[horizon];
    // 7-day horizon: one day either side of the target.
    expect([5, 6, 7, 8, 9].map((x) => windows(7, x))).toEqual([0, 1, 1, 1, 0]);
    // 30-day horizon: three days either side.
    expect([26, 27, 30, 33, 34].map((x) => windows(30, x))).toEqual([0, 1, 1, 1, 0]);
  });

  it('does not count an outcome whose window is still open at the end of the series', () => {
    // The only later quote is a day short of the 7-day target and nothing follows it yet.
    expect(
      computeSeriesStats(
        obs([
          [0, 100],
          [6, 100],
        ])
      )!.resolvedWindows[7]
    ).toBe(0);
    expect(
      computeSeriesStats(
        obs([
          [0, 100],
          [7, 100],
        ])
      )!.resolvedWindows[7]
    ).toBe(1);
  });

  it('counts forward windows without overlap and separates the ones that moved', () => {
    // 29 daily quotes; price steps up on day 14.
    const daily = obs(Array.from({ length: 29 }, (_, i) => [i, i < 14 ? 1000 : 1100]));
    const stats = computeSeriesStats(daily)!;
    // Windows 0→7, 7→14, 14→21, 21→28: four, of which only 7→14 changes price.
    expect(stats.resolvedWindows[7]).toBe(4);
    expect(stats.movedWindows[7]).toBe(1);
    expect(stats.resolvedWindows[30]).toBe(0);
    expect(stats.resolvedWindows[90]).toBe(0);
  });

  it('restarts from the next observation when a window cannot be resolved', () => {
    // Day 0 has nothing near day 7; day 3 resolves on day 10.
    const stats = computeSeriesStats(
      obs([
        [0, 100],
        [3, 100],
        [10, 150],
      ])
    )!;
    expect(stats.resolvedWindows[7]).toBe(1);
    expect(stats.movedWindows[7]).toBe(1);
  });

  it('buckets price tiers on exact cent boundaries', () => {
    expect(priceTier(99)).toBe('under $1');
    expect(priceTier(100)).toBe('$1 to $5');
    expect(priceTier(499)).toBe('$1 to $5');
    expect(priceTier(500)).toBe('$5 to $20');
    expect(priceTier(1999)).toBe('$5 to $20');
    expect(priceTier(2000)).toBe('$20 to $100');
    expect(priceTier(9999)).toBe('$20 to $100');
    expect(priceTier(10000)).toBe('$100 to $500');
    expect(priceTier(49999)).toBe('$100 to $500');
    expect(priceTier(50000)).toBe('$500 and up');
  });

  it('labels the liquidity proxy by how often the mark changes', () => {
    const label = (pairs: Array<[number, number]>) =>
      liquidityProxy(computeSeriesStats(obs(pairs))!);
    expect(label([[0, 100]])).toBe('single observation');
    expect(
      label([
        [0, 100],
        [1, 100],
        [2, 100],
      ])
    ).toBe('never changes');
    // 1 change across 20 intervals = 5%.
    expect(label(Array.from({ length: 21 }, (_, i) => [i, i < 20 ? 100 : 110]))).toBe(
      'changes on under 10% of observations'
    );
    // 1 change across 2 intervals = 50%.
    expect(
      label([
        [0, 100],
        [1, 100],
        [2, 110],
      ])
    ).toBe('changes on 10% to 50% of observations');
    expect(
      label([
        [0, 100],
        [1, 110],
        [2, 120],
      ])
    ).toBe('changes on over 50% of observations');
  });

  it('samples every stride-th id deterministically', () => {
    const ids = Array.from({ length: 10 }, (_, i) => `id-${i}`);
    expect(systematicSample(ids, 20, 1)).toEqual({ ids, stride: 1 });
    expect(systematicSample(ids, 0, 1)).toEqual({ ids, stride: 1 });
    expect(systematicSample(ids, 4, 0)).toEqual({
      ids: ['id-0', 'id-3', 'id-6', 'id-9'],
      stride: 3,
    });
    expect(systematicSample(ids, 4, 1)).toEqual({ ids: ['id-1', 'id-4', 'id-7'], stride: 3 });
    expect(systematicSample(ids, 4, 7)).toEqual(systematicSample(ids, 4, 1));
  });
});

describe('cohort table', () => {
  it('sums series into cohorts and scales estimates by the sampling stride', () => {
    const table = new CohortTable();
    // Series A: 8 daily quotes, one change on day 4.
    table.add(
      'a',
      computeSeriesStats(obs(Array.from({ length: 8 }, (_, i) => [i, i < 4 ? 200 : 250])))!
    );
    // Series B: 3 quotes over 15 days, never changes.
    table.add(
      'a',
      computeSeriesStats(
        obs([
          [0, 900],
          [7, 900],
          [14, 900],
        ])
      )!
    );
    table.add('b', computeSeriesStats(obs([[30, 100]]))!);

    const [a, b] = table.rows(5);
    expect(a).toMatchObject({
      key: 'a',
      seriesSampled: 2,
      seriesEstimated: 10,
      observationsSampled: 11,
      observationsEstimated: 55,
      firstDate: '2026-03-01',
      lastDate: '2026-03-15',
      independentPriceChanges: 1,
      seriesWithAnyChange: 1,
      // A: all 8 are within 7 days of a change. B: only day 0 and day 7 are.
      nonStaleObservations: 10,
      nonStaleShare: 0.9091,
      medianObservationsPerSeries: 5.5,
      medianSpanDays: 11.5,
      // 11 observations over 8 + 15 series-days.
      missingShare: 0.5217,
    });
    const week = a.effectiveSample.find((e) => e.horizonDays === 7)!;
    // A resolves 0→7 (moved); B resolves 0→7 and 7→14 (unchanged).
    expect(week).toEqual({
      horizonDays: 7,
      resolvedWindows: 3,
      movedWindows: 1,
      seriesWithWindow: 2,
      dateBlocks: 2,
    });
    expect(b).toMatchObject({ key: 'b', seriesSampled: 1, missingShare: 0 });
  });

  it('orders cohorts by a given order, then alphabetically', () => {
    const table = new CohortTable();
    const one = computeSeriesStats(obs([[0, 100]]))!;
    for (const key of ['zeta', 'alpha', 'mid']) table.add(key, one);
    expect(table.rows(1, ['mid']).map((r) => r.key)).toEqual(['mid', 'alpha', 'zeta']);
  });
});
