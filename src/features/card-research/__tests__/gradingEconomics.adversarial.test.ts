import { describe, expect, it } from 'vitest';
import { buildCalculatorModel, type CalculatorInputs } from '../gradingEconomics';

function inputs(overrides: Partial<CalculatorInputs> = {}): CalculatorInputs {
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

describe('calculator model under hostile input', () => {
  it.each([
    ['a mistyped huge paid price', { paid: 1e12 }],
    ['a mistyped huge raw price', { rawPrice: 1e12 }],
    ['a mistyped huge declared value', { declaredValue: 1e12 }],
    ['a huge grading fee', { gradingFee: 1e12 }],
    ['a huge slab price', { slabs: [{ key: 'psa-10', label: 'PSA 10', price: 5e9 }] }],
    ['a huge slab price with a tax-sized fee', { sellerFeePct: 99.9999, rawPrice: 8e9 }],
    ['a huge batch', { batchSize: 1e9 }],
    ['a huge price move', { priceChangePct: 1e9 }],
    ['NaN everywhere', { paid: NaN, rawPrice: NaN, declaredValue: NaN, gradingFee: NaN }],
  ] as Array<[string, Partial<CalculatorInputs>]>)('does not throw on %s', (_name, overrides) => {
    expect(() => buildCalculatorModel(inputs(overrides))).not.toThrow();
  });

  it('turns an unusable amount into the model error, with nothing computed', () => {
    const m = buildCalculatorModel(inputs({ paid: 1e12 }));
    expect(m.error).toMatch(/too large/);
    expect(m.rows).toEqual([]);
    expect(m.sellRaw).toBeNull();
  });

  it('prices one card of a very large batch without building the batch', () => {
    const m = buildCalculatorModel(
      inputs({ batchSize: 1e9, shipToGrader: 10, returnShipping: 15 })
    );
    expect(m.error).toBeNull();
    expect(m.gradingCost.freight).toBe(0.02);
  });

  it('does not call it a sure thing when the top grade is priced under the next one', () => {
    const m = buildCalculatorModel(
      inputs({
        slabs: [
          { key: 'psa-10', label: 'PSA 10', price: 140 },
          { key: 'psa-9', label: 'PSA 9', price: 220 },
        ],
      })
    );
    expect(m.hurdle?.result?.status).toBe('inverted');
  });

  it('is the same on every call', () => {
    expect(buildCalculatorModel(inputs())).toEqual(buildCalculatorModel(inputs()));
  });

  it('keeps the vs-raw answer when the purchase price is blank and reports profit as unknown', () => {
    const m = buildCalculatorModel(inputs({ paid: null }));
    expect(m.rows[0].vsRaw).toBe(56);
    expect(m.rows[0].profit).toBeNull();
    expect(m.sellRaw?.profit).toBeNull();
    expect(m.missing).toContain('what you paid');
  });

  it('does not turn a blank grading fee for a grader with no schedule into $0', () => {
    const m = buildCalculatorModel(inputs({ grader: 'cgc', gradingFee: null }));
    expect(m.gradingCost.fee).toBeNull();
    expect(m.gradingCost.total).toBeNull();
    expect(m.rows.every((r) => r.vsRaw == null && r.profit == null)).toBe(true);
    expect(m.breakEvenVsRaw).toMatchObject({ status: 'impossible', reason: 'missing-costs' });
  });
});
