import { describe, expect, it } from 'vitest';
import type { MoneyFlowEra, MoneyFlowFinish, MoneyFlowSpecial } from '@tcgtracker/shared';
import type {
  MoneyFlowMarket,
  MoneyFlowMember,
  MoneyFlowPayload,
} from '../../../../services/moneyFlowApi';
import type { MoverMarketStatus } from '../../../../services/moversApi';
import {
  breadthOf,
  contributionOf,
  exclusionsOf,
  flowRows,
  inScope,
  isPartial,
  MOVE_SCALE,
  moveSizeOf,
  overviewNotice,
  printScopeKeys,
  rankMoves,
  scopeRows,
  segmentLines,
  summaryBreadth,
  type ScopeSets,
} from '../overview';
import type { MoneyFlowCohort } from '@tcgtracker/shared';
import { moneyFlowFailureCopy } from '../../hooks/useMoneyFlow';

function row(
  key: string,
  previousCents: number,
  currentCents: number,
  extra: Partial<{
    era: MoneyFlowEra;
    finish: MoneyFlowFinish;
    specials: MoneyFlowSpecial[];
    setId: string;
    cardId: string | null;
    variant: string | null;
  }> = {}
): MoneyFlowMember {
  const moveCents = currentCents - previousCents;
  return {
    key,
    cardId: extra.cardId === undefined ? key : extra.cardId,
    name: key,
    setId: extra.setId ?? 'swsh7',
    setName: 'Evolving Skies',
    finish: extra.finish ?? 'raw',
    variant: extra.variant ?? null,
    era: extra.era ?? 'modern',
    specials: extra.specials ?? [],
    previousCents,
    currentCents,
    moveCents,
    changePercent: Math.round((moveCents / previousCents) * 10000) / 100,
  };
}

// A fixed window: three risers, two fallers, one unchanged print.
const ROWS: MoneyFlowMember[] = [
  row('swsh7-215', 108035, 148200, { finish: 'raw' }), // +$401.65, +37.18%
  row('swsh7-209', 47414, 63963, { finish: 'psa10' }), // +$165.49, +34.9%
  row('swsh7-94', 4630, 4800), // +$1.70, +3.67%
  row('base1-4', 633601, 610000, { era: 'vintage', setId: 'base1' }), // -$236.01, -3.72%
  row('base1-2', 1200, 1000, { era: 'vintage', setId: 'base1' }), // -$2.00, -16.67%
  row('swsh7-150', 2500, 2500), // unchanged
];

function status(partial: Partial<MoverMarketStatus> & { excluded?: Record<string, number> }) {
  const { excluded, ...rest } = partial;
  return {
    status: 'healthy',
    outcome: 'movers',
    freshness: {
      state: 'current',
      asOfDate: '2026-12-18',
      ageDays: 0,
      staleAfterDays: 2,
      marketDay: '2026-12-18',
    },
    coverage: 'complete',
    window: {
      requestedDays: 30,
      minElapsedDays: 24,
      maxElapsedDays: 39,
      baselineDate: '2026-11-18',
      elapsedDays: 30,
    },
    snapshots: [],
    counts: {
      universe: 414,
      denominator: 164,
      unchanged: 3,
      belowMoveFloor: 78,
      qualified: 83,
      gainers: 41,
      losers: 42,
      movedBeforeQuality: 83,
      excluded: excluded ?? { below_price_floor: 248, no_baseline: 2, cliff: 0 },
    },
    floor: {
      minPrice: 1,
      minAbsDollar: 1,
      belowPriceFloor: 248,
      belowMoveFloor: 78,
      requestedMinPrice: null,
      hiddenByRequestedFloor: 0,
    },
    dataVersion: 'v1',
    computedAt: '2026-12-18T15:25:33.065Z',
    computeMs: 191,
    refresh: { inProgress: false, retryAfterMs: null },
    ...rest,
  } as MoverMarketStatus;
}

function market(partial: Partial<MoneyFlowMarket> = {}): MoneyFlowMarket {
  return {
    status: 'healthy',
    bases: {
      raw: status({}),
      psa10: status({
        counts: {
          universe: 30,
          denominator: 29,
          unchanged: 0,
          belowMoveFloor: 3,
          qualified: 26,
          gainers: 12,
          losers: 14,
          movedBeforeQuality: 26,
          excluded: { no_baseline: 1 },
        },
        floor: {
          minPrice: 10,
          minAbsDollar: 2,
          belowPriceFloor: 0,
          belowMoveFloor: 3,
          requestedMinPrice: null,
          hiddenByRequestedFloor: 0,
        },
      }),
    },
    dataVersion: 'flow',
    computedAt: '2026-12-18T16:13:02.727Z',
    computeMs: 208,
    refresh: { inProgress: false, retryAfterMs: null },
    ...partial,
  };
}

function payload(members: MoneyFlowMember[], extra: Partial<MoneyFlowPayload> = {}) {
  return {
    days: 30,
    date: '2026-12-18',
    generatedAt: '2026-12-18T16:13:02.727Z',
    headline: {
      summary: '',
      intoLabels: [],
      outLabels: [],
      windowDays: 30,
      asOfDate: '2026-12-18',
      rawSampleSize: members.filter((m) => m.finish === 'raw').length,
      slabSampleSize: members.filter((m) => m.finish === 'psa10').length,
      filteredOutCount: 4,
    },
    summary: {
      chasedSharePct: 0,
      cooledSharePct: 0,
      medianMovePct: null,
      risingCount: 0,
      fallingCount: 0,
      flatCount: 0,
      trackedCount: members.length,
      strongestLabel: null,
      strongestMovePct: null,
      weakestLabel: null,
      weakestMovePct: null,
    },
    breadthBuckets: [],
    insights: [],
    eras: [],
    finishes: [],
    eraFinishes: [],
    specials: [],
    rotationInto: [],
    rotationOut: [],
    mostActive: [],
    topGainers: [],
    topLosers: [],
    members,
    membersTotal: members.length,
    ...extra,
  } as MoneyFlowPayload;
}

const notice = (over: Partial<Parameters<typeof overviewNotice>[0]>) =>
  overviewNotice({
    gameLabel: 'Pokémon',
    days: 30,
    data: null,
    market: null,
    computing: false,
    unsupported: false,
    slow: false,
    failure: null,
    saved: null,
    ...over,
  });

describe('breadth', () => {
  it('counts risers, fallers and unchanged prints over the same denominator', () => {
    const b = breadthOf(ROWS);
    expect([b.rising, b.falling, b.flat, b.total]).toEqual([3, 2, 1, 6]);
    expect(b.risingPct).toBe(50);
    expect(b.fallingPct).toBe(33.3);
    expect(b.flatPct).toBe(16.7);
    // Median of the five prints that moved: -16.67, -3.72, 3.67, 34.9, 37.18.
    expect(b.medianMovePct).toBe(3.67);
    const byKey = Object.fromEntries(b.buckets.map((x) => [x.key, x.count]));
    expect(byKey).toEqual({
      lt_n10: 1,
      n10_n5: 0,
      n5_0: 1,
      flat: 1,
      '0_5': 1,
      '5_10': 0,
      gt_10: 2,
    });
    expect(b.buckets.reduce((n, x) => n + x.count, 0)).toBe(b.total);
  });

  it('adds flat prints an older server only reports as a count', () => {
    const b = breadthOf(ROWS.slice(0, 5), 4);
    expect(b.flat).toBe(4);
    expect(b.total).toBe(9);
  });
});

describe('segment contribution', () => {
  it('lists the exact rows behind a segment, largest dollar move first, summing to the cent', () => {
    const c = contributionOf(ROWS, { era: 'modern' });
    expect(c.rows.map((r) => r.key)).toEqual(['swsh7-215', 'swsh7-209', 'swsh7-94', 'swsh7-150']);
    expect(c.upCents).toBe(40165 + 16549 + 170);
    expect(c.downCents).toBe(0);
    expect(c.netCents).toBe(56884);
    expect(c.rows[0].sharePct).toBe(70.6);
  });

  it('nets rises against falls and shares the gross movement', () => {
    const c = contributionOf(ROWS, null);
    expect(c.count).toBe(6);
    expect(c.upCents).toBe(56884);
    expect(c.downCents).toBe(-23601 - 200);
    expect(c.netCents).toBe(56884 - 23801);
    const total = c.rows.reduce((n, r) => n + r.sharePct, 0);
    expect(Math.abs(total - 100)).toBeLessThan(0.3);
  });

  it('keeps an era-and-finish segment to its own rows', () => {
    const c = contributionOf(ROWS, { era: 'modern', finish: 'psa10' });
    expect(c.rows.map((r) => r.key)).toEqual(['swsh7-209']);
  });
});

describe('dollar-large versus percent-large', () => {
  it('separates an economically large move from a high percent on a cheap card', () => {
    expect(moveSizeOf(ROWS[0], MOVE_SCALE)).toBe('both'); // +$401.65, +37.2%
    expect(moveSizeOf(ROWS[4], MOVE_SCALE)).toBe('percent'); // -$2.00, -16.7%
    expect(moveSizeOf(ROWS[3], MOVE_SCALE)).toBe('dollars'); // -$236.01, -3.7%
    expect(moveSizeOf(ROWS[2], MOVE_SCALE)).toBe('small'); // +$1.70, +3.7%
  });

  it('draws the dollar line at exactly $25 and the percent line at exactly 10%', () => {
    expect(moveSizeOf(row('a', 10000, 12499), MOVE_SCALE)).toBe('percent');
    expect(moveSizeOf(row('b', 100000, 102500), MOVE_SCALE)).toBe('dollars');
    expect(moveSizeOf(row('c', 1000, 1100), MOVE_SCALE)).toBe('percent');
    expect(moveSizeOf(row('d', 1000, 1099), MOVE_SCALE)).toBe('small');
  });

  it('ranks the same rows differently by dollars and by percent', () => {
    expect(rankMoves(ROWS, 'down', 'dollars').map((r) => r.key)).toEqual(['base1-4', 'base1-2']);
    expect(rankMoves(ROWS, 'down', 'percent').map((r) => r.key)).toEqual(['base1-2', 'base1-4']);
  });
});

describe('scope', () => {
  const sets: ScopeSets = {
    owned: new Set(['swsh7-215']),
    wanted: new Set(['base1-4']),
    startedSets: new Set(['swsh7']),
  };
  it('narrows to holdings, wishlist or missing cards from started sets', () => {
    expect(scopeRows(ROWS, 'holdings', sets).map((r) => r.key)).toEqual(['swsh7-215']);
    expect(scopeRows(ROWS, 'wishlist', sets).map((r) => r.key)).toEqual(['base1-4']);
    expect(scopeRows(ROWS, 'missing', sets).map((r) => r.key)).toEqual([
      'swsh7-209',
      'swsh7-94',
      'swsh7-150',
    ]);
    expect(scopeRows(ROWS, 'all', sets)).toHaveLength(6);
  });
  it('cannot place a print without a card id in a collector scope', () => {
    expect(inScope(row('x', 100, 200, { cardId: null }), 'missing', sets)).toBe(false);
  });
});

describe('exclusions and coverage', () => {
  it('says how many prints were left out, why, and what the price floor removed', () => {
    const data = payload(ROWS, {
      summary: { ...payload(ROWS).summary, trackedCount: 139 },
      headline: { ...payload(ROWS).headline, filteredOutCount: 4 },
    });
    const e = exclusionsOf(data, market());
    expect(e.bases.map((b) => b.basis)).toEqual(['raw', 'psa10']);
    expect(e.bases[0].exclusions).toEqual([
      { reason: 'below_price_floor', label: 'Priced under $1', count: 248 },
      { reason: 'no_baseline', label: 'No price near the start of the window', count: 2 },
    ]);
    expect(e.bases[0].baselineDate).toBe('2026-11-18');
    expect(e.bases[0].elapsedDays).toBe(30);
    // 164 + 29 compared, 139 tracked, 4 bulk: 50 compared prints sit under the overview floor.
    expect(e.belowOverviewFloor).toBe(50);
    expect(isPartial(e)).toBe(false);
  });

  it('flags a partial-coverage day and dates the read to the complete days', () => {
    const raw = status({
      coverage: 'partial',
      freshness: {
        state: 'current',
        asOfDate: '2026-12-17',
        ageDays: 1,
        staleAfterDays: 2,
        marketDay: '2026-12-18',
      },
      snapshots: [
        {
          source: 'tcgcsv',
          label: 'TCGplayer daily price file',
          role: 'used',
          reason: null,
          asOfDate: '2026-12-17',
          baselineDate: '2026-11-17',
          elapsedDays: 30,
          latestSeenDate: '2026-12-18',
          carriedForwardDays: 0,
          incompleteDays: 1,
          newestIncompleteCoverage: 0.62,
          uncomparableDays: 0,
          basisBreakDate: null,
          coverage: 1,
          rowCount: 400,
          nearestEarlierDate: null,
        },
      ],
    });
    const m = market({ status: 'partial', bases: { raw, psa10: null } });
    const data = payload(ROWS);
    const e = exclusionsOf(data, m);
    expect(isPartial(e)).toBe(true);
    expect(e.bases[0].newestIncompleteCoverage).toBe(0.62);
    // Only one basis reported, so the floor effect cannot be told: unknown, never 0.
    expect(e.belowOverviewFloor).toBeNull();
    const n = notice({ data, market: m });
    expect(n?.kind).toBe('partial');
    expect(n?.detail).toMatch(/62% of prints/);
    expect(n?.detail).toMatch(/Dec 17/);
  });

  it('reads a window with no qualifying rows as unknown shares, not a flat market', () => {
    const data = payload([]);
    const b = breadthOf(flowRows(data).rows);
    expect(b.total).toBe(0);
    expect(b.risingPct).toBeNull();
    expect(b.medianMovePct).toBeNull();
    expect(contributionOf([], null).count).toBe(0);
    const n = notice({ data, market: market({ status: 'no_qualifying' }) });
    expect(n?.kind).toBe('no_qualifying');
    expect(n?.detail).toMatch(/not a flat market/);
  });

  it('answers an unsupported game without figures', () => {
    const n = notice({ gameLabel: 'One Piece', unsupported: true });
    expect(n?.kind).toBe('unsupported');
    expect(n?.title).toMatch(/One Piece/);
  });
});

describe('older servers', () => {
  it('rebuilds rows from the ranked tapes and says the list is incomplete when it is', () => {
    const data = payload([], {
      members: undefined,
      membersTotal: undefined,
      topGainers: [
        {
          id: 'a',
          productName: 'Umbreon VMAX',
          changePercent: 37.18,
          currentPrice: 1482,
          previousPrice: 1080.35,
          absDollarMove: 401.65,
          imageSmall: null,
          imageLarge: null,
          cardId: 'swsh7-215',
          setName: 'Evolving Skies',
          finish: 'raw',
          era: 'modern',
          segmentLabel: 'Modern · Raw',
          specials: [],
        },
      ],
      summary: { ...payload([]).summary, trackedCount: 3, flatCount: 1 },
    });
    const r = flowRows(data);
    expect(r.rows[0].moveCents).toBe(40165);
    expect(r.complete).toBe(false);
    expect(r.unlistedFlat).toBe(1);
  });
});

describe('dated states', () => {
  it('shows the saved copy with its date while the service is slow', () => {
    const saved = { savedAt: '2026-12-18T16:40:00.000Z', data: payload(ROWS) };
    const n = notice({ slow: true, saved });
    expect(n?.kind).toBe('saved');
    // The saved moment is shown in the device's time zone, so the expected day is read there.
    const day = new Date(saved.savedAt).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    expect(n?.title).toContain(`saved on ${day}`);
    expect(n?.detail).toMatch(/5 seconds/);
  });

  it('offers a fallback after five seconds with nothing saved', () => {
    expect(notice({ slow: true })?.kind).toBe('slow');
    expect(notice({})).toBeNull();
  });

  it('dates the figures on screen while a refresh runs', () => {
    const n = notice({
      data: payload(ROWS),
      market: market({ refresh: { inProgress: true, retryAfterMs: null } }),
    });
    expect(n?.kind).toBe('refreshing');
    expect(n?.detail).toMatch(/Dec 18/);
  });

  it('keeps the last overview and says why when a refresh failed', () => {
    const n = notice({
      data: payload(ROWS),
      failure: 'The price service took too long to answer.',
    });
    expect(n?.kind).toBe('stale');
    expect(n?.title).toMatch(/Dec 18/);
  });

  it('tells healthy, slow, stale, rate-limited, offline and empty reads apart, none as a flat market', () => {
    const offline = moneyFlowFailureCopy({ kind: 'offline', status: null, retryAfterMs: null });
    const limited = moneyFlowFailureCopy({
      kind: 'rate_limited',
      status: 429,
      retryAfterMs: 30_000,
    });
    const cases = {
      healthy: notice({ data: payload(ROWS), market: market() }),
      slow: notice({ slow: true }),
      computing: notice({ computing: true }),
      offline: notice({ failure: offline }),
      offlineSaved: notice({
        failure: offline,
        saved: { savedAt: '2026-12-18T16:40:00.000Z', data: payload(ROWS) },
      }),
      rateLimited: notice({ data: payload(ROWS), market: market(), failure: limited }),
      staleFeed: notice({ data: payload(ROWS), market: market({ status: 'stale' }) }),
      noQualifying: notice({ data: payload([]), market: market({ status: 'no_qualifying' }) }),
      realZero: notice({ data: payload([]), market: market({ status: 'real_zero' }) }),
    };
    expect(cases.healthy).toBeNull();
    expect(cases.slow?.kind).toBe('slow');
    expect(cases.computing?.kind).toBe('computing');
    expect(cases.offline?.kind).toBe('unavailable');
    expect(cases.offline?.detail).toMatch(/could not be reached.*not a flat market/);
    expect(cases.offlineSaved?.kind).toBe('saved');
    expect(cases.offlineSaved?.detail).toMatch(/could not be reached/);
    expect(cases.rateLimited?.kind).toBe('stale');
    expect(cases.rateLimited?.detail).toMatch(/limiting requests; try again in about 30 seconds/);
    expect(cases.staleFeed?.kind).toBe('stale');
    expect(cases.staleFeed?.title).toBe('Newest prices have not fully arrived');
    expect(cases.noQualifying?.kind).toBe('no_qualifying');
    expect(cases.realZero?.kind).toBe('real_zero');
    // Every state reads differently, so none can pass for another.
    const titles = Object.values(cases)
      .filter((n) => n !== null)
      .map((n) => n!.title);
    expect(new Set(titles).size).toBe(titles.length);
    for (const t of titles) expect(t).not.toMatch(/flat|unchanged|no movement/i);
  });
});

describe('a read whose rows are only its largest moves', () => {
  const bucket = (key: string, count: number) => ({
    key,
    label: key,
    minPct: null,
    maxPct: null,
    count,
    sharePct: 0,
  });

  it('takes breadth from the server counts, unchanged prints included', () => {
    const data = payload(ROWS.slice(0, 2), {
      membersTotal: 1000,
      summary: {
        ...payload(ROWS).summary,
        risingCount: 480,
        fallingCount: 470,
        flatCount: 50,
        trackedCount: 1000,
        medianMovePct: 0.4,
      },
      breadthBuckets: [
        bucket('lt_n10', 100),
        bucket('n10_n5', 120),
        bucket('n5_0', 250),
        bucket('flat', 50),
        bucket('0_5', 300),
        bucket('5_10', 100),
        bucket('gt_10', 80),
      ],
    });
    expect(flowRows(data).complete).toBe(false);
    const b = summaryBreadth(data);
    expect([b.rising, b.flat, b.falling, b.total]).toEqual([480, 50, 470, 1000]);
    expect(b.risingPct).toBe(48);
    expect(b.medianMovePct).toBe(0.4);
    expect(b.buckets.map((x) => [x.key, x.label, x.count, x.sharePct])).toEqual([
      ['lt_n10', 'Down 10% or more', 100, 10],
      ['n10_n5', 'Down 5 to 10%', 120, 12],
      ['n5_0', 'Down under 5%', 250, 25],
      ['flat', 'Unchanged', 50, 5],
      ['0_5', 'Up under 5%', 300, 30],
      ['5_10', 'Up 5 to 10%', 100, 10],
      ['gt_10', 'Up 10% or more', 80, 8],
    ]);
    // The listed rows alone would have said two rose and none were unchanged.
    expect(breadthOf(flowRows(data).rows).rising).toBe(2);
  });

  it('keeps an older server’s own bucket labels rather than relabelling them', () => {
    const data = payload(ROWS.slice(0, 1), {
      membersTotal: 10,
      summary: { ...payload(ROWS).summary, risingCount: 6, fallingCount: 4, trackedCount: 10 },
      breadthBuckets: [
        { ...bucket('0_5', 6), label: '0–5%' },
        { ...bucket('n5_0', 4), label: '−5–0%' },
      ],
    });
    expect(summaryBreadth(data).buckets.map((x) => [x.label, x.count])).toEqual([
      ['0–5%', 6],
      ['−5–0%', 4],
    ]);
  });

  it('sizes segments from the server totals and still opens the listed rows', () => {
    const cohort = {
      id: 'era_finish:vintage|raw',
      kind: 'era_finish',
      key: 'vintage|raw',
      label: 'Vintage · Raw',
      era: 'vintage',
      finish: 'raw',
      sampleSize: 40,
      netDollarMove: -812.34,
      medianReturnPct: -1.25,
      exemplars: [],
    } as unknown as MoneyFlowCohort;
    const [whole] = segmentLines([cohort], ROWS, true);
    expect(whole).toMatchObject({ count: 40, listed: 2, netCents: -81234, medianPct: -1.25 });
    // From the rows on hand: two vintage raw prints, -$236.01 and -$2.00.
    const [listed] = segmentLines([cohort], ROWS, false);
    expect(listed).toMatchObject({ count: 2, listed: 2, netCents: -23801 });
  });
});

describe('exact exclusions', () => {
  it('uses the server breakdown and accounts for every compared series once', () => {
    const data = payload(ROWS, {
      summary: { ...payload(ROWS).summary, trackedCount: 139 },
      headline: { ...payload(ROWS).headline, filteredOutCount: 4 },
      otherGameExcluded: 9,
      overviewExcluded: {
        belowFloor: { raw: 30, psa10: 6 },
        slabFinishesMerged: 3,
        duplicates: 2,
      },
    });
    const e = exclusionsOf(data, market());
    expect(e.exact).toEqual({
      belowFloorRaw: 30,
      belowFloorPsa10: 6,
      slabFinishesMerged: 3,
      duplicates: 2,
    });
    expect(e.belowOverviewFloor).toBe(36);
    const compared = e.bases.reduce((n, b) => n + (b.compared ?? 0), 0);
    // 164 raw + 29 PSA 10 compared = 139 tracked + 4 bulk + 9 other game + 36 under the floors + 3 merged + 2 repeats.
    expect(compared).toBe(
      e.tracked +
        e.bulkDropped +
        e.otherGame +
        36 +
        e.exact!.slabFinishesMerged +
        e.exact!.duplicates
    );
  });

  it('treats a damaged breakdown as unknown, never as zero', () => {
    const data = payload(ROWS, {
      overviewExcluded: { belowFloor: { raw: -1, psa10: 2 }, slabFinishesMerged: 0, duplicates: 0 },
    } as Partial<MoneyFlowPayload>);
    expect(exclusionsOf(data, null).exact).toBeNull();
    expect(exclusionsOf(data, null).belowOverviewFloor).toBeNull();
  });
});

describe('collector scopes by exact print', () => {
  const sets = (owned: string[][], wanted: string[][] = []): ScopeSets => ({
    owned: new Set(owned.map(([id]) => id)),
    wanted: new Set(wanted.map(([id]) => id)),
    startedSets: new Set(),
    ownedPrints: new Set(
      owned.flatMap(([cardId, finish, grade]) =>
        printScopeKeys({
          cardId,
          finish: finish || null,
          grade: grade ? { company: 'PSA', grade } : null,
        })
      )
    ),
    wantedPrints: new Set(
      wanted.flatMap(([cardId, finish]) => printScopeKeys({ cardId, finish: finish || null }))
    ),
  });
  const charizard1st = row('base1-4|1st', 633601, 680400, {
    cardId: 'base1-4',
    variant: '1st Edition Holofoil',
  });
  const charizardUnl = row('base1-4|unl', 45000, 47000, {
    cardId: 'base1-4',
    variant: 'Unlimited Holofoil',
  });
  const charizard10 = row('psa10:base1-4', 1475022, 1166400, {
    cardId: 'base1-4',
    finish: 'psa10',
  });
  const older = row('base1-4|old', 45000, 47000, { cardId: 'base1-4' });

  it('matches a held raw finish to its own row only', () => {
    const held = sets([['base1-4', 'unlimitedHolofoil']]);
    expect(inScope(charizardUnl, 'holdings', held)).toBe(true);
    expect(inScope(charizard1st, 'holdings', held)).toBe(false);
    expect(inScope(charizard10, 'holdings', held)).toBe(false);
  });

  it('matches a PSA 10 slab to the PSA 10 row, and another grade to nothing', () => {
    expect(inScope(charizard10, 'holdings', sets([['base1-4', '', '10']]))).toBe(true);
    expect(inScope(charizardUnl, 'holdings', sets([['base1-4', '', '10']]))).toBe(false);
    expect(inScope(charizard10, 'holdings', sets([['base1-4', '', '9']]))).toBe(false);
    expect(inScope(charizard10, 'holdings', sets([['base1-4', '', 'GEM MT 10']]))).toBe(true);
    expect(
      printScopeKeys({ cardId: 'base1-4', finish: null, grade: { company: 'BGS', grade: '10' } })
    ).toEqual([]);
    expect(
      printScopeKeys({ cardId: 'base1-4', finish: null, grade: { company: 'psa', grade: '8.5' } })
    ).toEqual([]);
  });

  it('lets a copy or want with no stated finish match any raw finish of the card', () => {
    const any = sets([['base1-4', '']], [['base1-4', '']]);
    expect(inScope(charizard1st, 'holdings', any)).toBe(true);
    expect(inScope(charizardUnl, 'wishlist', any)).toBe(true);
    expect(inScope(charizard10, 'wishlist', any)).toBe(false);
  });

  it('places a row whose finish the server did not name by its card alone', () => {
    expect(inScope(older, 'holdings', sets([['base1-4', 'unlimitedHolofoil']]))).toBe(true);
    expect(inScope(older, 'holdings', sets([['base1-2', 'holofoil']]))).toBe(false);
  });
});
