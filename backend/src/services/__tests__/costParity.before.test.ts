import { cost } from '@tcgtracker/shared';
import { analyzeBuyThesis } from '../buyThesis/analyze';
import { gradingSpreadEconomics } from '../buyThesis/signals';
import { worthinessEconomics } from '../gradeWorthinessService';
import { spreadEconomics } from '../gradedSpreadService';
import type { PricePoint } from '../marketAnalyzer';

/**
 * Same copy, same assumptions, same answer on the worth-grading leaderboard,
 * the graded spread list and the buy-thesis grading signal. These checks
 * failed before the three moved onto the shared cost engine: the signal used
 * a fee of 15% of the raw price ($20 on this copy) against the leaderboard's
 * $79.99, and reported a 567% return against 233%.
 *
 * The frozen numbers are the ones asserted, to the cent, for the card research
 * calculator and the grading decision in
 * src/features/grading/__tests__/costParity.before.test.ts.
 */
function series(prices: number[]): PricePoint[] {
  const end = new Date('2026-12-01T00:00:00Z');
  return prices.map((price, i) => {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - (prices.length - 1 - i));
    return { date: d.toISOString().slice(0, 10), price, marketPrice: price, volume: 30 };
  });
}

const RAW = 40;
const PSA9 = 120;
const PSA10 = 400;

function thesisSignal(gradingFeeEstimate: number) {
  const thesis = analyzeBuyThesis({
    meta: { cardId: 'c', cardName: 'Parity Card', setId: 's', setName: 'Set', rarity: 'Rare Holo' },
    priceHistory: series(Array.from({ length: 45 }, () => RAW)),
    graded: {
      rawPrice: RAW,
      psa10Price: PSA10,
      psa9Price: PSA9,
      gradingFeeEstimate,
      soldListings: 12,
      listedCount: 4,
      psa10Pop: 400,
      psaTotalPop: 1000,
    },
  });
  return thesis.signals.find((s) => s.id === 'grading_spread');
}

describe('worth-grading, graded spread and buy-thesis agree on the same copy', () => {
  const worth = worthinessEconomics({ rawPrice: RAW, psa10Price: PSA10, psa9Price: PSA9 });
  const spread = spreadEconomics({ grader: 'psa', grade: '10', gradedPrice: PSA10, rawPrice: RAW });
  const signal = gradingSpreadEconomics({ raw: RAW, psa10: PSA10, psa9: PSA9 });

  it('matches the frozen values the frontend screens assert', () => {
    expect(worth).toEqual({
      // $400 declared: Regular tier, no insurance under $499.
      gradingFee: 79.99,
      gradingTier: 'Regular',
      // Fee plus $25 round-trip shipping.
      gradingCost: 104.99,
      // $40 card, $1 shipping, $104.99 grading.
      costBasis: 145.99,
      // 400 - 53.00 - 0.30 - 5.00 = 341.70, less 145.99.
      netProfit: 195.71,
      netRoiPct: 134.0571,
      // 341.70 - 104.99, less the 33.40 a raw sale nets.
      gradingAdvantage: 203.31,
      // 39.59 / 242.90 against a PSA 9, rounded up to the next millionth.
      breakEvenGemRatePct: 16.2989,
      breakEvenMiss: 'psa9',
    });
  });

  it('uses the same grading fee in all three', () => {
    expect(spread.gradingFee).toBe(worth?.gradingFee);
    expect(signal?.fee).toBe(worth?.gradingFee);
    expect(signal?.gradingCost).toBe(worth?.gradingCost);
  });

  it('reports the same net profit and return in all three', () => {
    expect(spread.netAfterFee).toBe(worth?.netProfit);
    expect(signal?.netProfit).toBe(worth?.netProfit);
    expect(signal?.netRoiPct).toBe(worth?.netRoiPct);
    expect(signal?.gradingAdvantage).toBe(worth?.gradingAdvantage);
  });

  it('carries the engine numbers into the thesis signal whatever fee the caller passes', () => {
    // buyThesis/service.ts still fills this field with max($20, 15% of raw).
    for (const legacyFee of [Math.max(20, RAW * 0.15), 25, 500]) {
      const s = thesisSignal(legacyFee);
      expect(s?.evidence.fee).toBe(79.99);
      expect(s?.evidence.netProfit).toBe(195.71);
      expect(s?.evidence.netRoiPct).toBe(134.06);
      expect(s?.evidence.feeIsEstimate).toBe(true);
      expect(s?.evidence.feeAsOf).toBe('2026-06');
    }
  });

  it('equals the engine called directly', () => {
    const raw = cost.toCents(RAW);
    const { result } = cost.quoteGradeDecision({
      position: 'prospective',
      grader: 'psa',
      paidPriceCents: raw,
      rawPriceCents: raw,
      outcomes: [
        { key: '10', label: 'PSA 10', salePriceCents: cost.toCents(PSA10) },
        { key: '9', label: 'PSA 9', salePriceCents: cost.toCents(PSA9) },
      ],
    });
    expect(result.outcomes[0].gradeProfitCents).toBe(19_571);
    expect(result.outcomes[0].gradingAdvantageCents).toBe(20_331);
    expect(result.outcomes[1].gradingAdvantageCents).toBe(-3_959);
    expect(result.sellRaw?.sale.netCents).toBe(3_340);
  });
});

describe('graded spread list never borrows a PSA fee', () => {
  it('leaves fee and net unknown for a grader with no schedule', () => {
    for (const grader of ['cgc', 'bgs', 'sgc', 'tag']) {
      expect(spreadEconomics({ grader, grade: '10', gradedPrice: PSA10, rawPrice: RAW })).toEqual({
        gradingFee: null,
        netAfterFee: null,
      });
    }
  });

  it('leaves both unknown without a raw price, never a zero', () => {
    expect(
      spreadEconomics({ grader: 'psa', grade: '10', gradedPrice: PSA10, rawPrice: null })
    ).toEqual({ gradingFee: null, netAfterFee: null });
  });

  it('prices a lower grade under the tier the card is submitted at', () => {
    // A $1,800 PSA 10 puts the submission in Express; the PSA 9 row pays that fee too.
    const alone = spreadEconomics({ grader: 'psa', grade: '9', gradedPrice: 300, rawPrice: RAW });
    const withTen = spreadEconomics({
      grader: 'psa',
      grade: '9',
      gradedPrice: 300,
      rawPrice: RAW,
      declaredValue: 1800,
    });
    expect(alone.gradingFee).toBe(79.99);
    // 300 - 39.75 - 0.30 - 5.00 = 254.95; less 104.99 grading and the $41 card.
    expect(alone.netAfterFee).toBe(108.96);
    // $149 Express plus 2% of the $1,301 above $499, so grading is 200.02.
    expect(withTen.gradingFee).toBe(175.02);
    expect(withTen.netAfterFee).toBe(13.93);
  });
});

describe('worth-grading break-even', () => {
  it('names the what-if when there is no PSA 9 price', () => {
    const noNine = worthinessEconomics({ rawPrice: RAW, psa10Price: PSA10 });
    expect(noNine?.breakEvenMiss).toBe('raw-price');
    // A miss that sells as a $40 slab: 40 - 5.30 - 0.30 - 5.00 = 29.40, less 104.99 and 33.40.
    // 108.99 / (203.31 + 108.99) = 34.8992%.
    expect(noNine?.breakEvenGemRatePct).toBe(34.8992);
    expect(noNine?.netProfit).toBe(195.71);
  });

  it('makes a $5 raw, $80 PSA 10 submission a loss', () => {
    const cheap = worthinessEconomics({ rawPrice: 5, psa10Price: 80 });
    expect(cheap?.netProfit).toBeLessThan(0);
  });
});
