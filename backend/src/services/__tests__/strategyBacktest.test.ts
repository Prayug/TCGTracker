import {
  COST_MODELS,
  Panel,
  Strategy,
  breakEvenPrice,
  netReturn,
  planExits,
  runBacktest,
} from '../strategyBacktest/engine';
import { buildSlabSeries, dropFrozenWeeks, pickWeeklyDates } from '../strategyBacktest/service';
import { fairEntry, momentum, noSpikes } from '../strategyBacktest/strategies';

const raw = COST_MODELS.raw;

const weeks = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(2026, 0, 5 + i * 7));
    return d.toISOString().slice(0, 10);
  });

describe('costs', () => {
  it('a flat round trip loses fees and shipping', () => {
    expect(netReturn(50, 50, raw)).toBeCloseTo((50 * 0.8675 - 1.3) / 51 - 1, 6);
  });

  it('break-even price nets back exactly what was paid', () => {
    const be = breakEvenPrice(50, raw);
    expect(netReturn(50, be, raw)).toBeCloseTo(0, 6);
    expect(be / 50 - 1).toBeGreaterThan(0.2);
  });
});

describe('runBacktest', () => {
  // 60 cards; the first 10 trend up 5%/week, the rest are flat.
  const dates = weeks(12);
  const panel: Panel = {
    market: 'raw',
    dates,
    series: Array.from({ length: 60 }, (_, i) => ({
      id: `c${i}`,
      prices: dates.map((_, t) => (i < 10 ? 100 * 1.05 ** t : 100)),
      lows: dates.map(() => (i < 10 ? null : 95)),
    })),
  };

  it('momentum picks the trending cards and beats the universe', () => {
    const res = runBacktest(panel, momentum, {
      horizonWeeks: 4,
      topN: 10,
      minPrice: 20,
      costs: raw,
    });
    expect(res.formations).toBe(4); // t = 4..7 have a 4w lookback (t=0..3 score null)
    expect(res.beatRate).toBe(1);
    expect(res.meanExcess).toBeGreaterThan(0);
    expect(res.equity.length).toBeGreaterThan(0);
  });

  it('screens buy every candidate and pay the ask when it is above market', () => {
    const lows = dates.map(() => 105);
    const p: Panel = {
      ...panel,
      series: [...panel.series, { id: 'ask', prices: dates.map(() => 100), lows }],
    };
    const atAsk = runBacktest(p, noSpikes, {
      horizonWeeks: 2,
      topN: 5,
      minPrice: 20,
      costs: raw,
      entryAtAsk: true,
    });
    const atMarket = runBacktest(p, noSpikes, {
      horizonWeeks: 2,
      topN: 5,
      minPrice: 20,
      costs: raw,
    });
    expect(atAsk.universeMeanNet).toBeLessThan(atMarket.universeMeanNet);
  });

  it('fair entry only takes $50+ cards with a listing just under market', () => {
    const res = runBacktest(panel, fairEntry, {
      horizonWeeks: 2,
      topN: 5,
      minPrice: 20,
      costs: raw,
      entryAtAsk: true,
    });
    // All 50 flat cards qualify (ask 95 / market 100); trending ones have no listing.
    expect(res.formations).toBeGreaterThan(0);
    expect(res.pickMeanNet).toBeCloseTo(netReturn(100, 100, raw), 6);
  });
});

describe('panel helpers', () => {
  it('snaps weekly targets to nearby available days', () => {
    expect(pickWeeklyDates(['2026-01-01', '2026-01-07', '2026-01-09', '2026-01-15'])).toEqual([
      '2026-01-01',
      '2026-01-07',
      '2026-01-15',
    ]);
  });

  it('drops weeks where nothing moved', () => {
    const series = Array.from({ length: 200 }, (_, i) => ({
      prices: [i + 1, i + 2, i + 2, i + 3],
    }));
    const res = dropFrozenWeeks(['a', 'b', 'c', 'd'], series);
    expect(res.frozen).toEqual(['c']);
    expect(res.keep).toEqual([0, 1, 3]);
  });
});

describe('label policy in the strategy backtest', () => {
  const everything: Strategy = {
    id: 'all',
    label: 'All',
    description: 'Buys every card.',
    score: () => 1,
    takeAll: true,
  };
  const options = { horizonWeeks: 4, topN: 2, minPrice: 20, costs: raw };
  const dates = weeks(12);

  it('sells on the calendar, not a fixed number of rows later', () => {
    // Weeks 5 and 6 were dropped as frozen copies, leaving a three-week hole.
    const holed = dates.filter((_, i) => i !== 5 && i !== 6);
    const plans = planExits(holed, 4);
    // Week 1 + 28 days is week 5, which is gone; week 4 is 7 days early (tolerance 3).
    expect(plans[1].exitIndexes).toEqual([]);
    expect(plans[1].immature).toBe(false);
    // Week 3 + 28 days is week 7, now five rows on rather than four.
    expect(plans[3].exitIndexes.map((e) => holed[e])).toEqual([dates[7]]);
    // The last weeks have no exit yet.
    expect(plans[holed.length - 1]).toMatchObject({ exitIndexes: [], immature: true });

    const panel: Panel = {
      market: 'raw',
      dates: holed,
      series: Array.from({ length: 6 }, (_, i) => ({
        id: `c${i}`,
        prices: holed.map((d) => 100 * 1.01 ** dates.indexOf(d)),
      })),
    };
    const res = runBacktest(panel, everything, options);
    expect(res.results.map((r) => [r.date, r.exitDate])).toEqual([
      [dates[0], dates[4]],
      [dates[3], dates[7]],
      [dates[4], dates[8]],
      [dates[7], dates[11]],
    ]);
    // Every scored round trip is a true 28 day hold: 1.01^4 before costs. The
    // flat fees weigh a little less as the price level rises, so average by week.
    const held = [0, 3, 4, 7].map((w) => netReturn(100 * 1.01 ** w, 100 * 1.01 ** (w + 4), raw));
    expect(res.universeMeanNet).toBeCloseTo(held.reduce((x, y) => x + y, 0) / held.length, 9);
    expect(res.labelCoverage.missingExit).toBe(6 * 2);
    expect(res.labelPolicyVersion).toBe('forecast-label/1');
  });

  it('does not trade on a price carried forward from an old print', () => {
    // Monthly prints carried into every week: only weeks 0, 4 and 8 are real.
    const monthly = (level: number) => ({
      prices: dates.map((_, t) => level * (1 + 0.1 * Math.floor(t / 4))),
      observedOn: dates.map((_, t) => dates[Math.floor(t / 4) * 4]),
    });
    const panel: Panel = {
      market: 'psa10',
      dates,
      series: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, ...monthly(100 + i) })),
    };
    const res = runBacktest(panel, everything, { ...options, costs: COST_MODELS.psa10 });
    // Only formations on a print week whose exit week is also a print week.
    expect(res.results.map((r) => r.date)).toEqual([dates[0], dates[4]]);
    expect(res.labelCoverage).toMatchObject({ resolved: 12, censoredUp: 0, censoredDown: 0 });
    expect(res.labelCoverage.staleEntry).toBe(6 * 9);
  });

  it('stops buying a series once it is known to be unreliable, not before', () => {
    const panel: Panel = {
      market: 'psa10',
      dates,
      series: Array.from({ length: 6 }, (_, i) => ({
        id: `s${i}`,
        prices: dates.map(() => 100),
        ineligibleFrom: i === 0 ? dates[2] : null,
      })),
    };
    const res = runBacktest(panel, everything, { ...options, costs: COST_MODELS.psa10 });
    expect(res.results.map((r) => r.universe)).toEqual([6, 6, 5, 5, 5, 5, 5, 5]);
  });

  it('reports outcomes dropped as bad prints instead of hiding them', () => {
    const panel: Panel = {
      market: 'raw',
      dates,
      series: Array.from({ length: 6 }, (_, i) => ({
        id: `c${i}`,
        prices: dates.map((_, t) => (i === 0 && t >= 4 ? 900 : i === 1 && t >= 4 ? 10 : 100)),
      })),
    };
    const res = runBacktest(panel, everything, options);
    expect(res.labelCoverage.censoredUp).toBe(4);
    expect(res.labelCoverage.censoredDown).toBe(4);
    expect(res.labelCoverage.candidates).toBe(
      res.labelCoverage.resolved +
        res.labelCoverage.censoredUp +
        res.labelCoverage.censoredDown +
        res.labelCoverage.immature
    );
  });

  it('builds slab weeks with the date of the print behind each value', () => {
    const days = Array.from({ length: 60 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 0, 1 + i));
      return d.toISOString().slice(0, 10);
    });
    const steady = {
      cardId: 'steady',
      points: [
        { date: days[0], price: 100 },
        { date: days[30], price: 104 },
      ],
    };
    // 100 → 200 (held) → 100 (held): two opposite confirmed moves inside 30 days.
    const flip = {
      cardId: 'flip',
      points: days.map((date, i) => ({ date, price: i < 10 || i >= 25 ? 100 : 200 })),
    };
    const weekly = [days[0], days[7], days[14], days[28], days[35], days[56]];
    const { series, lowConfidenceSeries } = buildSlabSeries([steady, flip], weekly);

    // Accepted prints older than maxAgeDays leave the cleaner's window, so the
    // print 30 days later reads as itself, not as a blend with the stale 100.
    expect(series[0].prices).toEqual([100, 100, 100, 100, 104, 104]);
    expect(series[0].observedOn).toEqual([days[0], days[0], days[0], days[0], days[30], days[30]]);
    expect(series[0].ineligibleFrom).toBeNull();

    expect(lowConfidenceSeries).toBe(1);
    // Still in the panel, flagged from the day the second move was confirmed.
    expect(series[1].id).toBe('flip');
    expect(series[1].ineligibleFrom).toBe(days[30]);
  });
});
