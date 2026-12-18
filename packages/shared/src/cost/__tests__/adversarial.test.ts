import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COST_ASSUMPTIONS,
  PSA_FEE_SCHEDULE_ESTIMATE,
  breakEvenForDecision,
  evaluateGradeDecision,
  expectedOutcomeValue,
  expectedValue,
  gradingCostFor,
  isWorkableDollars,
  perCardShare,
  allocate,
  solveMinGemProbability,
  netSale,
  quoteGradeDecision,
  solveBreakEvenSalePrice,
  solveMaxOffer,
  toCents,
  type GradeDecisionInput,
  type SaleTerms,
} from '../index';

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

describe('golden case, attacked', () => {
  it('gives the same result object on every run and for either outcome order', () => {
    const a = evaluateGradeDecision(golden());
    const b = evaluateGradeDecision(golden());
    expect(a).toEqual(b);
    const reversed = evaluateGradeDecision(golden({ outcomes: [...golden().outcomes].reverse() }));
    const pick = (r: typeof a, key: string) => r.outcomes.find((o) => o.key === key);
    expect(pick(reversed, '10')).toEqual(pick(a, '10'));
    expect(pick(reversed, '9')).toEqual(pick(a, '9'));
  });

  it('keeps the $56 advantage whatever was paid, including nothing and unknown', () => {
    for (const paid of [0, 1, 10_000, 9_999_999, null]) {
      const r = evaluateGradeDecision(
        golden({ acquisition: { paidPriceCents: paid, buyerShippingCents: 500 } })
      );
      expect(r.outcomes[0].gradingAdvantageCents).toBe(5_600);
      expect(r.outcomes[1].gradingAdvantageCents).toBe(-1_600);
    }
  });

  it('treats a confirmed $0 purchase as known and an unknown one as unknown', () => {
    const gift = evaluateGradeDecision(
      golden({ acquisition: { paidPriceCents: 0, buyerShippingCents: 0 } })
    );
    expect(gift.sellRaw?.profitCents).toBe(11_200);
    expect(gift.outcomes[0].gradeProfitCents).toBe(16_800);
    const unknown = evaluateGradeDecision(
      golden({ acquisition: { paidPriceCents: null, buyerShippingCents: 0 } })
    );
    expect(unknown.sellRaw?.profitCents).toBeNull();
    expect(unknown.outcomes[0].gradeProfitCents).toBeNull();
    expect(unknown.outcomes[0].returnOnCash).toBeNull();
  });

  it('breaks even against selling raw at exactly the price that nets $137', () => {
    // net(s) = 0.9s - 5 must reach 112 + 25 = 137, so s = $157.78 (net 137.00 after rounding).
    const be = breakEvenForDecision(golden(), 'sell-raw');
    expect(be).toMatchObject({ status: 'ok', salePriceCents: 15_778 });
    if (be.status !== 'ok') throw new Error('expected a price');
    expect(netSale(be.salePriceCents, SALE).netCents - 2_500).toBeGreaterThanOrEqual(11_200);
    expect(netSale(be.salePriceCents - 1, SALE).netCents - 2_500).toBeLessThan(11_200);
  });

  it('solves the offer for each explicit scenario and refuses an expected offer without odds', () => {
    // 193 - 25 - 5 shipping - paid >= 0 gives paid <= $163; the 9: 121 - 25 - 5 = $91.
    const input = golden({ position: 'prospective' });
    expect(solveMaxOffer(input, { kind: 'outcome', outcomeKey: '10' })).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 16_300,
      profitAtMaxCents: 0,
    });
    expect(solveMaxOffer(input, { kind: 'outcome', outcomeKey: '9' })).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 9_100,
    });
    expect(solveMaxOffer(input, { kind: 'sell-raw' })).toMatchObject({
      status: 'ok',
      maxPaidPriceCents: 10_700,
    });
    expect(solveMaxOffer(input, { kind: 'expected' })).toMatchObject({
      status: 'impossible',
      reason: 'no-expected-value',
    });
  });

  it('weights the user odds exactly: 16/72 is the point where grading stops losing to raw', () => {
    const at = (ppm: number) =>
      expectedOutcomeValue(
        evaluateGradeDecision(
          golden({
            outcomes: [
              { key: '10', label: 'PSA 10', salePriceCents: 22_000, probabilityPpm: ppm },
              { key: '9', label: 'PSA 9', salePriceCents: 14_000, probabilityPpm: 1_000_000 - ppm },
            ],
          })
        ),
        'grading-advantage'
      );
    const below = at(222_000);
    const above = at(222_300);
    if (below.status !== 'ok' || above.status !== 'ok') throw new Error('expected values');
    expect(below.expectedCents).toBeLessThan(0);
    expect(above.expectedCents).toBeGreaterThanOrEqual(0);
  });
});

describe('unknown is never zero', () => {
  it('refuses an expected value when 25% of the odds sit on an unpriced grade, and says how much', () => {
    const r = evaluateGradeDecision(
      golden({
        outcomes: [
          { key: '10', label: 'PSA 10', salePriceCents: 22_000, probabilityPpm: 250_000 },
          { key: '9', label: 'PSA 9', salePriceCents: 14_000, probabilityPpm: 500_000 },
          { key: '8', label: 'PSA 8', salePriceCents: null, probabilityPpm: 250_000 },
        ],
      })
    );
    const ev = expectedOutcomeValue(r, 'grade-profit');
    expect(ev).toMatchObject({
      status: 'refused',
      reason: 'unpriced-mass',
      unpricedMassPpm: 250_000,
      unpricedKeys: ['8'],
    });
    if (ev.status !== 'refused') throw new Error('expected a refusal');
    expect(ev.message).toContain('25.0%');
    // A lower bound is not an expected value: it prices the 8 at nothing.
    expect(ev.lowerBoundCents).toBe(
      Math.round(0.25 * 6_300 + 0.5 * -900 + 0.25 * (-2_500 - 10_500))
    );
  });

  it('refuses when a priced outcome has an unknown cost rather than dropping it', () => {
    const ev = expectedValue([
      { key: 'a', probabilityPpm: 500_000, valueCents: 1_000 },
      { key: 'b', probabilityPpm: 500_000, valueCents: null },
    ]);
    expect(ev.status).toBe('refused');
  });

  it('leaves every figure unknown when the grader has no schedule and no fee is typed', () => {
    const { result } = quoteGradeDecision({
      position: 'owned',
      grader: 'CGC',
      paidPriceCents: null,
      rawPriceCents: 13_000,
      outcomes: [{ key: '10', label: 'CGC 10', salePriceCents: 22_000 }],
    });
    const ten = result.outcomes[0];
    expect(ten.grading.serviceFeeCents).toBeNull();
    expect(ten.grading.totalCents).toBeNull();
    expect(ten.netFromHereCents).toBeNull();
    expect(ten.gradingAdvantageCents).toBeNull();
    expect(result.missing.map((m) => m.code)).toContain('grading-fee');
    expect(
      solveBreakEvenSalePrice({
        slabSale: DEFAULT_COST_ASSUMPTIONS.slabSale,
        grading: { ...ten.grading, schedule: null },
        hurdleCents: 0,
      })
    ).toMatchObject({ status: 'impossible', reason: 'missing-costs' });
  });
});

describe('tier boundaries on the estimate schedule', () => {
  const base = {
    grader: 'psa',
    schedule: PSA_FEE_SCHEDULE_ESTIMATE,
    shipToGraderCents: 0,
    returnShippingCents: 0,
    insuranceCents: 0,
  };

  it('steps at every ceiling by one cent, with no gap between tiers', () => {
    const tiers = PSA_FEE_SCHEDULE_ESTIMATE.tiers;
    for (let i = 0; i < tiers.length - 1; i += 1) {
      const ceiling = tiers[i].maxDeclaredValueCents as number;
      expect(gradingCostFor({ ...base, declaredValueCents: ceiling }).serviceFeeCents).toBe(
        tiers[i].feeCents
      );
      expect(gradingCostFor({ ...base, declaredValueCents: ceiling + 1 }).serviceFeeCents).toBe(
        tiers[i + 1].feeCents
      );
    }
  });

  it('never bills an upcharge at the ceiling and bills it one cent above', () => {
    const input = { ...base, declaredValueCents: 50_000 };
    expect(gradingCostFor(input, 149_900).upchargeCents).toBe(0);
    expect(gradingCostFor(input, 149_901).upchargeCents).toBe(14_900 - 7_999);
    // A card worth less than declared never earns a refund of the tier.
    expect(gradingCostFor({ ...base, declaredValueCents: 200_000 }, 10_000).totalCents).toBe(
      14_900
    );
  });

  it('reads float dollars at a boundary as the cent the user typed', () => {
    expect(toCents(1499.0)).toBe(149_900);
    expect(toCents(1499.005)).toBe(149_901);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(1.005)).toBe(101);
    expect(toCents(-1.005)).toBe(-101);
  });
});

describe('two-outcome hurdle with inverted prices', () => {
  it('does not say any chance will do when the hit is the losing result', () => {
    // A 10 priced under the 9: the "hit" trails selling raw, the "miss" beats it.
    expect(
      solveMinGemProbability({ hitCents: -1_600, missCents: 5_600, alternativeCents: 0 })
    ).toMatchObject({ status: 'inverted' });
    expect(
      solveMinGemProbability({ hitCents: 5_600, missCents: 100, alternativeCents: 0 })
    ).toMatchObject({ status: 'always' });
    expect(
      solveMinGemProbability({ hitCents: -1, missCents: -2, alternativeCents: 0 })
    ).toMatchObject({ status: 'impossible', shortfallCents: 1 });
  });
});

describe('batch share at scale', () => {
  it('matches the full allocation for every card without building the batch', () => {
    for (const [total, n] of [
      [2_500, 3],
      [1_000, 7],
      [1, 4],
      [0, 5],
      [999, 1],
    ]) {
      const full = allocate(
        total,
        Array.from({ length: n }, () => 1)
      );
      for (let i = 0; i < n; i += 1) expect(perCardShare(total, n, i)).toBe(full[i]);
    }
    expect(perCardShare(2_500, 1_000_000_000)).toBe(1);
    expect(perCardShare(2_500, 1_000_000_000, 2_500)).toBe(0);
    expect(() => perCardShare(2_500, 0)).toThrow(RangeError);
    expect(() => perCardShare(2_500, 2.5)).toThrow(RangeError);
  });
});

describe('workable range', () => {
  it('accepts ordinary prices and rejects figures the engine cannot hold exactly', () => {
    expect(isWorkableDollars(0)).toBe(true);
    expect(isWorkableDollars(10_000_000)).toBe(true);
    expect(isWorkableDollars(10_000_000.01)).toBe(false);
    expect(isWorkableDollars(Number.NaN)).toBe(false);
    expect(isWorkableDollars(null)).toBe(false);
    // The ceiling itself still evaluates without overflow, at the highest fee the engine allows.
    const top = toCents(10_000_000);
    expect(() =>
      evaluateGradeDecision(
        golden({
          rawExitCents: top,
          rawSale: { ...SALE, marketplaceFeePpm: 500_000 },
          slabSale: { ...SALE, marketplaceFeePpm: 500_000 },
          acquisition: { paidPriceCents: 0, buyerShippingCents: 0 },
          outcomes: [{ key: '10', label: 'PSA 10', salePriceCents: top }],
          grading: { ...golden().grading, declaredValueCents: top },
        })
      )
    ).not.toThrow();
  });
});
