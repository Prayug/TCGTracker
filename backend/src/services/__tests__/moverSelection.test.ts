import {
  MOVER_EXCLUSION_REASONS,
  changePercentFromCents,
  draftMoverSelection,
  finishMoverSelection,
  outcomeFromCounts,
  pathKey,
  type BaselineObservation,
  type CurrentObservation,
  type MoverSelectionCounts,
  type PathPoint,
  type SourceIneligibility,
  type SourceWindowRows,
} from '../moverSelection';

type Meta = { finish?: string };

function source(
  name: string,
  asOfDate: string,
  current: Record<string, number>,
  baselines: Array<[string, Record<string, number>]>,
  ineligible: SourceIneligibility | null = null
): SourceWindowRows<Meta> {
  return {
    source: name,
    ineligible,
    asOfDate: ineligible ? null : asOfDate,
    current: new Map<string, CurrentObservation<Meta>>(
      Object.entries(current).map(([key, cents]) => [key, { cents, meta: {} }])
    ),
    baselines: baselines.map(([date, rows]) => ({
      date,
      rows: new Map<string, BaselineObservation>(
        Object.entries(rows).map(([key, cents]) => [key, { cents }])
      ),
    })),
  };
}

/** A steady climb or fall between two prices over daily points. */
function steadyPath(from: number, to: number, start: string, days: number): PathPoint[] {
  const out: PathPoint[] = [];
  for (let i = 0; i <= days; i++) {
    const date = new Date(Date.parse(`${start}T00:00:00Z`) + i * 86_400_000)
      .toISOString()
      .slice(0, 10);
    out.push({ date, cents: Math.round(from + ((to - from) * i) / days) });
  }
  return out;
}

function select(
  sources: SourceWindowRows<Meta>[],
  paths: Record<string, PathPoint[]>,
  options: {
    days?: number;
    minPriceCents?: number;
    minAbsCents?: number;
    independent?: Record<string, Array<{ source: string; changePercent: number }>>;
  } = {}
) {
  const days = options.days ?? 7;
  const draft = draftMoverSelection<Meta>({
    days,
    sources,
    minPriceCents: options.minPriceCents ?? 100,
    minAbsCents: options.minAbsCents ?? 100,
  });
  return finishMoverSelection<Meta>({
    days,
    draft,
    paths: new Map(Object.entries(paths)),
    independent: new Map(Object.entries(options.independent ?? {})),
  });
}

function excludedTotal(counts: MoverSelectionCounts): number {
  return MOVER_EXCLUSION_REASONS.reduce((sum, reason) => sum + counts.excluded[reason], 0);
}

const AS_OF = '2026-03-20';
const BASE = '2026-03-13';

describe('same-feed comparison', () => {
  it('never compares one feed today against another feed last week', () => {
    // The -99% bug: TCGdex today at $18.81 against a catalog price of $5,999.
    const result = select(
      [
        source('catalog_fallback', AS_OF, {}, [[BASE, { ray: 599_900 }]]),
        source('tcgdex', AS_OF, { ray: 1_881 }, [[BASE, {}]]),
      ],
      {}
    );
    expect(result.movers).toEqual([]);
    expect(result.counts.excluded.no_baseline).toBe(1);
    expect(result.counts.denominator).toBe(0);
  });

  it('locks the first feed by priority that prices both endpoints', () => {
    const result = select(
      [
        source('tcgcsv', AS_OF, { a: 1_200, b: 900 }, [[BASE, { a: 1_000 }]]),
        source('tcgdex', AS_OF, { a: 5_000, b: 1_100 }, [[BASE, { a: 4_000, b: 900 }]]),
      ],
      {
        [pathKey('a', 'tcgcsv')]: steadyPath(1_000, 1_200, BASE, 7),
        [pathKey('b', 'tcgdex')]: steadyPath(900, 1_100, BASE, 7),
      }
    );
    const byKey = new Map(result.movers.map((m) => [m.key, m]));
    expect(byKey.get('a')).toMatchObject({
      source: 'tcgcsv',
      previousCents: 1_000,
      currentCents: 1_200,
    });
    expect(byKey.get('b')).toMatchObject({
      source: 'tcgdex',
      previousCents: 900,
      currentCents: 1_100,
    });
  });

  it('skips a feed that cannot be ranked and says why its only-cards were left out', () => {
    const result = select(
      [
        source('catalog_fallback', AS_OF, { a: 1_000, only: 2_000 }, [], 'carried_forward'),
        source('tcgdex', AS_OF, { a: 1_300 }, [[BASE, { a: 1_000 }]]),
      ],
      { [pathKey('a', 'tcgdex')]: steadyPath(1_000, 1_300, BASE, 7) }
    );
    expect(result.movers.map((m) => [m.key, m.source])).toEqual([['a', 'tcgdex']]);
    expect(result.counts.excluded.source_carried_forward).toBe(1);
    expect(result.counts.universe).toBe(2);
  });
});

describe('quality gates', () => {
  it('drops a single-feed 99% crash as a cliff', () => {
    const result = select([source('tcgdex', AS_OF, { ray: 6_000 }, [[BASE, { ray: 20_000 }]])], {
      [pathKey('ray', 'tcgdex')]: [
        { date: BASE, cents: 20_000 },
        { date: '2026-03-16', cents: 20_000 },
        { date: '2026-03-17', cents: 6_000 },
        { date: AS_OF, cents: 6_000 },
      ],
    });
    expect(result.movers).toEqual([]);
    expect(result.counts.excluded.cliff).toBe(1);
  });

  it('caps an endpoint change no market produces', () => {
    const result = select([source('tcgdex', AS_OF, { ray: 100 }, [[BASE, { ray: 599_900 }]])], {});
    // -99.98% passes the cap (it is under 400%) and is then rejected on its path.
    expect(result.counts.excluded.too_few_points + result.counts.excluded.cliff).toBe(1);
    const up = select([source('tcgdex', AS_OF, { junk: 600_000 }, [[BASE, { junk: 1_000 }]])], {});
    expect(up.counts.excluded.endpoint_cap).toBe(1);
  });

  it('keeps a real spike when a second feed saw it too', () => {
    const spike: PathPoint[] = [
      { date: BASE, cents: 1_000 },
      { date: '2026-03-15', cents: 1_010 },
      { date: '2026-03-17', cents: 1_000 },
      { date: '2026-03-19', cents: 1_020 },
      { date: AS_OF, cents: 1_800 },
    ];
    const sources = [source('tcgdex', AS_OF, { hype: 1_800 }, [[BASE, { hype: 1_000 }]])];
    const alone = select(sources, { [pathKey('hype', 'tcgdex')]: spike });
    expect(alone.movers).toEqual([]);
    expect(alone.counts.excluded.isolated_spike).toBe(1);

    const confirmed = select(
      sources,
      { [pathKey('hype', 'tcgdex')]: spike },
      { independent: { hype: [{ source: 'tcgcsv', changePercent: 71 }] } }
    );
    expect(confirmed.movers).toHaveLength(1);
    expect(confirmed.movers[0]).toMatchObject({
      key: 'hype',
      changePercent: 80,
      confirmedBy: 'tcgcsv',
    });
  });

  it('is not fooled by a flat second feed', () => {
    const result = select(
      [source('tcgdex', AS_OF, { crash: 100 }, [[BASE, { crash: 599 }]])],
      {
        [pathKey('crash', 'tcgdex')]: [
          { date: BASE, cents: 599 },
          { date: '2026-03-16', cents: 599 },
          { date: AS_OF, cents: 100 },
        ],
      },
      { independent: { crash: [{ source: 'tcgcsv', changePercent: 0 }] }, minAbsCents: 100 }
    );
    expect(result.movers).toEqual([]);
  });

  it('gives the same answer for reversed and duplicated points', () => {
    const path = steadyPath(1_000, 1_400, BASE, 7);
    const sources = [source('tcgdex', AS_OF, { a: 1_400 }, [[BASE, { a: 1_000 }]])];
    const ordered = select(sources, { [pathKey('a', 'tcgdex')]: path });
    const shuffled = select(sources, {
      [pathKey('a', 'tcgdex')]: [...path, ...path].reverse(),
    });
    expect(shuffled.movers).toEqual(ordered.movers);
    expect(shuffled.counts).toEqual(ordered.counts);
    expect(ordered.movers[0].changePercent).toBe(40);
  });

  it('needs enough genuine observations between the endpoints', () => {
    const sources = [source('tcgdex', AS_OF, { thin: 1_400 }, [[BASE, { thin: 1_000 }]])];
    const two = select(sources, {
      [pathKey('thin', 'tcgdex')]: [
        { date: BASE, cents: 1_000 },
        { date: AS_OF, cents: 1_400 },
      ],
    });
    expect(two.counts.excluded.too_few_points).toBe(1);
    const day = select(
      sources,
      {
        [pathKey('thin', 'tcgdex')]: [
          { date: BASE, cents: 1_000 },
          { date: AS_OF, cents: 1_400 },
        ],
      },
      { days: 1 }
    );
    expect(day.movers).toHaveLength(1);
  });

  it('drops a series whose product changed along the way', () => {
    const result = select(
      [source('pricecharting', AS_OF, { slab: 12_000 }, [[BASE, { slab: 10_000 }]])],
      {
        [pathKey('slab', 'pricecharting')]: [
          { date: BASE, cents: 10_000, productId: 'old' },
          { date: '2026-03-16', cents: 11_000, productId: 'new' },
          { date: AS_OF, cents: 12_000, productId: 'new' },
        ],
      }
    );
    expect(result.counts.excluded.product_changed).toBe(1);
  });
});

describe('sparse histories', () => {
  it('uses a series own quote on another band day, with the span it really covers', () => {
    const result = select(
      [
        source('optcg', AS_OF, { rare: 2_400, common: 1_300 }, [
          [BASE, { common: 1_000 }],
          ['2026-03-11', { rare: 2_000 }],
        ]),
      ],
      {
        [pathKey('rare', 'optcg')]: [
          { date: '2026-03-11', cents: 2_000 },
          { date: '2026-03-16', cents: 2_200 },
          { date: AS_OF, cents: 2_400 },
        ],
        [pathKey('common', 'optcg')]: steadyPath(1_000, 1_300, BASE, 7),
      }
    );
    const rare = result.movers.find((m) => m.key === 'rare');
    expect(rare).toMatchObject({ baselineDate: '2026-03-11', elapsedDays: 9, changePercent: 20 });
    expect(result.movers.find((m) => m.key === 'common')).toMatchObject({ elapsedDays: 7 });
  });
});

describe('floors and counts', () => {
  it('includes a price exactly at the floor and excludes one cent under, at either end', () => {
    const result = select(
      [
        source('tcgdex', AS_OF, { atFloor: 300, underNow: 99, underThen: 400, moved: 500 }, [
          [BASE, { atFloor: 100, underNow: 400, underThen: 99, moved: 300 }],
        ]),
      ],
      {
        [pathKey('atFloor', 'tcgdex')]: steadyPath(100, 300, BASE, 7),
        [pathKey('moved', 'tcgdex')]: steadyPath(300, 500, BASE, 7),
      }
    );
    expect(result.movers.map((m) => m.key).sort()).toEqual(['atFloor', 'moved']);
    expect(result.counts.excluded.below_price_floor).toBe(2);
  });

  it('counts a move of exactly the dollar floor and treats 99 cents as a small move', () => {
    const result = select(
      [
        source('tcgdex', AS_OF, { dollar: 1_100, cents99: 1_099, flat: 1_000 }, [
          [BASE, { dollar: 1_000, cents99: 1_000, flat: 1_000 }],
        ]),
      ],
      { [pathKey('dollar', 'tcgdex')]: steadyPath(1_000, 1_100, BASE, 7) }
    );
    expect(result.movers.map((m) => m.key)).toEqual(['dollar']);
    expect(result.counts).toMatchObject({
      denominator: 3,
      unchanged: 1,
      belowMoveFloor: 1,
      qualified: 1,
    });
    expect(result.quiet.map((m) => m.key).sort()).toEqual(['cents99', 'flat']);
  });

  it('keeps universe equal to the denominator plus every exclusion', () => {
    const result = select(
      [
        source('catalog_fallback', AS_OF, { stale: 1_000 }, [], 'carried_forward'),
        source('tcgdex', AS_OF, { up: 1_500, flat: 700, cheap: 50, orphan: 900, cliff: 3_000 }, [
          [BASE, { up: 1_000, flat: 700, cheap: 40, cliff: 1_000 }],
        ]),
      ],
      {
        [pathKey('up', 'tcgdex')]: steadyPath(1_000, 1_500, BASE, 7),
        [pathKey('cliff', 'tcgdex')]: [
          { date: BASE, cents: 1_000 },
          { date: '2026-03-18', cents: 1_000 },
          { date: '2026-03-19', cents: 3_000 },
          { date: AS_OF, cents: 3_000 },
        ],
      }
    );
    expect(result.counts.universe).toBe(6);
    expect(result.counts.denominator + excludedTotal(result.counts)).toBe(result.counts.universe);
    expect(result.counts.gainers + result.counts.losers).toBe(result.counts.qualified);
  });

  it('computes percent change in integer cents', () => {
    expect(changePercentFromCents(1_010, 1_000)).toBe(1);
    expect(changePercentFromCents(3_333, 9_999)).toBe(-66.67);
    expect(changePercentFromCents(100, 0)).toBeNaN();
  });
});

describe('outcome', () => {
  const run = (
    current: Record<string, number>,
    base: Record<string, number>,
    paths: Record<string, PathPoint[]> = {}
  ) => select([source('tcgdex', AS_OF, current, [[BASE, base]])], paths);

  it('is a real zero when fresh endpoints were compared and nothing reached the floor', () => {
    const { counts } = run({ a: 1_005, b: 2_000 }, { a: 1_000, b: 2_000 });
    expect(outcomeFromCounts(counts, { hasAsOf: true, hasBaseline: true })).toBe('real_zero');
  });

  it('is no qualifying rows when every move was rejected', () => {
    const { counts } = run(
      { a: 3_000 },
      { a: 1_000 },
      {
        [pathKey('a', 'tcgdex')]: [
          { date: BASE, cents: 1_000 },
          { date: '2026-03-18', cents: 1_000 },
          { date: AS_OF, cents: 3_000 },
        ],
      }
    );
    expect(counts.qualified).toBe(0);
    expect(outcomeFromCounts(counts, { hasAsOf: true, hasBaseline: true })).toBe('no_qualifying');
  });

  it('separates an empty feed, a missing baseline and real movers', () => {
    const empty = select([], {});
    expect(outcomeFromCounts(empty.counts, { hasAsOf: false, hasBaseline: false })).toBe('no_data');
    const some = run({ a: 1_000 }, {});
    expect(outcomeFromCounts(some.counts, { hasAsOf: true, hasBaseline: false })).toBe(
      'no_baseline'
    );
    const moved = run(
      { a: 1_300 },
      { a: 1_000 },
      {
        [pathKey('a', 'tcgdex')]: steadyPath(1_000, 1_300, BASE, 7),
      }
    );
    expect(outcomeFromCounts(moved.counts, { hasAsOf: true, hasBaseline: true })).toBe('movers');
  });
});
