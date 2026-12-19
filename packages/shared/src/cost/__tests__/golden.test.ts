import { describe, expect, it } from 'vitest';
import {
  evaluateGradeDecision,
  expectedOutcomeValue,
  minGemProbabilityForDecision,
  solveMaxOffer,
  solveMinGemProbability,
  toCents,
  type GradeDecisionInput,
  type SaleTerms,
} from '../index';

/**
 * The brief's arithmetic case, exact to the cent: 10% variable fee, $2 fixed
 * fee, $3 seller shipping, $100 paid, $5 buyer shipping, $25 of grading
 * expense, raw / 9 / 10 selling for $130 / $140 / $220.
 */
const SALE: SaleTerms = {
  marketplaceFeePpm: 100_000,
  paymentFeePpm: 0,
  fixedFeeCents: 200,
  sellerShippingCents: 300,
};

function golden(overrides: Partial<GradeDecisionInput> = {}): GradeDecisionInput {
  return {
    position: 'owned',
    acquisition: { paidPriceCents: 10_000, buyerShippingCents: 500 },
    rawExitCents: 13_000,
    rawSale: SALE,
    slabSale: SALE,
    grading: {
      grader: 'psa',
      schedule: null,
      declaredValueCents: 22_000,
      serviceFeeOverrideCents: 2_500,
      shipToGraderCents: 0,
      returnShippingCents: 0,
      insuranceCents: 0,
    },
    outcomes: [
      { key: '10', label: 'PSA 10', salePriceCents: 22_000 },
      { key: '9', label: 'PSA 9', salePriceCents: 14_000 },
    ],
    ...overrides,
  };
}

const byKey = (input: GradeDecisionInput, key: string) => {
  const outcome = evaluateGradeDecision(input).outcomes.find((o) => o.key === key);
  if (!outcome) throw new Error(`no outcome ${key}`);
  return outcome;
};

describe('golden arithmetic case', () => {
  const result = evaluateGradeDecision(golden());

  it('nets $112 selling raw, a $7 profit', () => {
    expect(result.cashCost.totalCents).toBe(10_500);
    expect(result.sellRaw?.sale.variableFeeCents).toBe(1_300);
    expect(result.sellRaw?.sale.netCents).toBe(11_200);
    expect(result.sellRaw?.profitCents).toBe(700);
  });

  it('loses $9 on a 9 and makes $63 on a 10', () => {
    expect(byKey(golden(), '9').gradeProfitCents).toBe(-900);
    expect(byKey(golden(), '10').gradeProfitCents).toBe(6_300);
  });

  it('has the 10 beat selling raw by $56 and the 9 trail it by $16', () => {
    expect(byKey(golden(), '10').gradingAdvantageCents).toBe(5_600);
    expect(byKey(golden(), '9').gradingAdvantageCents).toBe(-1_600);
  });

  it('names gross spread, net dollars and both return denominators', () => {
    const ten = byKey(golden(), '10');
    expect(ten.grossSpreadCents).toBe(9_000);
    expect(ten.sale?.netCents).toBe(19_300);
    expect(ten.netFromHereCents).toBe(16_800);
    // $63 on the $130 paid for the card and the grading.
    expect(ten.returnOnCash).toMatchObject({
      numeratorCents: 6_300,
      denominatorCents: 13_000,
      denominator: 'cash-outlay',
      ratioPpm: 484_615,
    });
    // $56 more than selling raw on the $25 the grading cost.
    expect(ten.returnOnGrading).toMatchObject({
      numeratorCents: 5_600,
      denominatorCents: 2_500,
      denominator: 'grading-outlay',
      ratioPpm: 2_240_000,
    });
    expect(ten.returnOnCash?.denominatorLabel).toMatch(/card and the grading/);
  });

  it('needs a 16/72 chance of a 10 to match selling raw in the two-outcome case', () => {
    const hurdle = minGemProbabilityForDecision(result, '10', '9', 'sell-raw');
    expect(hurdle).toMatchObject({
      status: 'threshold',
      numeratorCents: 1_600,
      denominatorCents: 7_200,
      reduced: { numerator: 2, denominator: 9 },
      probabilityPpm: 222_223,
      scenario: 'two-outcome',
    });
    // Same fraction from the profits directly: (7 - -9) / (63 - -9).
    expect(
      solveMinGemProbability({ hitCents: 6_300, missCents: -900, alternativeCents: 700 })
    ).toMatchObject({ numeratorCents: 1_600, denominatorCents: 7_200 });
  });

  it('expects $9 at a user-specified 25% chance, $2 better than selling raw', () => {
    const scenario = evaluateGradeDecision(
      golden({
        outcomes: [
          { key: '10', label: 'PSA 10', salePriceCents: 22_000, probabilityPpm: 250_000 },
          { key: '9', label: 'PSA 9', salePriceCents: 14_000, probabilityPpm: 750_000 },
        ],
      })
    );
    const profit = expectedOutcomeValue(scenario, 'grade-profit');
    expect(profit).toMatchObject({ status: 'ok', expectedCents: 900, basis: 'supplied-odds' });
    const advantage = expectedOutcomeValue(scenario, 'grading-advantage');
    expect(advantage).toMatchObject({ status: 'ok', expectedCents: 200 });
    expect(900 - (scenario.sellRaw?.profitCents ?? 0)).toBe(200);
  });

  it('gives no expected value until the user supplies chances', () => {
    expect(expectedOutcomeValue(result, 'grade-profit')).toMatchObject({
      status: 'refused',
      reason: 'no-probabilities',
    });
  });
});

describe('sunk cost', () => {
  it('compares grading with selling raw when the purchase price is unknown', () => {
    const unknown = evaluateGradeDecision(
      golden({ acquisition: { paidPriceCents: null, buyerShippingCents: 0 } })
    );
    const ten = unknown.outcomes[0];
    expect(unknown.cashCost.totalCents).toBeNull();
    expect(unknown.sellRaw?.profitCents).toBeNull();
    expect(ten.gradeProfitCents).toBeNull();
    expect(ten.returnOnCash).toBeNull();
    // The comparison that matters for a card in hand is still exact.
    expect(ten.gradingAdvantageCents).toBe(5_600);
    expect(ten.netFromHereCents).toBe(16_800);
    expect(unknown.missing.map((m) => m.code)).toContain('paid-price');
  });

  it('subtracts the purchase cost once from each side, so it cancels', () => {
    for (const paid of [0, 10_000, 99_999]) {
      const r = evaluateGradeDecision(
        golden({ acquisition: { paidPriceCents: paid, buyerShippingCents: 500 } })
      );
      const ten = r.outcomes[0];
      expect(ten.gradingAdvantageCents).toBe(5_600);
      expect((ten.gradeProfitCents ?? 0) - (r.sellRaw?.profitCents ?? 0)).toBe(5_600);
      expect(ten.gradeProfitCents).toBe(16_800 - paid - 500);
    }
  });
});

describe('scenario edges', () => {
  it('keeps a missing 9 price unknown and refuses an expected value over it', () => {
    const r = evaluateGradeDecision(
      golden({
        outcomes: [
          { key: '10', label: 'PSA 10', salePriceCents: 22_000, probabilityPpm: 250_000 },
          { key: '9', label: 'PSA 9', salePriceCents: null, probabilityPpm: 750_000 },
        ],
      })
    );
    const nine = r.outcomes[1];
    expect(nine.salePriceCents).toBeNull();
    expect(nine.gradeProfitCents).toBeNull();
    expect(nine.gradingAdvantageCents).toBeNull();
    expect(nine.missing).toEqual([
      { code: 'slab-price', label: 'a sale price for this grade', outcomeKey: '9' },
    ]);
    // The 10 scenario is untouched.
    expect(r.outcomes[0].gradeProfitCents).toBe(6_300);

    const ev = expectedOutcomeValue(r, 'grade-profit');
    expect(ev.status).toBe('refused');
    if (ev.status !== 'refused') throw new Error('expected a refusal');
    expect(ev.reason).toBe('unpriced-mass');
    expect(ev.unpricedMassPpm).toBe(750_000);
    expect(ev.unpricedKeys).toEqual(['9']);
    expect(ev.message).toContain('75.0%');
    // Renormalising onto the priced 10 would have claimed +$63. The honest
    // bound, if the unpriced 9 sold for nothing, is 0.25 x 63 + 0.75 x -130.
    expect(ev.lowerBoundCents).toBe(-8_175);
  });

  it('prices a no-grade return as a raw sale that still paid for grading', () => {
    const input = golden({
      outcomes: [
        { key: '10', label: 'PSA 10', salePriceCents: 22_000 },
        { key: 'no-grade', label: 'Returned ungraded', salePriceCents: 13_000, kind: 'no-grade' },
      ],
    });
    const noGrade = byKey(input, 'no-grade');
    expect(noGrade.kind).toBe('no-grade');
    expect(noGrade.sale?.netCents).toBe(11_200);
    expect(noGrade.gradeProfitCents).toBe(-1_800);
    expect(noGrade.gradingAdvantageCents).toBe(-2_500);

    const refunded = byKey(
      golden({
        outcomes: [
          {
            key: 'no-grade',
            label: 'Returned ungraded',
            salePriceCents: 13_000,
            kind: 'no-grade',
            feeRefundCents: 1_000,
          },
        ],
      }),
      'no-grade'
    );
    expect(refunded.grading.refundCents).toBe(1_000);
    expect(refunded.gradingAdvantageCents).toBe(-1_500);
  });

  it('applies a price drop during turnaround to slabs, not to selling raw today', () => {
    const r = evaluateGradeDecision(golden({ turnaround: { days: 60, priceChangePpm: -100_000 } }));
    const ten = r.outcomes[0];
    expect(ten.listedPriceCents).toBe(22_000);
    expect(ten.salePriceCents).toBe(19_800);
    // 198 - 19.80 - 2 - 3 = 173.20; less 105 and 25.
    expect(ten.gradeProfitCents).toBe(4_320);
    expect(r.sellRaw?.profitCents).toBe(700);
    expect(ten.gradingAdvantageCents).toBe(3_620);
    expect(r.outcomes[1].gradingAdvantageCents).toBe(-2_860);
  });

  it('charges an optional time cost on the money tied up, once', () => {
    // 12% a year for 73 days is 2.4% of ($112 raw proceeds given up + $25 grading).
    const r = evaluateGradeDecision(
      golden({ turnaround: { days: 73, timeCostAnnualPpm: 120_000 } })
    );
    expect(r.outcomes[0].timeCostCents).toBe(329);
    expect(r.outcomes[0].gradingAdvantageCents).toBe(5_600 - 329);
    expect(r.outcomes[0].gradeProfitCents).toBe(6_300 - 329);

    const noDays = evaluateGradeDecision(
      golden({ turnaround: { days: null, timeCostAnnualPpm: 120_000 } })
    );
    expect(noDays.outcomes[0].timeCostCents).toBeNull();
    expect(noDays.outcomes[0].gradingAdvantageCents).toBeNull();
    expect(noDays.missing.map((m) => m.code)).toContain('turnaround');
  });

  it('applies purchase tax by amount or by rate', () => {
    const byAmount = evaluateGradeDecision(
      golden({
        acquisition: { paidPriceCents: 10_000, buyerShippingCents: 500, purchaseTaxCents: 825 },
      })
    );
    expect(byAmount.cashCost.totalCents).toBe(11_325);
    const byRate = evaluateGradeDecision(
      golden({
        acquisition: {
          paidPriceCents: 10_000,
          buyerShippingCents: 500,
          purchaseTaxPpm: 82_500,
          taxShipping: true,
        },
      })
    );
    // 8.25% of $105.00 is $8.6625, billed as $8.66.
    expect(byRate.cashCost.purchaseTaxCents).toBe(866);
    expect(byRate.sellRaw?.profitCents).toBe(11_200 - 10_500 - 866);
  });
});

describe('prospective purchase', () => {
  const input = golden({
    position: 'prospective',
    slabPurchase: { outcomeKey: '10', priceCents: 22_000, buyerShippingCents: 500 },
  });
  const r = evaluateGradeDecision(input);

  it('compares buying raw and submitting with buying the slab or passing', () => {
    expect(r.passProfitCents).toBe(0);
    expect(r.slabPurchase).toMatchObject({
      outcomeKey: '10',
      costCents: 22_500,
      // Selling a slab bought at market loses the fees: 193 - 225.
      resaleProfitCents: -3_200,
      // $105 for the raw card plus $25 grading, if it lands the 10.
      submitCostIfItLandsCents: 13_000,
      savingIfItLandsCents: 9_500,
    });
    expect(r.outcomes[0].gradeProfitCents).toBe(6_300);
    expect(r.outcomes[1].gradeProfitCents).toBe(-900);
  });

  it('keeps an unknown slab price unknown', () => {
    const unknown = evaluateGradeDecision({
      ...input,
      slabPurchase: { outcomeKey: '10', priceCents: null, buyerShippingCents: 500 },
    });
    expect(unknown.slabPurchase?.costCents).toBeNull();
    expect(unknown.slabPurchase?.savingIfItLandsCents).toBeNull();
    expect(unknown.missing.map((m) => m.code)).toContain('slab-purchase-price');
  });

  it('solves the most that can be paid for each explicit scenario', () => {
    // Sell raw: 112 net, less $5 shipping in.
    expect(solveMaxOffer(input, { kind: 'sell-raw' })).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 10_700,
      profitAtMaxCents: 0,
    });
    // It comes back a 10: 193 net, less $25 grading and $5 shipping in.
    expect(solveMaxOffer(input, { kind: 'outcome', outcomeKey: '10' })).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 16_300,
    });
    // Wanting $20 on top lowers the offer by exactly $20.
    expect(solveMaxOffer(input, { kind: 'outcome', outcomeKey: '10' }, 2_000)).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 14_300,
      profitAtMaxCents: 2_000,
    });
  });

  it('honours a purchase tax rate when solving the offer', () => {
    const taxed: GradeDecisionInput = {
      ...input,
      acquisition: { paidPriceCents: null, buyerShippingCents: 500, purchaseTaxPpm: 80_000 },
    };
    const offer = solveMaxOffer(taxed, { kind: 'outcome', outcomeKey: '10' });
    // 150.93 + 12.07 tax + 5.00 = 168.00 exactly; one cent more tips it over.
    expect(offer).toMatchObject({ status: 'ok', maxPaidPriceCents: 15_093, profitAtMaxCents: 0 });
  });

  it('says so when a target is out of reach or the scenario has no odds', () => {
    expect(solveMaxOffer(input, { kind: 'sell-raw' }, 20_000)).toMatchObject({
      status: 'impossible',
      reason: 'target-out-of-reach',
      shortfallCents: 9_300,
    });
    expect(solveMaxOffer(input, { kind: 'expected' })).toMatchObject({
      status: 'impossible',
      reason: 'no-expected-value',
    });
    const withOdds: GradeDecisionInput = {
      ...input,
      outcomes: [
        { key: '10', label: 'PSA 10', salePriceCents: 22_000, probabilityPpm: 250_000 },
        { key: '9', label: 'PSA 9', salePriceCents: 14_000, probabilityPpm: 750_000 },
      ],
    };
    // 0.25 x 168 + 0.75 x 96 = 114, less $5 shipping in.
    expect(solveMaxOffer(withOdds, { kind: 'expected' })).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 10_900,
    });
  });
});

describe('dollar boundary', () => {
  it('reads the golden case from dollars without drift', () => {
    expect(toCents(130)).toBe(13_000);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(79.99)).toBe(7_999);
  });
});
