import { describe, expect, it } from 'vitest';
import { describeMovers, formatMarketDay, moverSpan, type MoverViewInput } from '../topMovers';
import type {
  MoverMarketStatus,
  MoverSourceSnapshot,
  MoversFailure,
  MoversResult,
  TopMoverEntry,
} from '../../services/moversApi';

// Noon on 2026-03-20, local time, so "this year" holds in every time zone.
const NOW = new Date(2026, 2, 20, 12, 0, 0).getTime();

const snapshot = (overrides: Partial<MoverSourceSnapshot> = {}): MoverSourceSnapshot => ({
  source: 'tcgcsv',
  label: 'TCGplayer daily price file',
  role: 'used',
  reason: null,
  asOfDate: '2026-03-20',
  baselineDate: '2026-03-13',
  elapsedDays: 7,
  latestSeenDate: '2026-03-20',
  carriedForwardDays: 0,
  incompleteDays: 0,
  newestIncompleteCoverage: null,
  uncomparableDays: 0,
  basisBreakDate: null,
  coverage: 1,
  rowCount: 60,
  nearestEarlierDate: null,
  ...overrides,
});

const market = (
  status: MoverMarketStatus['status'],
  overrides: Partial<MoverMarketStatus> = {}
): MoverMarketStatus => ({
  status,
  outcome: status,
  freshness: {
    state: 'current',
    asOfDate: '2026-03-20',
    ageDays: 0,
    staleAfterDays: 2,
    marketDay: '2026-03-20',
  },
  coverage: 'complete',
  window: {
    requestedDays: 7,
    minElapsedDays: 5,
    maxElapsedDays: 10,
    baselineDate: '2026-03-13',
    elapsedDays: 7,
  },
  snapshots: [snapshot()],
  counts: {
    universe: 60,
    denominator: 40,
    unchanged: 30,
    belowMoveFloor: 10,
    qualified: 0,
    gainers: 0,
    losers: 0,
    movedBeforeQuality: 0,
    excluded: {
      source_carried_forward: 0,
      source_incomplete: 0,
      source_lagging: 0,
      source_no_baseline: 0,
      below_price_floor: 12,
    },
  },
  floor: {
    minPrice: 1,
    minAbsDollar: 1,
    belowPriceFloor: 12,
    belowMoveFloor: 10,
    requestedMinPrice: null,
    hiddenByRequestedFloor: 0,
  },
  dataVersion: 'v1',
  computedAt: '2026-03-20T12:00:00.000Z',
  computeMs: 10,
  refresh: { inProgress: false, retryAfterMs: null },
  ...overrides,
});

const mover = { productName: 'Pikachu', changePercent: 20 } as unknown as TopMoverEntry;

const answered = (
  status: MoverMarketStatus | undefined,
  rows = 0,
  failure: MoversFailure | null = null
): MoverViewInput => {
  const result: MoversResult = {
    data: {
      date: status?.freshness.asOfDate ?? null,
      days: 7,
      gainers: Array.from({ length: rows }, () => mover),
      losers: [],
      market: status,
    },
    origin: failure ? 'cache' : 'live',
    fetchedAt: NOW - 60_000,
    failure,
    computing: false,
    retryAfterMs: null,
  };
  return { result, loading: false, slow: false };
};

const failedWithNothing = (failure: MoversFailure): MoverViewInput => ({
  result: {
    data: null,
    origin: 'none',
    fetchedAt: null,
    failure,
    computing: false,
    retryAfterMs: failure.retryAfterMs,
  },
  loading: false,
  slow: false,
});

const read = (input: MoverViewInput, shownCount = 0) =>
  describeMovers(input, { gameLabel: 'Pokémon', shownCount, now: NOW });

const stale = (status: MoverMarketStatus['status'], overrides: Partial<MoverMarketStatus> = {}) =>
  market(status, {
    freshness: {
      state: 'stale',
      asOfDate: '2026-03-10',
      ageDays: 10,
      staleAfterDays: 2,
      marketDay: '2026-03-20',
    },
    window: {
      requestedDays: 7,
      minElapsedDays: 5,
      maxElapsedDays: 10,
      baselineDate: '2026-03-03',
      elapsedDays: 7,
    },
    snapshots: [
      snapshot({
        asOfDate: '2026-03-10',
        baselineDate: '2026-03-03',
        latestSeenDate: '2026-03-20',
        carriedForwardDays: 10,
      }),
    ],
    ...overrides,
  });

describe('market dates', () => {
  it('prints a date-only value as written, whatever the time zone', () => {
    expect(formatMarketDay('2026-03-01', NOW)).toBe('Mar 1');
    expect(formatMarketDay('2025-12-31', NOW)).toBe('Dec 31, 2025');
    expect(formatMarketDay(null, NOW)).toBe('an unknown date');
  });

  it('states the two days compared and the days actually between them', () => {
    expect(moverSpan('2026-03-11', '2026-03-20', 9, NOW)).toBe('Mar 11 to Mar 20 (9 days)');
    expect(moverSpan(null, '2026-03-20', null, NOW)).toBeNull();
  });
});

describe('what a mover surface says', () => {
  it('gives every state its own kind', () => {
    const kinds = [
      read({ result: null, loading: true, slow: false }).kind,
      read({ result: null, loading: true, slow: true, waitingSince: NOW - 5000 }).kind,
      read({ result: null, loading: true, slow: true, computing: true }).kind,
      read(answered(market('healthy'), 3), 3).kind,
      read(answered(market('partial', { coverage: 'partial' }), 3), 3).kind,
      read(answered(stale('stale'), 3), 3).kind,
      read(answered(market('real_zero'))).kind,
      read(answered(market('no_qualifying'))).kind,
      read(answered(market('no_baseline'))).kind,
      read(answered(market('no_data'))).kind,
      read(answered(market('unsupported'))).kind,
      read(failedWithNothing({ kind: 'offline', status: 530, retryAfterMs: null })).kind,
      read(failedWithNothing({ kind: 'rate_limited', status: 429, retryAfterMs: 7000 })).kind,
      read(failedWithNothing({ kind: 'timeout', status: null, retryAfterMs: null })).kind,
      read(failedWithNothing({ kind: 'server', status: 500, retryAfterMs: null })).kind,
    ];
    expect(kinds).toEqual([
      'loading',
      'slow',
      'computing',
      'healthy',
      'partial',
      'stale',
      'real_zero',
      'no_qualifying',
      'no_baseline',
      'no_data',
      'unsupported',
      'offline',
      'rate_limited',
      'timeout',
      'error',
    ]);
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it('dates a healthy ranking with both days and stays quiet otherwise', () => {
    const view = read(answered(market('healthy'), 3), 3);
    expect(view).toMatchObject({
      tone: 'quiet',
      title: null,
      asOfDate: '2026-03-20',
      baselineDate: '2026-03-13',
      elapsedDays: 7,
      span: 'Mar 13 to Mar 20 (7 days)',
      fromCache: false,
    });
    expect(view.floorNote).toBe('Left out: 12 prints under $1, 10 moves smaller than $1.');
  });

  it('says how old a stale ranking is and why nothing newer counts', () => {
    const view = read(answered(stale('stale'), 3), 3);
    expect(view.title).toBe('Prices are 10 days old');
    expect(view.detail).toContain('The last complete price update is Mar 10.');
    expect(view.detail).toContain('10 later days from TCGplayer daily price file only repeat');
  });

  it('never calls a market quiet today when the comparison it has is days old', () => {
    const view = read(answered(stale('real_zero')));
    expect(view.kind).toBe('real_zero');
    expect(view.detail).toContain('between Mar 3 and Mar 10');
    expect(view.detail).toContain('These prices are 10 days old');
    expect(view.detail).toContain('only repeat');

    const fresh = read(answered(market('real_zero')));
    expect(fresh.detail).toContain('40 prints compared between Mar 13 and Mar 20');
    expect(fresh.detail).toContain('30 did not change and 10 moved by less than $1');
    expect(fresh.detail).not.toContain('old');
  });

  it('carries the age onto a stale ranking whose rows were all filtered out or rejected', () => {
    expect(read(answered(stale('no_qualifying'))).detail).toContain('These prices are 10 days old');
    const hidden = read(
      answered(
        stale('stale', {
          floor: {
            minPrice: 1,
            minAbsDollar: 1,
            belowPriceFloor: 0,
            belowMoveFloor: 0,
            requestedMinPrice: 5,
            hiddenByRequestedFloor: 4,
          },
        })
      )
    );
    expect(hidden.title).toBe('No movers over $5');
    expect(hidden.detail).toContain('4 movers');
    expect(hidden.detail).toContain('These prices are 10 days old');
  });

  it('names the feed that was left out of a partial ranking', () => {
    const view = read(
      answered(
        market('partial', {
          coverage: 'partial',
          snapshots: [
            snapshot(),
            snapshot({ source: 'tcgdex', label: 'TCGdex', role: 'excluded', reason: 'lagging' }),
          ],
          counts: {
            ...market('partial').counts!,
            excluded: {
              source_carried_forward: 0,
              source_incomplete: 0,
              source_lagging: 9,
              source_no_baseline: 0,
            },
          },
        }),
        3
      ),
      3
    );
    expect(view.detail).toContain('9 of 60 prints priced on Mar 20 only have prices from TCGdex');
  });

  it('explains a missing baseline with the band it looked in and the nearest earlier day', () => {
    const view = read(
      answered(
        market('no_baseline', {
          window: {
            requestedDays: 30,
            minElapsedDays: 24,
            maxElapsedDays: 39,
            baselineDate: null,
            elapsedDays: null,
          },
          snapshots: [snapshot({ baselineDate: null, nearestEarlierDate: '2026-01-02' })],
        })
      )
    );
    expect(view.detail).toContain('Prices are in for Mar 20');
    expect(view.detail).toContain('24 to 39 days');
    expect(view.detail).toContain('The closest earlier one is Jan 2.');
    expect(view.span).toBeNull();
  });

  it('does not guess why an older server sent an empty list', () => {
    const view = read(answered(undefined));
    expect(view.kind).toBe('no_data');
    expect(view.title).toBe('No movers came back');
    expect(view.detail).not.toMatch(/on file|did not move|unchanged/i);
  });

  it('keeps the saved copy dated behind a failure and offers a retry', () => {
    const view = read(
      answered(market('healthy'), 3, { kind: 'offline', status: 530, retryAfterMs: null }),
      3
    );
    expect(view).toMatchObject({ kind: 'offline', tone: 'problem', fromCache: true });
    expect(view.canRetry).toBe(true);
    expect(view.detail).toContain('gateway error (530)');
    expect(view.detail).toContain('prices as of Mar 20');

    const nothing = read(
      failedWithNothing({ kind: 'rate_limited', status: 429, retryAfterMs: 7000 })
    );
    expect(nothing.fromCache).toBe(false);
    expect(nothing.detail).toContain('wait 7 seconds');
    expect(nothing.detail).toContain('There is no saved copy to show.');
  });

  it('tells a ranking that never finished building from a slow request', () => {
    const building = read(failedWithNothing({ kind: 'timeout', status: 202, retryAfterMs: null }));
    const slowRequest = read(
      failedWithNothing({ kind: 'timeout', status: null, retryAfterMs: null })
    );
    expect(building.title).toBe('The ranking is still being prepared');
    expect(slowRequest.title).toBe('The price service took too long');
  });
});
