import { describe, expect, it } from 'vitest';
import { GradingResult } from '../../../types/grading';
import { buildGradeDecision } from '../gradingDecision';
import { estimatePsaGradingFee } from '../psaFees';
import { buildCalculatorModel, type CalculatorInputs } from '../../card-research/gradingEconomics';

/**
 * Same copy, same assumptions, same answer on the card research calculator and
 * the photo grading decision. These checks failed before both screens moved
 * onto the shared cost engine: the calculator priced the fee off the raw price
 * ($171.02) while the decision priced it off the slab ($769.02), and the two
 * disagreed by $407.50 on what a PSA 10 adds over selling raw.
 *
 * The frozen numbers for the $40 copy are repeated, to the cent, in
 * backend/src/services/__tests__/costParity.before.test.ts for the worth-grading
 * leaderboard, the graded spread list and the buy-thesis signal.
 */
function cleanResult(): GradingResult {
  const cat = (score: number) => ({ score, details: '', defects: [] });
  return {
    id: '1',
    cardId: 'c',
    cardName: 'Parity Card',
    game: 'pokemon',
    centering: { ...cat(9.5), deviations: { leftRight: 52, topBottom: 51 } },
    corners: cat(9.2),
    edges: cat(9.1),
    surface: cat(9.3),
    totalScore: 900,
    grade: 9.2,
    gradeLabel: 'Mint',
    imageUrl: '',
    backImageUrl: 'back.jpg',
    timestamp: '',
    confidence: 0.9,
  } as GradingResult;
}

/** The calculator as it opens for a card: every field at its default. */
function calculator(
  raw: number,
  psa9: number | null,
  psa10: number | null,
  overrides: Partial<CalculatorInputs> = {}
) {
  return buildCalculatorModel({
    grader: 'psa',
    paid: raw,
    purchaseExtras: null,
    rawPrice: raw,
    slabs: [
      { key: 'psa-10', label: 'PSA 10', price: psa10 },
      { key: 'psa-9', label: 'PSA 9', price: psa9 },
    ],
    declaredValue: null,
    gradingFee: null,
    shipToGrader: null,
    returnShipping: null,
    insurance: null,
    batchSize: 1,
    sellerFeePct: null,
    fixedFee: null,
    slabPostage: null,
    rawPostage: null,
    priceChangePct: 0,
    topGradeChancePct: null,
    ...overrides,
  });
}

function decision(raw: number, psa9: number | null, psa10: number | null) {
  return buildGradeDecision(cleanResult(), {
    identified: true,
    market: { raw, psa: { 9: psa9, 10: psa10 } },
  });
}

const scenario = (d: ReturnType<typeof decision>, grade: number) =>
  d.economics?.scenarios.find((s) => s.grade === grade);

describe('calculator and grading decision agree on the same copy', () => {
  it('matches frozen values for a $40 raw, $120 PSA 9, $400 PSA 10 copy', () => {
    const calc = calculator(40, 120, 400);
    const dec = decision(40, 120, 400);

    // Fee: $400 declared, Regular tier, no insurance under $499.
    expect(calc.gradingCost.fee).toBe(79.99);
    expect(calc.gradingCost.tier).toBe('Regular');
    expect(dec.economics?.fee).toBe(79.99);
    expect(dec.economics?.feeTier).toBe('Regular');
    // Fee plus $25 round-trip shipping.
    expect(calc.gradingCost.total).toBe(104.99);
    expect(dec.economics?.gradingCost).toBe(104.99);
    // 40 - 5.30 - 0.30 - 1.00.
    expect(calc.sellRaw?.net).toBe(33.4);
    expect(dec.economics?.rawNet).toBe(33.4);
    // 400 - 53.00 - 0.30 - 5.00 = 341.70; less 104.99 and 33.40.
    expect(calc.rows[0].vsRaw).toBe(203.31);
    expect(scenario(dec, 10)?.vsRaw).toBe(203.31);
    // 120 - 15.90 - 5.30 = 98.80; less 104.99 and 33.40.
    expect(calc.rows[1].vsRaw).toBe(-39.59);
    expect(scenario(dec, 9)?.vsRaw).toBe(-39.59);
    // Buying at $40 plus $1 shipping: 236.71 - 41.
    expect(calc.rows[0].profit).toBe(195.71);
    expect(calc.rows[1].profit).toBe(-47.19);
    expect(calc.sellRaw?.profit).toBe(-7.6);
    // 39.59 / 242.90, rounded up to the next millionth.
    expect(calc.hurdle?.result).toMatchObject({ status: 'threshold', probabilityPpm: 162_989 });
    expect(dec.economics?.gemHurdle?.chancePct).toBe(16.2989);
  });

  it('quotes the same fee and the same PSA 10 advantage on a high-value copy', () => {
    const calc = calculator(1600, 3000, 9000);
    const dec = decision(1600, 3000, 9000);
    expect(calc.gradingCost.tier).toBe('Walk-Through');
    expect(dec.economics?.feeTier).toBe('Walk-Through');
    expect(calc.gradingCost.total).toBe(dec.economics?.gradingCost);
    expect(calc.rows[0].vsRaw).toBe(scenario(dec, 10)?.vsRaw);
    expect(calc.rows[1].vsRaw).toBe(scenario(dec, 9)?.vsRaw);
    // Insurance is one line, counted once: 2% of the $8,501 above $499.
    expect(calc.gradingCost.insurance).toBe(170.02);
    expect(calc.gradingCost.total).toBe(599 + 25 + 170.02);
  });

  it('declares the slab value, not the raw cost, on both screens', () => {
    const calc = calculator(1600, 3000, 9000);
    expect(calc.gradingCost.declaredValue).toBe(9000);
    // The old calculator default was the fee for a $1,600 declared value.
    expect(calc.gradingCost.fee).not.toBe(estimatePsaGradingFee(1600).baseFee);
    expect(calc.gradingCost.fee).toBe(estimatePsaGradingFee(9000).baseFee);
  });

  it('does not ship fixed gem odds for a photo score', () => {
    const dec = decision(40, 120, 400);
    expect(dec.economics?.distribution).toBeNull();
    expect(dec.economics?.expectedUpside).toBeNull();
    expect(dec.economics?.expectedSlab).toBeNull();
  });

  it('gives the same expected figure for the same user-supplied chance', () => {
    const calc = calculator(40, 120, 400, { topGradeChancePct: 25 });
    const dec = buildGradeDecision(cleanResult(), {
      identified: true,
      market: { raw: 40, psa: { 9: 120, 10: 400 } },
      scenario: [
        { grade: 10, pct: 25 },
        { grade: 9, pct: 75 },
      ],
    });
    // 0.25 x 203.31 + 0.75 x -39.59 = 21.135, rounded half-up.
    expect(calc.expected?.result).toMatchObject({ status: 'ok', expectedCents: 2_114 });
    expect(dec.economics?.expectedUpside).toBe(21.14);
  });
});
