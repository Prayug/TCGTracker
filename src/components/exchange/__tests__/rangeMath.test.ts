import { describe, expect, it } from 'vitest';
import {
  buildScale,
  cleanSeries,
  judge,
  money,
  parseMoney,
  scalePct,
  seriesStats,
  stackLabels,
  toCents,
  verdictCopy,
  windowSeries,
  type Obs,
} from '../rangeMath';

const series: Obs[] = [
  { date: '2026-06-01', price: 100 },
  { date: '2026-06-02', price: 104.5 },
  { date: '2026-06-03', price: 98.25 },
  { date: '2026-06-20', price: 110 },
  { date: '2026-06-21', price: 110 },
];
const cents = series.map((o) => toCents(o.price) as number);

describe('money', () => {
  it('parses what a person types into exact cents', () => {
    expect(parseMoney('1,900')).toBe(190_000);
    expect(parseMoney('$1900.5')).toBe(190_050);
    expect(parseMoney(' 0.07 ')).toBe(7);
    expect(parseMoney('.5')).toBe(50);
    expect(parseMoney('19.999')).toBeNull();
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('-4')).toBeNull();
  });

  it('never turns a missing price into zero', () => {
    expect(toCents(null)).toBeNull();
    expect(toCents(0)).toBeNull();
    expect(toCents(Number.NaN)).toBeNull();
    expect(toCents(2145.1)).toBe(214_510);
  });

  it('prints cents exactly', () => {
    expect(money(214_510)).toBe('$2,145.10');
    expect(money(1_300_000)).toBe('$13,000');
    expect(money(1_300_001)).toBe('$13,000.01');
    expect(money(-11_960, { signed: true })).toBe('-$119.60');
    expect(money(5, { signed: true })).toBe('+$0.05');
  });
});

describe('series', () => {
  it('keeps one positive observation per day, oldest first', () => {
    const cleaned = cleanSeries([
      { date: '2026-06-02T08:00:00Z', price: 5 },
      { date: '2026-06-01', price: 4 },
      { date: '2026-06-02', price: 6 },
      { date: '2026-06-03', price: 0 },
      { date: 'not a day', price: 9 },
    ]);
    expect(cleaned.map((o) => [o.date, o.price])).toEqual([
      ['2026-06-01', 4],
      ['2026-06-02', 6],
    ]);
  });

  it('reports extremes, distinct prices and gaps without filling them', () => {
    const s = seriesStats(series, 7);
    expect(s?.low.date).toBe('2026-06-03');
    expect(s?.high.date).toBe('2026-06-20');
    expect(s?.unique).toBe(4);
    expect(s?.spanDays).toBe(20);
    expect(s?.gaps).toEqual([{ from: '2026-06-03', to: '2026-06-20', days: 17 }]);
    expect(seriesStats([])).toBeNull();
  });

  it('windows back from the last observation, not from a clock', () => {
    expect(windowSeries(series, 5).map((o) => o.date)).toEqual(['2026-06-20', '2026-06-21']);
    expect(windowSeries(series, null)).toHaveLength(5);
  });
});

describe('judge', () => {
  const basisCents = 11_000;

  it('says nothing until a price is typed', () => {
    expect(
      judge({ askCents: null, shippingCents: null, basisCents, observedCents: cents }).kind
    ).toBe('none');
  });

  it('withholds a call when the print has no basis', () => {
    const v = judge({ askCents: 9_000, shippingCents: 0, basisCents: null, observedCents: [] });
    expect(v.kind).toBe('no-basis');
    expect(v.pct).toBeNull();
    const copy = verdictCopy(v, {
      basisCents: null,
      basisDate: null,
      low: null,
      high: null,
      condition: 'NM',
      shippingCents: 0,
    });
    expect(copy.headline).toContain('$90.00');
    expect(copy.lines.join(' ')).toContain('Unknown is not $0');
  });

  it('places a quote against the basis and the observed days', () => {
    const under = judge({ askCents: 10_000, shippingCents: 0, basisCents, observedCents: cents });
    expect(under.kind).toBe('under');
    expect(under.diffCents).toBe(-1_000);
    expect(under.daysAbove).toBe(3);
    expect(
      judge({ askCents: 9_000, shippingCents: 0, basisCents, observedCents: cents }).kind
    ).toBe('under-range');
    expect(
      judge({ askCents: 12_000, shippingCents: 0, basisCents, observedCents: cents }).kind
    ).toBe('over-range');
    expect(
      judge({ askCents: 11_200, shippingCents: 0, basisCents, observedCents: cents }).kind
    ).toBe('over-range');
    expect(
      judge({ askCents: 10_900, shippingCents: 0, basisCents, observedCents: cents }).kind
    ).toBe('at');
  });

  it('does not call a range from a single observed price', () => {
    const flat = [5_000, 5_000, 5_000];
    expect(
      judge({ askCents: 4_000, shippingCents: 0, basisCents: 5_000, observedCents: flat }).kind
    ).toBe('under');
  });

  it('notices when shipping eats the discount', () => {
    const v = judge({ askCents: 10_800, shippingCents: 500, basisCents, observedCents: cents });
    expect(v.totalCents).toBe(11_300);
    expect(v.shippingErasesDiscount).toBe(true);
    const copy = verdictCopy(v, {
      basisCents,
      basisDate: '2026-06-21',
      low: series[2],
      high: series[3],
      condition: 'LP',
      shippingCents: 500,
    });
    expect(copy.headline).toContain('$113.00 shipped');
    expect(copy.lines).toContain('The discount disappears after $5.00 shipping.');
    expect(copy.lines.join(' ')).toContain('103% of Near Mint');
  });
});

describe('scale', () => {
  it('contains every value on round ticks', () => {
    const s = buildScale([203_100, 226_470, 190_000, null]);
    expect(s?.collapsed).toBe(false);
    expect(s?.min).toBeLessThanOrEqual(190_000);
    expect(s?.max).toBeGreaterThanOrEqual(226_470);
    expect(s?.ticks.every((t) => t % 10_000 === 0)).toBe(true);
    expect(scalePct(s!, s!.min)).toBe(0);
    expect(scalePct(s!, s!.max)).toBe(100);
  });

  it('collapses when there is one unique value and is null with none', () => {
    const s = buildScale([153_280, 153_280]);
    expect(s?.collapsed).toBe(true);
    expect(scalePct(s!, 153_280)).toBe(50);
    expect(buildScale([null, undefined])).toBeNull();
  });

  it('stacks labels that would collide', () => {
    const rows = stackLabels([
      { key: 'basis', center: 100, width: 80 },
      { key: 'ask', center: 130, width: 80 },
      { key: 'paid', center: 300, width: 80 },
      { key: 'target', center: 150, width: 80 },
    ]);
    expect(rows).toEqual({ basis: 0, ask: 1, paid: 0, target: 2 });
  });
});
