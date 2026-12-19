import { DEFAULT_CLEAN_OPTIONS, cleanDailySeries } from '../strategyBacktest/cleanSeries';

const series = (prices: number[], start = '2026-08-01') =>
  prices.map((price, i) => {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return { date: d.toISOString().slice(0, 10), price };
  });

describe('cleanDailySeries', () => {
  it('suppresses a one-off print that reverts', () => {
    const res = cleanDailySeries(series([100, 100, 100, 220, 100, 100]));
    expect(res.points.map((p) => p.price)).toEqual([100, 100, 100, 100, 100, 100]);
    expect(res.rejected).toBe(1);
    expect(res.lowConfidence).toBe(false);
  });

  it('accepts a new level once it holds for the confirmation window', () => {
    const res = cleanDailySeries(series([100, 100, 100, 150, 150, 150, 150, 150, 150, 150]));
    const out = res.points.map((p) => p.price);
    expect(out[3]).toBe(100); // not yet confirmed
    expect(out[out.length - 1]).toBe(150);
    expect(res.confirmedMoves).toEqual([{ date: '2026-08-09', direction: 1 }]);
  });

  it('flags a series that confirms moves in both directions within 30 days', () => {
    const up = Array(8).fill(200);
    const down = Array(8).fill(100);
    const res = cleanDailySeries(series([100, 100, 100, ...up, ...down]));
    expect(res.confirmedMoves.map((m) => m.direction)).toEqual([1, -1]);
    expect(res.lowConfidence).toBe(true);
  });

  it('passes small moves straight through', () => {
    const res = cleanDailySeries(series([100, 104, 108, 112]));
    expect(res.rejected).toBe(0);
    expect(res.points[3].price).toBeCloseTo(106, 0);
  });

  it('leaves an unbroken daily feed exactly as the audited week-long median', () => {
    // A seeded walk with one-off spikes and dips, one print every day: the day
    // bound only matters when accepted prints are sparse. (While a new level
    // waits more than a week to be confirmed it also narrows the window.)
    let state = 7;
    const next = () => {
      state = (state * 1103515245 + 12345) % 2 ** 31;
      return state / 2 ** 31;
    };
    let level = 100;
    const prices = Array.from({ length: 240 }, () => {
      const spike = next() < 0.05 ? 2.2 : next() < 0.05 ? 0.4 : 1;
      level *= 1 + (next() - 0.5) * 0.04;
      return Math.round(level * spike * 100) / 100;
    });
    const bounded = cleanDailySeries(series(prices));
    const unbounded = cleanDailySeries(series(prices), {
      ...DEFAULT_CLEAN_OPTIONS,
      maxAgeDays: Number.POSITIVE_INFINITY,
    });
    expect(bounded.rejected).toBeGreaterThan(0);
    expect(bounded.points).toEqual(unbounded.points);
    expect(bounded.confirmedMoves).toEqual(unbounded.confirmedMoves);
  });

  it('reads a rare print as itself, not as a blend with a month-old one', () => {
    const res = cleanDailySeries([
      { date: '2026-01-01', price: 100 },
      { date: '2026-01-31', price: 104 },
    ]);
    expect(res.points[1]).toEqual({ date: '2026-01-31', price: 104, observedOn: '2026-01-31' });
  });

  it('dates a held-back print by the accepted print it still reports', () => {
    const res = cleanDailySeries([
      { date: '2026-01-01', price: 100 },
      { date: '2026-01-21', price: 100 },
      { date: '2026-02-10', price: 300 },
    ]);
    expect(res.rejected).toBe(1);
    expect(res.points[2]).toEqual({ date: '2026-02-10', price: 100, observedOn: '2026-01-21' });
  });

  it('dates a week-long median on a daily feed by its newest print', () => {
    // Smoothing is not staleness: every value here rests on that day's print.
    const res = cleanDailySeries(series([100, 110, 104, 108, 103, 109, 105, 107, 120]));
    expect(res.rejected).toBe(0);
    expect(res.points[1].price).toBeCloseTo(Math.sqrt(100 * 110), 2);
    expect(res.points.map((p) => p.observedOn)).toEqual(res.points.map((p) => p.date));
  });
});
