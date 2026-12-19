import { describe, expect, it } from 'vitest';
import {
  buildCalculatorModel,
  calculatorDefaults,
  type CalculatorInputs,
} from '../gradingEconomics';

/**
 * The brief's arithmetic case through the calculator form: 10% selling fee,
 * $2 fixed fee, $3 postage, $100 paid plus $5 shipping, $25 of grading, and
 * raw / PSA 9 / PSA 10 selling for $130 / $140 / $220.
 */
function golden(overrides: Partial<CalculatorInputs> = {}): CalculatorInputs {
  return {
    grader: 'psa',
    paid: 100,
    purchaseExtras: 5,
    rawPrice: 130,
    slabs: [
      { key: 'psa-10', label: 'PSA 10', price: 220 },
      { key: 'psa-9', label: 'PSA 9', price: 140 },
    ],
    declaredValue: null,
    gradingFee: 25,
    shipToGrader: 0,
    returnShipping: 0,
    insurance: 0,
    batchSize: 1,
    sellerFeePct: 10,
    fixedFee: 2,
    slabPostage: 3,
    rawPostage: 3,
    priceChangePct: 0,
    topGradeChancePct: null,
    ...overrides,
  };
}

describe('grading calculator model', () => {
  it('reproduces the golden case to the cent', () => {
    const m = buildCalculatorModel(golden());
    expect(m.error).toBeNull();
    expect(m.cashCost).toBe(105);
    expect(m.sellRaw).toEqual({ salePrice: 130, net: 112, profit: 7 });
    expect(m.rows.map((r) => r.profit)).toEqual([63, -9]);
    expect(m.rows.map((r) => r.vsRaw)).toEqual([56, -16]);
    expect(m.rows[0].netAfterSelling).toBe(193);
    expect(m.gradingCost.total).toBe(25);
    expect(m.hurdle?.result).toMatchObject({
      status: 'threshold',
      numeratorCents: 1_600,
      denominatorCents: 7_200,
    });
    expect(m.missing).toEqual([]);
    expect(m.feeSource).toBe('Grading fee: your own figure.');
  });

  it('shows an expected figure only for a chance the user types in', () => {
    expect(buildCalculatorModel(golden()).expected).toBeNull();
    const m = buildCalculatorModel(golden({ topGradeChancePct: 25 }));
    // 0.25 x 56 + 0.75 x -16: $2 better than selling raw.
    expect(m.expected?.result).toMatchObject({ status: 'ok', expectedCents: 200 });
  });

  it('still compares with selling raw when the purchase price is blank', () => {
    const m = buildCalculatorModel(golden({ paid: null }));
    expect(m.cashCost).toBeNull();
    expect(m.rows.map((r) => r.profit)).toEqual([null, null]);
    expect(m.sellRaw?.profit).toBeNull();
    expect(m.rows.map((r) => r.vsRaw)).toEqual([56, -16]);
    expect(m.missing).toEqual(['what you paid']);
    expect(m.breakEvenVsCost).toMatchObject({ status: 'impossible', reason: 'missing-costs' });
  });

  it('solves the break-even slab price against selling raw and against the cash paid', () => {
    const m = buildCalculatorModel(golden());
    // (112 + 25 + 5) / 0.9 and (105 + 25 + 5) / 0.9, each rounded up to the cent that clears.
    expect(m.breakEvenVsRaw).toMatchObject({ status: 'ok', salePriceCents: 15_778 });
    expect(m.breakEvenVsCost).toMatchObject({ status: 'ok', salePriceCents: 15_000 });
  });

  it('leaves a blanked sale price unknown and refuses to average over it', () => {
    const m = buildCalculatorModel(
      golden({
        slabs: [
          { key: 'psa-10', label: 'PSA 10', price: 220 },
          { key: 'psa-9', label: 'PSA 9', price: null },
        ],
        topGradeChancePct: 25,
      })
    );
    expect(m.rows[1].vsRaw).toBeNull();
    expect(m.rows[1].profit).toBeNull();
    expect(m.rows[0].vsRaw).toBe(56);
    expect(m.missing).toEqual(['a sale price for PSA 9']);
    expect(m.hurdle?.result).toBeNull();
    expect(m.expected?.result).toMatchObject({
      status: 'refused',
      reason: 'unpriced-mass',
      unpricedMassPpm: 750_000,
    });
  });

  it('applies a slab price drop while the card is away', () => {
    const m = buildCalculatorModel(golden({ priceChangePct: -10 }));
    expect(m.rows[0].salePrice).toBe(198);
    expect(m.rows[0].profit).toBe(43.2);
    expect(m.sellRaw?.profit).toBe(7);
  });

  it('splits submission shipping across the batch', () => {
    const one = buildCalculatorModel(golden({ shipToGrader: 10, returnShipping: 15 }));
    const twenty = buildCalculatorModel(
      golden({ shipToGrader: 10, returnShipping: 15, batchSize: 20 })
    );
    expect(one.gradingCost.freight).toBe(25);
    expect(twenty.gradingCost.freight).toBe(1.25);
    expect(twenty.rows[0].vsRaw).toBe((one.rows[0].vsRaw ?? 0) + 23.75);
  });

  it('uses the schedule when the fee is blank, with its source and date', () => {
    const m = buildCalculatorModel(golden({ gradingFee: null }));
    expect(m.gradingCost.fee).toBe(79.99);
    expect(m.gradingCost.tier).toBe('Regular');
    expect(m.defaults.gradingFee).toBe(79.99);
    expect(m.feeSource).toMatch(/PSA \(estimate\)\. Editable estimate as of June 2026/);
  });

  it('never borrows the PSA fee for another grading company', () => {
    const m = buildCalculatorModel(golden({ grader: 'cgc', gradingFee: null }));
    expect(m.defaults.gradingFee).toBeNull();
    expect(m.gradingCost.fee).toBeNull();
    expect(m.gradingCost.total).toBeNull();
    expect(m.rows.map((r) => r.vsRaw)).toEqual([null, null]);
    expect(m.missing).toContain('the grading fee');
    expect(m.breakEvenVsRaw).toMatchObject({ status: 'impossible', reason: 'missing-costs' });
    expect(m.feeSource).toMatch(/no schedule on file/);

    const typed = buildCalculatorModel(golden({ grader: 'cgc', gradingFee: 18 }));
    expect(typed.gradingCost.fee).toBe(18);
    expect(typed.rows[0].vsRaw).toBe(56 + 7);
  });

  it('shows an upcharge when a low declared value meets a high sale price', () => {
    const m = buildCalculatorModel(
      golden({
        gradingFee: null,
        declaredValue: 500,
        slabs: [{ key: 'psa-10', label: 'PSA 10', price: 2_000 }],
      })
    );
    expect(m.gradingCost.tier).toBe('Regular');
    expect(m.rows[0].upcharge).toBe(69.01);
    expect(m.rows[0].upchargedTo).toBe('Express');
    expect(m.rows[0].gradingCost).toBe(149);
  });

  it('falls back to the default assumption for a blank field, not to zero', () => {
    const d = calculatorDefaults('psa', 400);
    expect(d).toMatchObject({
      gradingFee: 79.99,
      feeTier: 'Regular',
      insurance: 0,
      purchaseExtras: 1,
      shipToGrader: 10,
      returnShipping: 15,
      sellerFeePct: 13.25,
      fixedFee: 0.3,
      slabPostage: 5,
      rawPostage: 1,
    });
    const blank = buildCalculatorModel(
      golden({
        sellerFeePct: null,
        fixedFee: null,
        slabPostage: null,
        rawPostage: null,
        shipToGrader: null,
        returnShipping: null,
        insurance: null,
        purchaseExtras: null,
      })
    );
    // 130 - 17.23 - 0.30 - 1.00 (13.25% of $130 is $17.225, billed as $17.23).
    expect(blank.sellRaw?.net).toBe(111.47);
    expect(blank.gradingCost.freight).toBe(25);
    expect(blank.cashCost).toBe(101);
  });

  it('rejects inputs that cannot be used instead of clamping them', () => {
    expect(buildCalculatorModel(golden({ sellerFeePct: 100 })).error).toMatch(/under 100%/);
    expect(buildCalculatorModel(golden({ priceChangePct: -150 })).error).toMatch(/100%/);
    expect(buildCalculatorModel(golden({ topGradeChancePct: 120 })).error).toMatch(/between 0%/);
  });
});
