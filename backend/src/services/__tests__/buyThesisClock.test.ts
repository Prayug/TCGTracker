/**
 * Buy thesis historical clock.
 *
 * An analysis pinned to a cutoff must read the same whenever it is run: release
 * age, staleness, windows, confidence and invalidation all hang off the cutoff,
 * never off the machine's clock, and "90 days" means 90 calendar days.
 */

import { analyzeBuyThesis } from '../buyThesis/analyze';
import type { PricePoint } from '../marketAnalyzer';

const DAY_MS = 86_400_000;

function isoDay(base: string, offsetDays: number): string {
  return new Date(Date.parse(`${base}T00:00:00Z`) + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

/** One quote every `stepDays`, the last one landing on `endDate`. */
function spaced(prices: number[], endDate: string, stepDays = 1, volume = 30): PricePoint[] {
  return prices.map((price, i) => ({
    date: isoDay(endDate, -(prices.length - 1 - i) * stepDays),
    price,
    marketPrice: price,
    volume,
  }));
}

const meta = {
  cardId: 'sv-test-001',
  cardName: 'Test Gardevoir ex',
  setId: 'svtest',
  setName: 'Test Set',
  rarity: 'Special Illustration Rare',
  setReleaseDate: '2026-03-27',
};

const CUTOFF = '2026-06-30';

describe('buy thesis historical clock', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('gives the same analysis for the same cutoff when the wall clock moves a year', () => {
    const history = spaced(
      Array.from({ length: 80 }, (_, i) => 40 + Math.sin(i / 5) * 3),
      isoDay(CUTOFF, -2)
    );
    const input = { meta, priceHistory: history, analyzedAt: `${CUTOFF}T12:00:00.000Z` };

    jest.useFakeTimers().setSystemTime(new Date('2026-07-01T09:00:00Z'));
    const now = analyzeBuyThesis(input);
    jest.setSystemTime(new Date('2027-07-01T09:00:00Z'));
    const nextYear = analyzeBuyThesis(input);

    expect(nextYear).toEqual(now);
  });

  it('measures staleness from the cutoff, not from today', () => {
    const history = spaced(
      Array.from({ length: 60 }, () => 25),
      isoDay(CUTOFF, -2)
    );
    jest.useFakeTimers().setSystemTime(new Date('2027-07-01T09:00:00Z'));
    const result = analyzeBuyThesis({
      meta,
      priceHistory: history,
      analyzedAt: `${CUTOFF}T12:00:00.000Z`,
    });
    // Two days before the cutoff is fresh, however long ago the cutoff was.
    expect(result.fakeOpportunityFlags.some((f) => f.id === 'stale_data')).toBe(false);
    expect(result.signals.some((s) => s.id === 'stale_data')).toBe(false);
    const liquidity = result.signals.find((s) => s.id === 'liquidity');
    expect(liquidity?.evidence.daysSinceLastQuote).toBe(2);
  });

  it('measures release age at the cutoff', () => {
    const history = spaced(
      Array.from({ length: 30 }, () => 25),
      '2026-04-20'
    );
    jest.useFakeTimers().setSystemTime(new Date('2027-07-01T09:00:00Z'));
    const result = analyzeBuyThesis({
      meta,
      priceHistory: history,
      analyzedAt: '2026-04-20T12:00:00.000Z',
    });
    const age = result.signals.find((s) => s.id === 'set_age_rotation');
    // 27 Mar to 20 Apr 2026 is 24 days: still a new set at the cutoff.
    expect(age?.evidence.setAgeDays).toBe(24);
  });

  it('builds the 90-day fair value from 90 calendar days, not the last 90 rows', () => {
    // Weekly quotes for two years: $100 until 13 weeks ago, $40 since.
    const prices = [
      ...Array.from({ length: 91 }, () => 100),
      ...Array.from({ length: 13 }, () => 40),
    ];
    const history = spaced(prices, CUTOFF, 7);
    const result = analyzeBuyThesis({
      meta,
      priceHistory: history,
      analyzedAt: `${CUTOFF}T12:00:00.000Z`,
    });
    // The last 90 rows reach back 21 months and would put fair value near $100.
    expect(result.fairValue).not.toBeNull();
    expect(result.fairValue!.mid).toBe(40);
    expect(result.fairValue!.high).toBe(40);
  });

  it('never reports a stale quote as a 0% change', () => {
    // Daily quotes that stop 20 days before the cutoff.
    const history = spaced(
      Array.from({ length: 60 }, (_, i) => 30 + i * 0.1),
      isoDay(CUTOFF, -20)
    );
    const result = analyzeBuyThesis({
      meta,
      priceHistory: history,
      analyzedAt: `${CUTOFF}T12:00:00.000Z`,
    });
    const momentum = result.signals.find((s) => s.id === 'momentum');
    // No quote inside the last 7 days: the 7-day change is unknown, not flat.
    expect(momentum?.evidence.change7d ?? null).toBeNull();
  });
});

describe('buy thesis evidence known at the cutoff', () => {
  const base = spaced(
    Array.from({ length: 70 }, (_, i) => 50 + Math.sin(i / 4) * 2),
    CUTOFF
  );
  const datedGraded = {
    rawPrice: 50,
    psa10Price: 180,
    psa9Price: 70,
    gradingFeeEstimate: 25,
    soldListings: 12,
    listedCount: 6,
    psa10Pop: 140,
    psaTotalPop: 900,
    observedAt: '2026-06-28 06:10:00',
    populationObservedAt: '2026-06-25',
  };
  const datedForecast = {
    expected30dReturn: 0.06,
    expected90dReturn: 0.1,
    confidence: 62,
    reliability: 'medium' as const,
    historicalMae: 0.07,
    approach: 'blend',
    createdAt: '2026-06-30 07:00:15',
  };
  const peersAt = (observedAt: string, n = 8, price = 55) =>
    Array.from({ length: n }, (_, i) => ({
      cardId: `peer-${observedAt}-${i}`,
      rarity: 'Special Illustration Rare',
      setId: 'svtest',
      currentPrice: price + i,
      change30d: 1.5,
      observedAt,
    }));

  it('is unchanged by anything that only became known after the cutoff', () => {
    const frozen = analyzeBuyThesis({
      meta,
      priceHistory: base,
      graded: datedGraded,
      prediction: datedForecast,
      peers: peersAt('2026-06-29'),
      news: [{ id: 'n1', title: 'Set rotation announced', publishedAt: '2026-06-20' }],
      asOf: CUTOFF,
    });

    const later = analyzeBuyThesis({
      meta,
      priceHistory: [
        ...base,
        // A massive spike after the cutoff.
        ...spaced([400, 420, 450], isoDay(CUTOFF, 3)),
        // An old sale that only reached us after the cutoff.
        {
          date: isoDay(CUTOFF, -5),
          price: 5,
          marketPrice: 5,
          availableAt: `${isoDay(CUTOFF, 9)}T10:00:00Z`,
        },
      ],
      graded: datedGraded,
      prediction: datedForecast,
      peers: [
        ...peersAt('2026-06-29'),
        // A peer that only became a winner later.
        ...peersAt(isoDay(CUTOFF, 30), 6, 900),
      ],
      news: [
        { id: 'n1', title: 'Set rotation announced', publishedAt: '2026-06-20' },
        { id: 'n2', title: 'Tournament win', publishedAt: isoDay(CUTOFF, 4) },
      ],
      asOf: CUTOFF,
    });

    // Only the audit counters of what was left out may differ.
    const strip = (a: typeof frozen) => ({
      ...a,
      evidenceClock: undefined,
      dataLimitations: undefined,
    });
    expect(strip(later)).toEqual(strip(frozen));
    expect(later.evidenceClock.priceObservations).toMatchObject({
      counted: 70,
      excludedAfterCutoff: 3,
      excludedLateArriving: 1,
    });
    expect(later.evidenceClock.peers).toMatchObject({ counted: 8, excludedAfterCutoff: 6 });
    expect(later.evidenceClock.news).toMatchObject({ counted: 1, excludedAfterCutoff: 1 });
    expect(later.dataLimitations.join(' ')).toMatch(/first recorded after this read's cutoff/);
  });

  it('drops a population jump and graded prices fetched after the cutoff', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: base,
      graded: {
        ...datedGraded,
        psa10Pop: 9000,
        observedAt: isoDay(CUTOFF, 2),
        populationObservedAt: isoDay(CUTOFF, 2),
      },
      asOf: CUTOFF,
    });
    expect(result.signals.some((s) => s.id === 'population_scarcity')).toBe(false);
    expect(result.signals.some((s) => s.id === 'grading_spread')).toBe(false);
    expect(result.evidenceClock.graded).toBe('excluded_after_cutoff');
    expect(result.evidenceClock.population).toBe('excluded_after_cutoff');
    expect(result.dataLimitations.join(' ')).toMatch(/Graded prices were dated after/);
  });

  it('leaves undated supporting evidence out of a named cutoff but keeps it for a live read', () => {
    const undatedGraded = { ...datedGraded, observedAt: undefined, populationObservedAt: null };
    const pinned = analyzeBuyThesis({
      meta,
      priceHistory: base,
      graded: undatedGraded,
      prediction: { ...datedForecast, createdAt: undefined },
      alternateSourcePrices: [90],
      asOf: CUTOFF,
    });
    expect(pinned.evidenceClock.graded).toBe('excluded_undated');
    expect(pinned.evidenceClock.forecast).toBe('excluded_undated');
    expect(pinned.evidenceClock.alternateSources).toBe('excluded_undated');
    expect(pinned.predictionUsed).toBe(false);
    expect(pinned.signals.some((s) => s.id === 'source_inconsistency')).toBe(false);

    jest.useFakeTimers().setSystemTime(new Date(`${CUTOFF}T18:00:00Z`));
    const live = analyzeBuyThesis({
      meta,
      priceHistory: base,
      graded: undatedGraded,
      prediction: { ...datedForecast, createdAt: undefined },
      alternateSourcePrices: [90],
    });
    jest.useRealTimers();
    expect(live.evidenceClock.graded).toBe('used');
    expect(live.predictionUsed).toBe(true);
    expect(live.signals.some((s) => s.id === 'source_inconsistency')).toBe(true);
    expect(live.evidenceClock.basis).toBe('retrospective');
    expect(live.asOf).toBe(`${CUTOFF}T18:00:00.000Z`);
  });

  it('calls a read as-known only when every quote carries a first-seen time', () => {
    const withFirstSeen = base.map((p) => ({ ...p, availableAt: `${p.date}T09:00:00Z` }));
    const asKnown = analyzeBuyThesis({ meta, priceHistory: withFirstSeen, asOf: CUTOFF });
    const retrospective = analyzeBuyThesis({ meta, priceHistory: base, asOf: CUTOFF });
    expect(asKnown.evidenceClock.basis).toBe('as_known');
    expect(asKnown.evidenceClock.priceObservations.withFirstSeen).toBe(70);
    expect(retrospective.evidenceClock.basis).toBe('retrospective');
    // Same quotes, same day: the numbers agree, only the label of trust differs.
    expect(asKnown.scores).toEqual(retrospective.scores);
  });

  it('compares dated alternate-source quotes only on the day of the latest quote', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: base,
      alternateSourceQuotes: [
        { date: CUTOFF, price: 80 },
        { date: isoDay(CUTOFF, -10), price: 500 },
        { date: CUTOFF, price: 900, availableAt: `${isoDay(CUTOFF, 2)}T00:00:00Z` },
      ],
      asOf: CUTOFF,
    });
    const spread = result.signals.find((s) => s.id === 'source_inconsistency');
    expect(spread?.evidence.sourceCount).toBe(2);
    expect(result.evidenceClock.alternateSources).toBe('used');
  });

  it('leaves out a forecast that was already stale at the cutoff', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: base,
      prediction: { ...datedForecast, createdAt: '2026-06-01 07:00:00' },
      asOf: CUTOFF,
    });
    expect(result.predictionUsed).toBe(false);
    expect(result.evidenceClock.forecast).toBe('excluded_stale');
    expect(result.evidenceClock.forecastAgeDays).toBe(29);
    expect(result.dataLimitations.join(' ')).toMatch(/29 days old at this read/);
  });

  it('counts graded prices that are old at the cutoff against confidence and says so', () => {
    const fresh = analyzeBuyThesis({
      meta,
      priceHistory: base,
      graded: datedGraded,
      asOf: CUTOFF,
    });
    const old = analyzeBuyThesis({
      meta,
      priceHistory: base,
      graded: { ...datedGraded, observedAt: '2026-05-01' },
      asOf: CUTOFF,
    });
    expect(old.evidenceClock.gradedAgeDays).toBe(60);
    expect(old.confidence.score).toBe(fresh.confidence.score - 4);
    expect(old.confidence.reasons).toContain('graded prices 60 days old');
    expect(old.dataLimitations).toContain(
      'Graded prices were last refreshed 60 days before this read.'
    );
  });

  it('places news by publication and expiry relative to the cutoff', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: base,
      news: [
        { id: 'fresh', title: 'Reprint rumour', publishedAt: '2026-06-28T15:00:00Z' },
        { id: 'expired', publishedAt: '2026-05-01', expiresAt: '2026-06-01' },
        { id: 'late-store', publishedAt: '2026-06-10', firstSeenAt: '2026-07-05 09:00:00' },
        { id: 'undated' },
        { id: 'older', publishedAt: '2026-06-02', expiresAt: '2026-07-15' },
      ],
      asOf: CUTOFF,
    });
    expect(result.contemporaneousNews.map((n) => [n.id, n.ageDays])).toEqual([
      ['fresh', 2],
      ['older', 28],
    ]);
    expect(result.evidenceClock.news).toEqual({
      counted: 2,
      excludedAfterCutoff: 1,
      excludedExpired: 1,
      excludedUndated: 1,
    });
  });
});

describe('buy thesis fair value explanation', () => {
  it('says a collapsed band is one repeated price and reports dispersion and independent observations', () => {
    const history = spaced(
      Array.from({ length: 40 }, () => 24.99),
      CUTOFF
    );
    const result = analyzeBuyThesis({ meta, priceHistory: history, asOf: CUTOFF });
    const fv = result.fairValue!;
    expect(fv.low).toBe(24.99);
    expect(fv.high).toBe(24.99);
    expect(fv.concentrated).toBe(true);
    expect(fv.observations).toBe(40);
    expect(fv.independentObservations).toBe(1);
    expect(fv.dispersion).toEqual({
      min: 24.99,
      max: 24.99,
      iqr: 0,
      mad: 0,
      coefficientOfVariationPct: 0,
    });
    expect(fv.method).toBe(
      'All 40 quotes in the 90 days to 30 Jun 2026 are the same price ($24.99). ' +
        'That is one repeated price rather than 40 separate readings, so the range is a single point.'
    );
    expect(result.dataLimitations.join(' ')).toMatch(/one repeated price/);
    expect(result.confidence.reasons).toContain(
      '40 quotes in the last 90 days but only 1 separate price'
    );
  });

  it('names the dominant price when a few stray quotes do not open the band', () => {
    const prices = Array.from({ length: 50 }, () => 30);
    prices[10] = 28;
    prices[40] = 33;
    const result = analyzeBuyThesis({
      meta,
      priceHistory: spaced(prices, CUTOFF),
      asOf: CUTOFF,
    });
    const fv = result.fairValue!;
    expect(fv.concentrated).toBe(true);
    expect(fv.independentObservations).toBe(5);
    expect(fv.dispersion).toMatchObject({ min: 28, max: 33 });
    expect(fv.method).toBe(
      '96% of the 50 quotes in the 90 days to 30 Jun 2026 sit at $30.00, so the range collapses ' +
        'to that price. The quotes moved between 5 separate price levels in all, from $28.00 to $33.00.'
    );
  });

  it('describes an ordinary range in plain words, never with an internal method label', () => {
    const history = spaced(
      Array.from({ length: 60 }, (_, i) => 40 + (i % 7)),
      CUTOFF
    );
    const result = analyzeBuyThesis({ meta, priceHistory: history, asOf: CUTOFF });
    const fv = result.fairValue!;
    expect(fv.concentrated).toBe(false);
    expect(fv.low).toBeLessThan(fv.high);
    expect(fv.method).toMatch(/^Typical price across 60 quotes in the 90 days to 30 Jun 2026/);
    expect(fv.method).not.toMatch(/_|trimmed|percentile/i);
  });

  it('says there is no range yet when the window holds a single quote', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: [{ date: isoDay(CUTOFF, -3), price: 12.5, marketPrice: 12.5 }],
      asOf: CUTOFF,
    });
    expect(result.fairValue!.method).toBe(
      'Only one quote in the 90 days to 30 Jun 2026 ($12.50), so there is no range to show yet.'
    );
  });

  it('gives no fair value when every quote is older than the 90-day window', () => {
    const history = spaced(
      Array.from({ length: 40 }, () => 60),
      isoDay(CUTOFF, -120)
    );
    const result = analyzeBuyThesis({ meta, priceHistory: history, asOf: CUTOFF });
    expect(result.fairValue).toBeNull();
    expect(result.currentPrice).toBe(60);
    expect(result.fakeOpportunityFlags.some((f) => f.id === 'stale_data')).toBe(true);
  });
});

describe('buy thesis copy', () => {
  it('keeps internal signal summaries and flag ids out of collector-facing text', () => {
    const history = spaced(
      Array.from({ length: 80 }, (_, i) => 40 + Math.sin(i / 5) * 3),
      isoDay(CUTOFF, -40)
    );
    const result = analyzeBuyThesis({
      meta,
      priceHistory: history,
      alternateSourceQuotes: [{ date: isoDay(CUTOFF, -40), price: 90 }],
      asOf: CUTOFF,
    });
    const text = [
      ...result.reasoning.whyBuy,
      ...result.reasoning.whyNot,
      ...result.confidence.reasons,
      result.fairValue?.method ?? '',
    ].join(' | ');
    expect(text).not.toMatch(/MA7|MA30|robust z|proxy|_|\bpts\b|set age \d+d/);
    expect(result.confidence.reasons).toContain('last quote 40 days before this read');
    expect(result.confidence.reasons.some((r) => /^price sources \d+% apart$/.test(r))).toBe(true);
  });

  it('does not claim a price whips around when volatility could not be measured', () => {
    // Four quotes in the last 30 days: too few to measure volatility.
    const history = spaced([20, 20.5, 21, 20.8, 21.2, 21], CUTOFF, 9);
    const result = analyzeBuyThesis({ meta, priceHistory: history, asOf: CUTOFF });
    const text = [...result.reasoning.whyBuy, ...result.reasoning.whyNot].join(' ');
    expect(text).not.toMatch(/whips around/);
    expect(result.dataLimitations.join(' ')).toMatch(/Too few quotes in the last 30 days/);
  });

  it('dates the staleness condition from the last quote', () => {
    const history = spaced(
      Array.from({ length: 60 }, (_, i) => 40 + (i % 5)),
      isoDay(CUTOFF, -4)
    );
    const result = analyzeBuyThesis({ meta, priceHistory: history, asOf: CUTOFF });
    const stale = result.invalidation.find((c) => c.id === 'quotes_go_stale');
    expect(stale).toMatchObject({ currentValue: 4, threshold: 14, direction: 'above' });
    // Last quote 26 Jun; stale once more than 14 days pass without another.
    expect(stale!.description).toBe(
      'If no new price shows up by 11 Jul 2026, this read is out of date.'
    );
  });
});
