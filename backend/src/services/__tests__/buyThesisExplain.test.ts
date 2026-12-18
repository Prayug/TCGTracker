/**
 * What leaves the buy thesis for a collector to read.
 *
 * Signal names and sentences are plain words with the measured figures in
 * them, never the name of the calculation. "What would change the read" never
 * shows a range whose two ends are the same price or a 0% threshold. A live
 * read takes its time from the caller, so one request reads the clock once.
 */

import { analyzeBuyThesis } from '../buyThesis/analyze';
import { createClock } from '../buyThesis/clock';
import { SIGNAL_LABELS } from '../buyThesis/explain';
import { extractFeatures } from '../buyThesis/features';
import { buildInvalidationConditions } from '../buyThesis/invalidation';
import type { BuyThesisAnalysis, BuyThesisScores, BuyThesisSignal } from '../buyThesis/types';
import type { PricePoint } from '../marketAnalyzer';

const DAY_MS = 86_400_000;
const CUTOFF = '2026-06-30';

function isoDay(base: string, offsetDays: number): string {
  return new Date(Date.parse(`${base}T00:00:00Z`) + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

/** One quote a day, the last one landing on `endDate`. */
function daily(prices: number[], endDate: string, volume: number | null = 30): PricePoint[] {
  return prices.map((price, i) => ({
    date: isoDay(endDate, -(prices.length - 1 - i)),
    price,
    marketPrice: price,
    ...(volume != null ? { volume } : {}),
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

/** Words that name a calculation rather than something a collector can see. */
const INTERNAL =
  /\bMA\d|robust|proxy|trimmed|\bpts\b|\bvol\b|\bconf\b|z=|\b\d+d\b|\b\d+(\.\d+)?y\b|@|_|\|move\||thin comps|peer median|point\(s\)|×/i;

function signal(analysis: BuyThesisAnalysis, id: string): BuyThesisSignal {
  const found = analysis.signals.find((s) => s.id === id);
  if (!found) throw new Error(`no ${id} signal`);
  return found;
}

describe('buy thesis signals in plain words', () => {
  // 59 days at $50.00, then $40.00 on the cutoff day.
  const stepDown = daily([...Array.from({ length: 59 }, () => 50), 40], CUTOFF);

  it('states each measurement with its figures and no calculation names', () => {
    const result = analyzeBuyThesis({ meta, priceHistory: stepDown, asOf: CUTOFF });

    expect(signal(result, 'value_vs_fair')).toMatchObject({
      label: 'Price against its recent range',
      summary: '$40.00, 20.0% below its typical $50.00 over the last 90 days.',
    });
    // 7-day mean 340/7, 30-day mean 1490/30: 2.2% apart.
    expect(signal(result, 'momentum')).toMatchObject({
      label: 'Recent direction',
      summary: 'Down 20.0% over 30 days; the last 7 days average 2.2% below the last 30 days.',
    });
    expect(signal(result, 'mean_reversion')).toMatchObject({
      label: 'Dip from its recent high',
      summary: 'Down 20% from its highest price in the last 90 days, and it has not settled yet.',
    });
    expect(signal(result, 'liquidity')).toMatchObject({
      label: 'How actively it is quoted',
      summary:
        '60 quotes on record, the latest on the day of this read; reported volume averages 30 a day over the last 30 days.',
    });
    expect(signal(result, 'data_quality')).toMatchObject({
      label: 'How much price history there is',
      summary:
        '60 quotes spanning 59 days, the latest on the day of this read; the last 90 days hold 60 quotes at 2 separate price levels.',
    });
    // 27 Mar to 30 Jun 2026 is 95 days.
    expect(signal(result, 'set_age_rotation')).toMatchObject({
      label: 'Set age',
      summary: 'The set released on 27 Mar 2026, 95 days before this read.',
    });
    expect(signal(result, 'supply_demand').summary).toBe(
      'Special Illustration Rare; the set released 95 days before this read.'
    );
    expect(signal(result, 'rarity_status').summary).toBe('Special Illustration Rare.');
  });

  it('keeps the measured figures in the evidence untouched', () => {
    const result = analyzeBuyThesis({ meta, priceHistory: stepDown, asOf: CUTOFF });
    expect(signal(result, 'value_vs_fair').evidence).toMatchObject({
      currentPrice: 40,
      trimmedFairValue: 50,
      discountPct: 20,
    });
    expect(signal(result, 'value_vs_fair').strength).toBeCloseTo(0.8, 10);
  });

  it('dates a stale price from the cutoff', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: daily(
        Array.from({ length: 60 }, (_, i) => 30 + (i % 4)),
        isoDay(CUTOFF, -40)
      ),
      asOf: CUTOFF,
    });
    expect(signal(result, 'stale_data')).toMatchObject({
      label: 'Age of the latest price',
      summary: 'The latest price is from 21 May 2026, 40 days before this read.',
    });
  });

  it('says a set had not released yet instead of calling it zero days old', () => {
    const result = analyzeBuyThesis({
      meta: { ...meta, setReleaseDate: isoDay(CUTOFF, 12) },
      priceHistory: stepDown,
      asOf: CUTOFF,
    });
    expect(signal(result, 'set_age_rotation').summary).toBe(
      'The set had not released yet at this read: 12 days to go until 12 Jul 2026.'
    );
  });

  it('says volatility was assumed when there were too few quotes to measure it', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: [20, 20.5, 21, 20.8, 21.2, 21].map((price, i) => ({
        date: isoDay(CUTOFF, -(5 - i) * 9),
        price,
        marketPrice: price,
      })),
      asOf: CUTOFF,
    });
    expect(signal(result, 'volatility_risk').summary).toBe(
      'Too few quotes in the last 30 days to measure how much the price moves, so a wide swing is assumed.'
    );
  });

  it('describes grading as a scenario, with the costs it took off', () => {
    const result = analyzeBuyThesis({
      meta,
      priceHistory: daily(
        Array.from({ length: 70 }, (_, i) => 50 + Math.sin(i / 4) * 2),
        CUTOFF
      ),
      graded: {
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
      },
      asOf: CUTOFF,
    });
    const grading = signal(result, 'grading_spread');
    const e = grading.evidence;
    expect(grading.label).toBe('Grading upside');
    // The return and the grading cost come from the shared cost engine.
    const roi = Number(e.netRoiPct);
    const outcome =
      roi >= 0
        ? `that is about ${Math.round(roi)}% back on the cash paid out`
        : `that loses about ${Math.round(-roi)}% of the cash paid out`;
    expect(grading.summary).toBe(
      `Raw $50.00 against a PSA 10 at $180.00. If it grades a 10, ${outcome}, after selling ` +
        `costs and $${Number(e.gradingCost).toFixed(2)} of grading costs.`
    );
    // A scenario, never an expected value, and never a negative "return".
    expect(grading.summary).not.toMatch(/-\d|expected/i);
    expect(signal(result, 'population_scarcity')).toMatchObject({
      label: 'PSA 10 population',
      summary: '140 PSA 10s out of 900 graded by PSA.',
    });
  });

  it('uses plain names and sentences for every signal it can raise', () => {
    const wave = Array.from({ length: 80 }, (_, i) => 40 + Math.sin(i / 5) * 3);
    const noisy = Array.from({ length: 57 }, (_, i) => 20 + (i % 3) * 0.05);
    const peers = Array.from({ length: 8 }, (_, i) => ({
      cardId: `peer-${i}`,
      rarity: 'Special Illustration Rare',
      setId: 'svtest',
      currentPrice: 55 + i,
      change30d: 1.5,
      observedAt: '2026-06-29',
    }));
    const analyses = [
      analyzeBuyThesis({
        meta,
        priceHistory: daily(wave, CUTOFF),
        graded: {
          rawPrice: 40,
          psa10Price: 400,
          psa9Price: 70,
          gradingFeeEstimate: 25,
          soldListings: 1,
          listedCount: 1,
          psa10Pop: 140,
          psaTotalPop: 900,
          observedAt: '2026-06-28 06:10:00',
        },
        prediction: {
          expected30dReturn: 0.06,
          expected90dReturn: 0.1,
          confidence: 62,
          reliability: 'medium',
          historicalMae: 0.07,
          approach: 'blend',
          createdAt: '2026-06-30 07:00:15',
        },
        peers,
        alternateSourceQuotes: [{ date: CUTOFF, price: 90 }],
        asOf: CUTOFF,
      }),
      // A run-up on rising volume at the end of a quiet series.
      analyzeBuyThesis({
        meta: { ...meta, setReleaseDate: isoDay(CUTOFF, -10), rarity: 'Common' },
        priceHistory: [
          ...daily(noisy, isoDay(CUTOFF, -3)),
          ...daily([30, 40], isoDay(CUTOFF, -1)),
          ...daily([52], CUTOFF, 300),
        ],
        asOf: CUTOFF,
      }),
      analyzeBuyThesis({
        meta: { ...meta, rarity: null, setReleaseDate: null },
        priceHistory: daily([12, 12.5, 13], isoDay(CUTOFF, -40), 1),
        asOf: CUTOFF,
      }),
      analyzeBuyThesis({
        meta: { ...meta, setReleaseDate: '2023-01-01' },
        priceHistory: daily(
          [...wave.slice(0, 60), ...wave.slice(0, 20).map((p) => p * 0.7)],
          CUTOFF
        ),
        asOf: CUTOFF,
      }),
    ];

    const internalWord = (text: string) => INTERNAL.exec(text)?.[0] ?? null;
    const seen = new Set<string>();
    for (const analysis of analyses) {
      for (const s of analysis.signals) {
        seen.add(s.id);
        expect(s.label).toBe(SIGNAL_LABELS[s.id]);
        expect([s.id, internalWord(s.label), internalWord(s.summary)]).toEqual([s.id, null, null]);
        expect(s.summary).toMatch(/^[A-Z$0-9].*\.$/);
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(SIGNAL_LABELS).sort());
  });
});

describe('what would change the read', () => {
  const scores: BuyThesisScores = {
    value: 60,
    momentum: 55,
    liquidity: 60,
    gradingOpportunity: 45,
    supplyDemand: 55,
    risk: 30,
    dataQuality: 70,
    opportunity: 66,
  };
  const conditionsFor = (prices: number[]) => {
    const clock = createClock(CUTOFF);
    const features = extractFeatures({ priceHistory: daily(prices, CUTOFF), meta, clock });
    const conditions = buildInvalidationConditions({ features, scores, category: 'buy' });
    return {
      conditions,
      text: conditions.map((c) => c.description).join(' | '),
      byId: (id: string) => conditions.find((c) => c.id === id),
    };
  };

  it('never shows a range with the same price at both ends or a 0% jump for a flat price', () => {
    const flat = conditionsFor(Array.from({ length: 40 }, () => 25));
    expect(flat.text).not.toMatch(/\$25\.00–\$25\.00/);
    expect(flat.text).not.toMatch(/~0%/);
    expect(flat.byId('leave_history_band')).toMatchObject({
      description:
        'All 40 prices on record are $25.00, so any move away from that would change this advice.',
      threshold: 25,
      direction: 'outside',
    });
    expect(flat.byId('volatility_break')).toMatchObject({
      description:
        "It hasn't moved between quotes so far, so any sudden jump would make me look again.",
      threshold: 0,
      direction: 'above',
    });
  });

  it('writes dollar thresholds to the cent', () => {
    const flat = conditionsFor(Array.from({ length: 40 }, () => 25));
    // 8% over a $25.00 typical price.
    expect(flat.byId('price_above_fair_band')?.description).toBe(
      "If it runs past about $27.00, it's less of a deal — I'd wait for a dip."
    );
  });

  it('says so when nearly every price on record is the same one', () => {
    const prices = Array.from({ length: 50 }, () => 30);
    prices[10] = 28;
    prices[40] = 33;
    expect(conditionsFor(prices).byId('leave_history_band')?.description).toBe(
      'Nearly every price on record is $30.00 (the rest run from $28.00 to $33.00), so a lasting move away from it would change this advice.'
    );
  });

  it('keeps a decimal on a jump threshold under 1%', () => {
    const calm = conditionsFor(Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? 100 : 100.3)));
    expect(calm.byId('volatility_break')?.description).toBe(
      'A single jump beyond ~0.3% between quotes would make me treat this as a chase.'
    );
  });
});

describe('live read clock', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('takes the time of a live read from the caller instead of reading the machine clock', () => {
    const history = daily(
      Array.from({ length: 70 }, (_, i) => 50 + Math.sin(i / 4) * 2),
      CUTOFF
    );
    const undatedGraded = {
      rawPrice: 50,
      psa10Price: 180,
      psa9Price: 70,
      gradingFeeEstimate: 25,
      soldListings: 12,
      listedCount: 6,
      psa10Pop: 140,
      psaTotalPop: 900,
    };
    // The machine clock is a year on; the caller read its stores on the cutoff day.
    jest.useFakeTimers().setSystemTime(new Date('2027-07-01T09:00:00Z'));
    const live = analyzeBuyThesis({
      meta,
      priceHistory: history,
      graded: undatedGraded,
      now: `${CUTOFF}T18:00:00Z`,
    });
    expect(live.asOf).toBe(`${CUTOFF}T18:00:00.000Z`);
    expect(live.analyzedAt).toBe(`${CUTOFF}T18:00:00.000Z`);
    expect(live.fakeOpportunityFlags.some((f) => f.id === 'stale_data')).toBe(false);
    // Still a live read: inputs the caller has just fetched count without a date.
    expect(live.evidenceClock.graded).toBe('used');
    expect(live.evidenceClock.basis).toBe('retrospective');
  });

  it('lets a named cutoff win over the time handed down for a live read', () => {
    const history = daily(
      Array.from({ length: 70 }, (_, i) => 50 + Math.sin(i / 4) * 2),
      CUTOFF
    );
    const pinned = analyzeBuyThesis({
      meta,
      priceHistory: history,
      asOf: isoDay(CUTOFF, -10),
      now: `${CUTOFF}T18:00:00Z`,
    });
    expect(pinned.asOf).toBe(`${isoDay(CUTOFF, -10)}T23:59:59.999Z`);
    expect(pinned.evidenceClock.priceObservations.excludedAfterCutoff).toBe(10);
  });
});
