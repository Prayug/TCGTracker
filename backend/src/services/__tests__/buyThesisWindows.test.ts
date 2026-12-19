/**
 * Calendar-window helpers and the analysis clock: exact, hand-checked values.
 */

import {
  ageInDays,
  availabilityAt,
  createClock,
  formatDay,
  parseStamp,
  systemClock,
  toDayNumber,
} from '../buyThesis/clock';
import { extractFeatures, quotesKnownAt } from '../buyThesis/features';
import {
  consecutiveMoves,
  describeWindow,
  movingAveragesAsOf,
  priceChangesAsOf,
  recoveryAsOf,
  volatilityAsOf,
  windowQuotes,
  windowTolerance,
  type DailyQuote,
} from '../buyThesis/windows';
import { backtestBuyThesis } from '../buyThesis/backtest';

const D0 = toDayNumber('2026-06-30') as number;

function quote(offset: number, price: number, volume: number | null = null): DailyQuote {
  const day = D0 + offset;
  return { day, date: new Date(day * 86_400_000).toISOString().slice(0, 10), price, volume };
}

describe('analysis clock', () => {
  it('parses the stamp shapes stored in the database', () => {
    expect(parseStamp('2026-06-30')).toEqual({
      ms: Date.UTC(2026, 5, 30),
      day: D0,
      dateOnly: true,
    });
    expect(parseStamp('2026/06/30')?.day).toBe(D0);
    expect(parseStamp('2026-06-30 07:00:15')?.ms).toBe(Date.UTC(2026, 5, 30, 7, 0, 15));
    expect(parseStamp('2026-06-30T07:00:15.000Z')?.dateOnly).toBe(false);
    expect(parseStamp(Date.UTC(2026, 5, 30, 12))?.day).toBe(D0);
    expect(parseStamp('2026-02-31')).toBeNull();
    expect(parseStamp('soon')).toBeNull();
    expect(parseStamp('')).toBeNull();
    expect(parseStamp(null)).toBeNull();
    expect(parseStamp(0)).toBeNull();
  });

  it('treats a bare cutoff date as the end of that day', () => {
    const clock = createClock('2026-06-30');
    expect(clock.asOf).toBe('2026-06-30T23:59:59.999Z');
    expect(clock.asOfDate).toBe('2026-06-30');
    expect(clock.explicit).toBe(true);
    expect(availabilityAt(clock, '2026-06-30 22:00:00')).toBe('known');
    expect(availabilityAt(clock, '2026-07-01 00:00:00')).toBe('after_cutoff');
  });

  it('compares timestamps to the instant and bare dates to the day', () => {
    const clock = createClock('2026-06-30T08:00:00Z');
    expect(availabilityAt(clock, '2026-06-30T07:59:59Z')).toBe('known');
    expect(availabilityAt(clock, '2026-06-30T08:00:01Z')).toBe('after_cutoff');
    expect(availabilityAt(clock, '2026-06-30')).toBe('known');
    expect(availabilityAt(clock, '2026-07-01')).toBe('after_cutoff');
    expect(availabilityAt(clock, undefined)).toBe('undated');
    expect(ageInDays(clock, '2026-06-01')).toBe(29);
    expect(ageInDays(clock, 'nonsense')).toBeNull();
  });

  it('rejects a cutoff that is not a date', () => {
    expect(() => createClock('next tuesday')).toThrow(/not a date/);
  });

  it('reads the system clock only through systemClock, and marks it as not explicit', () => {
    const clock = systemClock(new Date('2026-12-18T10:00:00Z'));
    expect(clock.asOf).toBe('2026-12-18T10:00:00.000Z');
    expect(clock.explicit).toBe(false);
  });

  it('formats days without depending on locale or time zone', () => {
    expect(formatDay(D0)).toBe('30 Jun 2026');
    expect(formatDay(toDayNumber('2026-01-01') as number)).toBe('1 Jan 2026');
  });
});

describe('calendar windows', () => {
  it('takes N calendar days ending on the cutoff, inclusive', () => {
    const series = [quote(-90, 1), quote(-89, 2), quote(-1, 3), quote(0, 4)];
    expect(windowQuotes(series, D0, 90).map((q) => q.price)).toEqual([2, 3, 4]);
    expect(windowQuotes(series, D0, 1).map((q) => q.price)).toEqual([4]);
  });

  it('averages only the quotes inside each window', () => {
    const series = [quote(-60, 10), quote(-20, 20), quote(-3, 40)];
    expect(movingAveragesAsOf(series, D0)).toEqual({ ma7: 40, ma30: 30, ma90: 70 / 3 });
    expect(movingAveragesAsOf(series, D0 + 30)).toEqual({ ma7: null, ma30: null, ma90: 30 });
  });

  it('allows a quarter of the window, at least three days, around each end', () => {
    expect([7, 30, 90, 180, 365].map(windowTolerance)).toEqual([3, 8, 23, 45, 91]);
  });

  it('computes changes between two different quotes near both ends of the window', () => {
    const series = [quote(-31, 100), quote(-8, 110), quote(0, 121)];
    const changes = priceChangesAsOf(series, D0);
    expect(changes.change7d).toBeCloseTo(10, 10);
    expect(changes.change30d).toBeCloseTo(21, 10);
    // Nothing near 90 days back.
    expect(changes.change90d).toBeNull();
  });

  it('returns unknown rather than 0% when the latest quote is the reference quote', () => {
    const series = [quote(-40, 100), quote(-10, 100)];
    const changes = priceChangesAsOf(series, D0);
    // Latest quote is 10 days old: outside the 7-day tolerance, and it is the only quote near day -7.
    expect(changes.change7d).toBeNull();
    // 30 days: latest is 10 days old (tolerance 8) so the change is not reported.
    expect(changes.change30d).toBeNull();
  });

  it('returns unknown when the only earlier quote is too far before the window start', () => {
    const series = [quote(-60, 50), quote(0, 75)];
    expect(priceChangesAsOf(series, D0).change30d).toBeNull();
    // 60 days back sits within the 90-day tolerance of 23 days? No: 90 - 60 = 30 days short.
    expect(priceChangesAsOf(series, D0).change90d).toBeNull();
    expect(priceChangesAsOf([quote(-95, 50), quote(0, 75)], D0).change90d).toBeCloseTo(50, 10);
  });

  it('marks volatility as assumed when fewer than seven quotes fall in 30 days', () => {
    const sparse = [quote(-28, 10), quote(-14, 11), quote(0, 12)];
    expect(volatilityAsOf(sparse, D0).observed).toBe(false);
    const dense = Array.from({ length: 10 }, (_, i) => quote(-9 + i, 10 + (i % 2)));
    expect(volatilityAsOf(dense, D0).observed).toBe(true);
  });

  it('measures days since the bottom in days, not rows', () => {
    // Weekly quotes: the low is 5 rows but 35 days before the cutoff.
    const prices = [50, 52, 51, 53, 50, 49, 48, 47, 46, 30, 40, 42, 43, 44, 45];
    const series = prices.map((p, i) => quote(-(prices.length - 1 - i) * 6, p));
    const recovery = recoveryAsOf(series, D0);
    expect(recovery.daysSinceBottom).toBe(30);
    expect(recovery.recentDrop).toBeCloseTo(((45 - 53) / 53) * 100, 10);
  });

  it('needs fourteen quotes inside 90 days before describing a drop', () => {
    const series = Array.from({ length: 20 }, (_, i) => quote(-i * 30, 100 - i));
    expect(recoveryAsOf(series, D0).recentDrop).toBeNull();
  });

  it('skips moves across a long silence', () => {
    const series = [quote(-30, 10), quote(-10, 20), quote(-9, 22), quote(0, 33)];
    expect(consecutiveMoves(series, 7)).toEqual([{ day: D0 - 9, movePct: 10 }]);
  });

  it('counts a repeated price once and reports how spread the window is', () => {
    const series = [
      quote(-5, 10),
      quote(-4, 10),
      quote(-3, 12),
      quote(-2, 12),
      quote(-1, 10),
      quote(0, 10),
    ];
    const w = describeWindow(series, D0, 90);
    expect(w).toMatchObject({
      windowDays: 90,
      startDate: '2026-04-02',
      endDate: '2026-06-30',
      observations: 6,
      independentObservations: 3,
      distinctPrices: 2,
      firstObservationDate: '2026-06-25',
      lastObservationDate: '2026-06-30',
      concentrated: false,
      modalPrice: 10,
    });
    expect(w.modalShare).toBeCloseTo(4 / 6, 10);
    expect(w.dispersion).toEqual({
      min: 10,
      max: 12,
      iqr: 1.5,
      mad: 0,
      coefficientOfVariationPct: 8.84,
    });
  });

  it('describes an empty window without inventing numbers', () => {
    const w = describeWindow([quote(-200, 10)], D0, 90);
    expect(w).toMatchObject({
      observations: 0,
      independentObservations: 0,
      dispersion: null,
      concentrated: false,
      modalPrice: null,
    });
  });
});

describe('quotes known at the cutoff', () => {
  const clock = createClock('2026-06-30');

  it('keeps one quote per day and counts what it leaves out', () => {
    const { series, availability } = quotesKnownAt(
      [
        { date: '2026-06-28', price: 10 },
        { date: '2026-06-28T15:00:00Z', price: 11, marketPrice: 12 },
        { date: '2026-07-02', price: 99 },
        { date: '2026-06-20', price: 7, availableAt: '2026-07-10 08:00:00' },
        { date: '2026-06-21', price: 8, availableAt: '2026-06-21 08:00:00' },
        { date: 'not a date', price: 5 },
        { date: '2026-06-22', price: 0 },
        { date: '2026-06-23', price: 9, availableAt: 'whenever' },
      ],
      clock
    );
    expect(series.map((q) => [q.date, q.price])).toEqual([
      ['2026-06-21', 8],
      ['2026-06-28', 12],
    ]);
    expect(availability).toEqual({
      counted: 2,
      withFirstSeen: 1,
      excludedAfterCutoff: 1,
      excludedLateArriving: 1,
      excludedUndatable: 3,
    });
  });

  it('reports a set that has not released yet as age 0 with days until release', () => {
    const features = extractFeatures({
      priceHistory: [{ date: '2026-06-29', price: 30 }],
      meta: { cardId: 'x', cardName: 'Presale card', setReleaseDate: '2026/07/18' },
      clock,
    });
    expect(features.setAgeDays).toBe(0);
    expect(features.daysUntilRelease).toBe(18);
    const unknown = extractFeatures({
      priceHistory: [],
      meta: { cardId: 'x', cardName: 'No date' },
      clock,
    });
    expect(unknown.setAgeDays).toBeNull();
    expect(unknown.daysUntilRelease).toBeNull();
    expect(unknown.daysSinceLastQuote).toBeNull();
  });

  it('only measures a volume spike when the latest quote is inside the 30-day window', () => {
    const history = [
      ...Array.from({ length: 10 }, (_, i) => ({
        date: new Date((D0 - 60 + i) * 86_400_000).toISOString().slice(0, 10),
        price: 10,
        volume: 5,
      })),
      { date: '2026-05-20', price: 10, volume: 50 },
    ];
    const stale = extractFeatures({
      priceHistory: history,
      meta: { cardId: 'x', cardName: 'x' },
      clock,
    });
    expect(stale.avgVolume30d).toBeNull();
    expect(stale.volumeSpikeRatio).toBeNull();
    expect(stale.daysSinceLastQuote).toBe(41);
  });
});

describe('buy thesis backtest labels', () => {
  const meta = { cardId: 'bt', cardName: 'Backtest card', setReleaseDate: '2025-01-01' };
  const day = (offset: number) => new Date((D0 + offset) * 86_400_000).toISOString().slice(0, 10);

  it('reports a start-only history as missing instead of a 0% outcome', () => {
    // 30 daily quotes, then silence for 200 days, then one late quote.
    const history = [
      ...Array.from({ length: 30 }, (_, i) => ({ date: day(-260 + i), price: 20 })),
      { date: day(0), price: 60 },
    ];
    const result = backtestBuyThesis({
      meta,
      priceHistory: history,
      stepDays: 1,
      minHistoryPoints: 14,
    });
    expect(result.sampleDates).toBe(16);
    const h90 = result.overall.find((h) => h.horizonDays === 90)!;
    // The lone quote 200+ days later is not a 90-day outcome for any sample date.
    expect(h90).toMatchObject({ sampleSize: 0, medianReturn: null, missing: 16, immature: 0 });
    const h7 = result.overall.find((h) => h.horizonDays === 7)!;
    // Sample dates are rows 14..29. A 7-day outcome may land a day either side of the
    // target, so rows 14..23 resolve (the last from day 22 to day 29) and the rest do not.
    expect(h7).toMatchObject({ sampleSize: 10, medianReturn: 0, missing: 6, immature: 0 });
  });

  it('scores a quote inside the window around the target day and nothing outside it', () => {
    const base = Array.from({ length: 15 }, (_, i) => ({ date: day(-60 + i), price: 10 }));
    // The only sample date is row 14 (day -46). 30-day target: day -16, three days either side.
    const run = (offsetFromTarget: number) =>
      backtestBuyThesis({
        meta,
        priceHistory: [
          ...base,
          { date: day(-16 + offsetFromTarget), price: 12 },
          { date: day(0), price: 30 },
        ],
        stepDays: 1000,
        minHistoryPoints: 14,
      }).overall.find((h) => h.horizonDays === 30)!;

    expect(run(0)).toMatchObject({ sampleSize: 1, meanReturn: 0.2, missing: 0 });
    expect(run(3)).toMatchObject({ sampleSize: 1, meanReturn: 0.2, missing: 0 });
    expect(run(-3)).toMatchObject({ sampleSize: 1, meanReturn: 0.2, missing: 0 });
    expect(run(4)).toMatchObject({ sampleSize: 0, meanReturn: null, missing: 1 });
    expect(run(-4)).toMatchObject({ sampleSize: 0, meanReturn: null, missing: 1 });
  });

  it('marks outcomes whose window is still open at the end of the series as immature', () => {
    const history = Array.from({ length: 40 }, (_, i) => ({ date: day(-39 + i), price: 10 + i }));
    const result = backtestBuyThesis({
      meta,
      priceHistory: history,
      stepDays: 1,
      minHistoryPoints: 14,
    });
    const h90 = result.overall.find((h) => h.horizonDays === 90)!;
    expect(h90).toMatchObject({ sampleSize: 0, missing: 0, immature: result.sampleDates });
  });
});
