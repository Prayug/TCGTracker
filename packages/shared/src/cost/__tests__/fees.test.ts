import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COST_ASSUMPTIONS,
  NO_SALE_COSTS,
  PSA_FEE_SCHEDULE_ESTIMATE,
  allocate,
  allocateBatchCosts,
  applyRate,
  breakEvenForDecision,
  buildGradeDecisionInput,
  describeProvenance,
  divRound,
  expectedValue,
  formatAsOf,
  formatCents,
  getGraderFeeSchedule,
  gradingCostFor,
  gradingFeeEstimateUsd,
  insuranceEstimate,
  netSale,
  normalizeGraderId,
  perCardShare,
  quoteGradeDecision,
  rateFromFraction,
  rateFromPercent,
  selectTier,
  solveBreakEvenSalePrice,
  solveMinGemProbability,
  toCents,
  toCentsOrNull,
  type GraderFeeSchedule,
  type GradingCostInput,
  type SaleTerms,
} from '../index';

const TEN_PERCENT: SaleTerms = { ...NO_SALE_COSTS, marketplaceFeePpm: 100_000 };

function psaInput(
  declaredValueCents: number,
  extra: Partial<GradingCostInput> = {}
): GradingCostInput {
  return {
    grader: 'psa',
    schedule: PSA_FEE_SCHEDULE_ESTIMATE,
    declaredValueCents,
    shipToGraderCents: 0,
    returnShippingCents: 0,
    insuranceCents: 0,
    ...extra,
  };
}

describe('money primitives', () => {
  it('rounds dollars to cents half-up, from the decimal the user typed', () => {
    expect(toCents(1.005)).toBe(101);
    expect(toCents(-1.005)).toBe(-101);
    expect(toCents(2.675)).toBe(268);
    expect(toCents(19.999)).toBe(2_000);
    expect(toCents(1.005, 'floor')).toBe(100);
    expect(toCents(1.001, 'ceil')).toBe(101);
    expect(() => toCents(Number.NaN)).toThrow(RangeError);
  });

  it('keeps unknown amounts unknown instead of zero', () => {
    expect(toCentsOrNull(null)).toBeNull();
    expect(toCentsOrNull(undefined)).toBeNull();
    expect(toCentsOrNull(Number.NaN)).toBeNull();
    expect(toCentsOrNull('12')).toBeNull();
    expect(toCentsOrNull(0)).toBe(0);
  });

  it('divides with each named rounding mode, for both signs', () => {
    expect(divRound(5, 2, 'half-up')).toBe(3);
    expect(divRound(-5, 2, 'half-up')).toBe(-3);
    expect(divRound(5, 2, 'half-even')).toBe(2);
    expect(divRound(7, 2, 'half-even')).toBe(4);
    expect(divRound(-5, 2, 'floor')).toBe(-3);
    expect(divRound(-5, 2, 'ceil')).toBe(-2);
    expect(divRound(-1, 3, 'half-up')).toBe(0);
    expect(Object.is(divRound(-1, 3, 'half-up'), 0)).toBe(true);
  });

  it('reads rates exactly and applies them with stated rounding', () => {
    expect(rateFromPercent(13.25)).toBe(132_500);
    expect(rateFromFraction(0.1325)).toBe(132_500);
    // 13.25% of $79.99 is $10.598675.
    expect(applyRate(7_999, 132_500)).toBe(1_060);
    expect(applyRate(7_999, 132_500, 'floor')).toBe(1_059);
  });

  it('formats cents for display', () => {
    expect(formatCents(123_450)).toBe('$1,234.50');
    expect(formatCents(-900)).toBe('-$9.00');
  });
});

describe('selling terms', () => {
  it('bills marketplace and payment fees separately, plus fixed fee and shipping', () => {
    const sale = netSale(10_001, {
      marketplaceFeePpm: 132_500,
      paymentFeePpm: 29_000,
      fixedFeeCents: 30,
      sellerShippingCents: 500,
    });
    // 13.25% of 100.01 = 13.2513 -> 13.25; 2.9% = 2.9003 -> 2.90.
    expect(sale.marketplaceFeeCents).toBe(1_325);
    expect(sale.paymentFeeCents).toBe(290);
    expect(sale.variableFeeCents).toBe(1_615);
    expect(sale.netCents).toBe(10_001 - 1_615 - 30 - 500);
  });

  it('rejects fees of 100% or more rather than clamping them', () => {
    expect(() => netSale(100, { ...NO_SALE_COSTS, marketplaceFeePpm: 1_000_000 })).toThrow();
    expect(() =>
      netSale(100, { ...NO_SALE_COSTS, marketplaceFeePpm: 600_000, paymentFeePpm: 400_000 })
    ).toThrow();
  });
});

describe('fee tiers', () => {
  it('puts a declared value on the lower tier at the exact ceiling and the next tier one cent above', () => {
    const tier = (cents: number) => selectTier(PSA_FEE_SCHEDULE_ESTIMATE, cents)?.tier.name;
    expect(tier(0)).toBe('Regular');
    expect(tier(149_900)).toBe('Regular');
    expect(tier(149_901)).toBe('Express');
    expect(tier(299_900)).toBe('Express');
    expect(tier(299_901)).toBe('Super Express');
    expect(tier(499_900)).toBe('Super Express');
    expect(tier(499_901)).toBe('Walk-Through');
    expect(gradingCostFor(psaInput(149_900)).serviceFeeCents).toBe(7_999);
    expect(gradingCostFor(psaInput(149_901)).serviceFeeCents).toBe(14_900);
  });

  it('starts the insurance estimate one cent above its threshold', () => {
    const ins = DEFAULT_COST_ASSUMPTIONS.grading.insurance;
    expect(insuranceEstimate(ins, 49_900)).toBe(0);
    expect(insuranceEstimate(ins, 49_950)).toBe(1);
    expect(insuranceEstimate(ins, 100_000)).toBe(1_002);
    expect(insuranceEstimate(ins, null)).toBeNull();
    expect(insuranceEstimate(null, 100_000)).toBe(0);
  });

  it('bills an upcharge when the graded card is worth more than the tier it was sent under', () => {
    const declaredLow = psaInput(100_000);
    const same = gradingCostFor(declaredLow, 149_900);
    expect(same.upchargeCents).toBe(0);
    const bumped = gradingCostFor(declaredLow, 149_901);
    expect(bumped.serviceFeeCents).toBe(7_999);
    expect(bumped.upchargeCents).toBe(14_900 - 7_999);
    expect(bumped.upchargedToTierName).toBe('Express');
    expect(bumped.totalCents).toBe(14_900);
    // Worth less than declared: no refund, no upcharge.
    expect(gradingCostFor(psaInput(200_000), 50_000).totalCents).toBe(14_900);
  });

  it('counts insurance once, as its own line', () => {
    const cost = gradingCostFor(
      psaInput(100_000, {
        shipToGraderCents: 1_000,
        returnShippingCents: 1_500,
        insuranceCents: 1_002,
      })
    );
    expect(cost.serviceFeeCents).toBe(7_999);
    expect(cost.insuranceCents).toBe(1_002);
    expect(cost.totalCents).toBe(7_999 + 1_000 + 1_500 + 1_002);
  });

  it('lets a typed-in fee win and leaves a missing part unknown', () => {
    const typed = gradingCostFor(psaInput(100_000, { serviceFeeOverrideCents: 2_500 }), 900_000);
    expect(typed.serviceFeeCents).toBe(2_500);
    expect(typed.upchargeCents).toBe(0);
    const noShipping = gradingCostFor(psaInput(100_000, { returnShippingCents: null }));
    expect(noShipping.totalCents).toBeNull();
    expect(noShipping.missing.map((m) => m.code)).toEqual(['return-shipping']);
  });

  it('marks the schedule as an editable estimate with a source and date', () => {
    const p = PSA_FEE_SCHEDULE_ESTIMATE.provenance;
    expect(p.status).toBe('editable-estimate');
    expect(p.verifiedOn).toBeNull();
    expect(p.asOf).toBe('2026-06');
    expect(describeProvenance(p)).toMatch(/^Editable estimate as of June 2026\./);
    expect(formatAsOf('2026-12-03')).toBe('3 December 2026');
    expect(formatAsOf('sometime')).toBe('sometime');
    expect(DEFAULT_COST_ASSUMPTIONS.provenance.status).toBe('editable-estimate');
  });
});

describe('per-grader schedules', () => {
  const prices = {
    position: 'owned' as const,
    paidPriceCents: null,
    rawPriceCents: 13_000,
    outcomes: [{ key: '10', label: 'Gem 10', salePriceCents: 60_000 }],
  };

  it('never applies the PSA schedule to another grader', () => {
    expect(getGraderFeeSchedule('PSA')?.id).toBe('psa-estimate-2026-06');
    for (const grader of ['cgc', 'bgs', 'Beckett', 'sgc', 'tag', 'ace', '']) {
      expect(getGraderFeeSchedule(grader)).toBeNull();
      expect(gradingFeeEstimateUsd(grader, 600)).toBeNull();
      const { result, schedule } = quoteGradeDecision({ ...prices, grader });
      expect(schedule).toBeNull();
      expect(result.outcomes[0].grading.serviceFeeCents).toBeNull();
      expect(result.outcomes[0].gradingAdvantageCents).toBeNull();
      expect(result.missing.map((m) => m.code)).toContain('grading-fee');
    }
    expect(normalizeGraderId(' Beckett ')).toBe('bgs');
  });

  it('prices another grader from the fee the user enters', () => {
    const { result } = quoteGradeDecision({
      ...prices,
      grader: 'cgc',
      serviceFeeOverrideCents: 1_800,
    });
    const ten = result.outcomes[0];
    expect(ten.grading.serviceFeeCents).toBe(1_800);
    expect(ten.grading.tierName).toBeNull();
    expect(ten.gradingAdvantageCents).not.toBeNull();
  });

  it('declares the best graded price, not the raw cost', () => {
    const input = buildGradeDecisionInput({ ...prices, grader: 'psa', paidPriceCents: 500 });
    expect(input.grading.declaredValueCents).toBe(60_000);
    // 2% of the $101 above $499.
    expect(input.grading.insuranceCents).toBe(202);
    const noSlabPrice = buildGradeDecisionInput({
      ...prices,
      grader: 'psa',
      outcomes: [{ key: '10', label: 'PSA 10', salePriceCents: null }],
    });
    expect(noSlabPrice.grading.declaredValueCents).toBe(13_000);
  });

  it('keeps the dollar helper equal to the schedule', () => {
    expect(gradingFeeEstimateUsd('psa', 80)).toEqual({
      fee: 79.99,
      baseFee: 79.99,
      insurance: 0,
      tier: 'Regular',
      scheduleId: 'psa-estimate-2026-06',
    });
    expect(gradingFeeEstimateUsd('psa', 1_000)).toMatchObject({ fee: 90.01, insurance: 10.02 });
    expect(gradingFeeEstimateUsd('psa', 8_000)?.tier).toBe('Walk-Through');
  });
});

describe('batch freight', () => {
  it('splits one shipment across the batch instead of charging it on every card', () => {
    const cards = [
      { id: 'a', declaredValueCents: 10_000 },
      { id: 'b', declaredValueCents: 20_000 },
      { id: 'c', declaredValueCents: 70_000 },
    ];
    const parts = allocateBatchCosts(
      { shipToGraderCents: 1_000, returnShippingCents: 1_500, insuranceCents: 1_000 },
      cards
    );
    expect(parts.map((p) => p.shipToGraderCents)).toEqual([334, 333, 333]);
    expect(parts.map((p) => p.returnShippingCents)).toEqual([500, 500, 500]);
    // Insurance follows declared value.
    expect(parts.map((p) => p.insuranceCents)).toEqual([100, 200, 700]);
    const total = parts.reduce(
      (s, p) => s + p.shipToGraderCents + p.returnShippingCents + p.insuranceCents,
      0
    );
    expect(total).toBe(3_500);
  });

  it('distributes leftover cents the same way every time', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(101, [1, 1, 1])).toEqual([34, 34, 33]);
    // Largest remainder first: 10 x 2/7 = 2.857, 10 x 5/7 = 7.142.
    expect(allocate(10, [2, 5])).toEqual([3, 7]);
    expect(allocate(7, [0, 0])).toEqual([4, 3]);
    expect(allocate(0, [3, 4])).toEqual([0, 0]);
    for (const total of [1, 99, 2_500, 12_345]) {
      for (const n of [1, 2, 3, 7, 20]) {
        const parts = allocate(
          total,
          Array.from({ length: n }, () => 1)
        );
        expect(parts.reduce((s, p) => s + p, 0)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('lowers the per-card grading cost as the batch grows', () => {
    const quote = (batchSize: number) =>
      quoteGradeDecision({
        position: 'owned',
        grader: 'psa',
        paidPriceCents: null,
        rawPriceCents: 4_000,
        outcomes: [{ key: '10', label: 'PSA 10', salePriceCents: 40_000 }],
        batchSize,
      }).result.outcomes[0];
    expect(quote(1).grading.totalCents).toBe(7_999 + 1_000 + 1_500);
    expect(quote(20).grading.totalCents).toBe(7_999 + 50 + 75);
    expect(perCardShare(2_500, 3, 0)).toBe(834);
    expect(perCardShare(2_500, 3, 2)).toBe(833);
    expect(quote(20).gradingAdvantageCents).toBe((quote(1).gradingAdvantageCents ?? 0) + 2_375);
  });
});

describe('break-even sale price under tiered fees', () => {
  // Declared at $1,000 on the Regular tier: a slab worth more than $1,499 is
  // upcharged to Express, so net proceeds drop $69.01 at the boundary.
  const grading = psaInput(100_000);

  it('skips the straight-line answer when it lands past a tier ceiling', () => {
    // Straight line on the Regular fee: (1300 + 79.99) / 0.9 = $1,533.32, which
    // is in Express territory, where the real answer is (1300 + 149) / 0.9.
    const solved = solveBreakEvenSalePrice({
      slabSale: TEN_PERCENT,
      grading,
      hurdleCents: 130_000,
    });
    expect(solved).toMatchObject({
      status: 'ok',
      salePriceCents: 161_000,
      netSaleCents: 144_900,
      gradingCostCents: 14_900,
      tierName: 'Express',
      lossBands: [],
    });
    // One cent less does not clear, and neither does the straight-line figure.
    const at = (s: number) =>
      netSale(s, TEN_PERCENT).netCents - (gradingCostFor(grading, s).totalCents ?? 0);
    expect(at(160_999)).toBeLessThan(130_000);
    expect(at(153_333)).toBeLessThan(130_000);
    expect(at(161_000)).toBe(130_000);
  });

  it('reports the band above a ceiling where a higher sale nets less', () => {
    const solved = solveBreakEvenSalePrice({
      slabSale: TEN_PERCENT,
      grading,
      hurdleCents: 126_811,
    });
    expect(solved).toMatchObject({
      status: 'ok',
      salePriceCents: 149_789,
      tierName: 'Regular',
      lossBands: [{ fromCents: 149_901, toCents: 157_456 }],
    });
  });

  it('matches the closed form when there is one flat fee', () => {
    const solved = solveBreakEvenSalePrice({
      slabSale: { ...TEN_PERCENT, fixedFeeCents: 200, sellerShippingCents: 300 },
      grading: psaInput(22_000, { serviceFeeOverrideCents: 2_500 }),
      hurdleCents: 11_200,
    });
    // (112 + 25 + 5) / 0.9 = 157.78 rounded up to the cent that clears.
    expect(solved).toMatchObject({ status: 'ok', salePriceCents: 15_778 });
  });

  it('says impossible when the schedule stops before any price clears', () => {
    const capped: GraderFeeSchedule = {
      ...PSA_FEE_SCHEDULE_ESTIMATE,
      id: 'test-capped',
      tiers: [
        {
          id: 'a',
          name: 'A',
          maxDeclaredValueCents: 50_000,
          feeCents: 2_000,
          turnaroundBusinessDays: 10,
        },
        {
          id: 'b',
          name: 'B',
          maxDeclaredValueCents: 100_000,
          feeCents: 5_000,
          turnaroundBusinessDays: 5,
        },
      ],
    };
    const solved = solveBreakEvenSalePrice({
      slabSale: TEN_PERCENT,
      grading: { ...psaInput(40_000), schedule: capped },
      hurdleCents: 200_000,
    });
    expect(solved).toMatchObject({
      status: 'impossible',
      reason: 'no-price-clears',
      ceilingCents: 100_000,
    });
  });

  it('says impossible, naming what is missing, when there is no fee to work from', () => {
    const input = buildGradeDecisionInput({
      position: 'owned',
      grader: 'cgc',
      paidPriceCents: null,
      rawPriceCents: 13_000,
      outcomes: [{ key: '10', label: 'CGC 10', salePriceCents: 60_000 }],
    });
    const solved = breakEvenForDecision(input, 'sell-raw');
    expect(solved.status).toBe('impossible');
    if (solved.status !== 'impossible') throw new Error('expected impossible');
    expect(solved.reason).toBe('missing-costs');
    expect(solved.missing.map((m) => m.code)).toEqual(['grading-fee']);
    // Against the cash cost, an unknown purchase price is what is missing.
    const againstCost = breakEvenForDecision({ ...input, grading: psaInput(60_000) }, 'cash-cost');
    expect(againstCost).toMatchObject({ status: 'impossible', reason: 'missing-costs' });
  });

  it('solves a decision against selling raw and against the cash paid', () => {
    const input = buildGradeDecisionInput({
      position: 'prospective',
      grader: 'psa',
      paidPriceCents: 4_000,
      rawPriceCents: 4_000,
      outcomes: [{ key: '10', label: 'PSA 10', salePriceCents: 40_000 }],
    });
    const vsRaw = breakEvenForDecision(input, 'sell-raw');
    const vsCash = breakEvenForDecision(input, 'cash-cost');
    if (vsRaw.status !== 'ok' || vsCash.status !== 'ok') throw new Error('expected answers');
    const slab = DEFAULT_COST_ASSUMPTIONS.slabSale;
    const rawNet = netSale(4_000, DEFAULT_COST_ASSUMPTIONS.rawSale).netCents;
    const grade = 7_999 + 2_500;
    expect(netSale(vsRaw.salePriceCents, slab).netCents - grade).toBeGreaterThanOrEqual(rawNet);
    expect(netSale(vsRaw.salePriceCents - 1, slab).netCents - grade).toBeLessThan(rawNet);
    expect(netSale(vsCash.salePriceCents, slab).netCents - grade).toBeGreaterThanOrEqual(4_100);
    expect(netSale(vsCash.salePriceCents - 1, slab).netCents - grade).toBeLessThan(4_100);
  });
});

describe('minimum gem probability', () => {
  it('is zero when even a miss matches the alternative', () => {
    expect(
      solveMinGemProbability({ hitCents: 900, missCents: 100, alternativeCents: 100 })
    ).toEqual({
      status: 'always',
      scenario: 'two-outcome',
    });
  });

  it('is impossible when even a certain hit falls short', () => {
    expect(
      solveMinGemProbability({ hitCents: 500, missCents: -900, alternativeCents: 700 })
    ).toMatchObject({ status: 'impossible', shortfallCents: 200 });
  });

  it('rounds the threshold up so meeting it always suffices', () => {
    const t = solveMinGemProbability({ hitCents: 200, missCents: -100, alternativeCents: 0 });
    expect(t).toMatchObject({
      status: 'threshold',
      reduced: { numerator: 1, denominator: 3 },
      probabilityPpm: 333_334,
    });
    expect(
      solveMinGemProbability({ hitCents: 700, missCents: -900, alternativeCents: 700 })
    ).toMatchObject({ status: 'threshold', probabilityPpm: 1_000_000 });
  });
});

describe('expected value guards', () => {
  it('does not spread a missing share of probability over the other outcomes', () => {
    const ev = expectedValue([
      { key: '10', probabilityPpm: 250_000, valueCents: 6_300 },
      { key: '9', probabilityPpm: 500_000, valueCents: -900 },
    ]);
    expect(ev).toMatchObject({ status: 'refused', reason: 'mass-not-one', totalMassPpm: 750_000 });
  });

  it('carries an immaterial unpriced sliver at its floor, and refuses without a floor', () => {
    const entries = [
      { key: '10', probabilityPpm: 495_000, valueCents: 10_000 },
      { key: '9', probabilityPpm: 500_000, valueCents: 0 },
      { key: '1', probabilityPpm: 5_000, valueCents: null, floorCents: -4_000 },
    ];
    expect(expectedValue(entries)).toMatchObject({
      status: 'ok',
      expectedCents: 4_930,
      unpricedMassPpm: 5_000,
      unpricedKeys: ['1'],
    });
    expect(expectedValue(entries.map((e) => ({ ...e, floorCents: undefined })))).toMatchObject({
      status: 'refused',
      reason: 'unpriced-mass',
      unpricedMassPpm: 5_000,
    });
    // The same sliver is material under a stricter threshold.
    expect(expectedValue(entries, { materialUnpricedPpm: 1_000 })).toMatchObject({
      status: 'refused',
      reason: 'unpriced-mass',
      lowerBoundCents: 4_930,
    });
  });

  it('refuses an empty scenario', () => {
    expect(expectedValue([])).toMatchObject({ status: 'refused', reason: 'no-outcomes' });
  });
});
