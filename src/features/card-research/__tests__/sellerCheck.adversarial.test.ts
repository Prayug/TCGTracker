import { describe, expect, it } from 'vitest';
import { cost } from '@tcgtracker/shared';
import { evaluateSellerPrice, rawVersusGraded, type SellerCheckInput } from '../sellerCheck';

// The brief's golden terms: 10% variable sale fee, $2 fixed fee, $3 seller shipping.
const SALE: cost.SaleTerms = {
  marketplaceFeePpm: 100_000,
  paymentFeePpm: 0,
  fixedFeeCents: 200,
  sellerShippingCents: 300,
};
const GOLDEN: cost.CostAssumptions = {
  ...cost.DEFAULT_COST_ASSUMPTIONS,
  rawSale: SALE,
  slabSale: SALE,
  grading: {
    ...cost.DEFAULT_COST_ASSUMPTIONS.grading,
    shipToGraderCents: 0,
    returnShippingCents: 0,
  },
};
const SLABS = [
  { key: 'psa-10', label: 'PSA 10', cents: 22_000 },
  { key: 'psa-9', label: 'PSA 9', cents: 14_000 },
];

const base: SellerCheckInput = {
  askCents: 10_000,
  shippingCents: 500,
  sellerType: 'online',
  condition: 'NM',
  basis: { cents: 13_000, date: '2026-12-15', stale: false },
  observed: [
    { date: '2026-12-01', price: 128 },
    { date: '2026-12-15', price: 131 },
  ],
  saleTerms: SALE,
};

describe('raw versus graded at the seller’s price (golden case through the cost engine)', () => {
  const golden = rawVersusGraded({
    askCents: 10_000,
    shippingCents: 500,
    taxCents: 0,
    basisCents: 13_000,
    grader: 'psa',
    slabs: SLABS,
    assumptions: GOLDEN,
    gradingFeeCents: 2_500,
    insuranceCents: 0,
  });

  it('raw nets $112 for a $7 profit; a 9 loses $9, a 10 makes $63 and beats raw by $56', () => {
    expect(golden?.raw).toEqual({ saleCents: 13_000, netCents: 11_200, profitCents: 700 });
    const ten = golden?.graded.find((g) => g.key === 'psa-10');
    const nine = golden?.graded.find((g) => g.key === 'psa-9');
    expect(ten).toMatchObject({ gradingCents: 2_500, profitCents: 6_300, vsRawCents: 5_600 });
    expect(nine).toMatchObject({ gradingCents: 2_500, profitCents: -900, vsRawCents: -1_600 });
  });

  it('agrees with the seller check’s own resale figure for the same terms', () => {
    const check = evaluateSellerPrice(base);
    expect(check.resale?.netCents).toBe(golden?.raw.netCents);
    expect(check.resale?.marginCents).toBe(golden?.raw.profitCents);
  });

  it('online with postage unstated: profit is unknown, never computed on $0 shipping', () => {
    const r = rawVersusGraded({
      askCents: 10_000,
      shippingCents: null,
      taxCents: 0,
      basisCents: 13_000,
      grader: 'psa',
      slabs: SLABS,
      assumptions: GOLDEN,
      gradingFeeCents: 2_500,
      insuranceCents: 0,
    });
    expect(r?.raw.profitCents).toBeNull();
    expect(r?.graded.every((g) => g.profitCents === null)).toBe(true);
    // Against selling raw needs no purchase price.
    expect(r?.graded.find((g) => g.key === 'psa-10')?.vsRawCents).toBe(5_600);
  });

  it('a grader with no fee schedule and no typed fee leaves grading unknown, never the PSA fee', () => {
    const r = rawVersusGraded({
      askCents: 10_000,
      shippingCents: 500,
      taxCents: 0,
      basisCents: 13_000,
      grader: 'cgc',
      slabs: [{ key: 'cgc-10', label: 'CGC 10', cents: 22_000 }],
      assumptions: GOLDEN,
    });
    expect(r?.graded[0].gradingCents).toBeNull();
    expect(r?.graded[0].profitCents).toBeNull();
    expect(r?.raw.profitCents).toBe(700);
  });

  it('nothing to compare without a priced slab, a basis or an ask', () => {
    const input = {
      askCents: 10_000,
      shippingCents: 500,
      taxCents: 0,
      basisCents: 13_000,
      grader: 'psa',
      slabs: SLABS,
    };
    expect(rawVersusGraded({ ...input, slabs: [] })).toBeNull();
    expect(rawVersusGraded({ ...input, basisCents: 0 })).toBeNull();
    expect(rawVersusGraded({ ...input, askCents: 0 })).toBeNull();
  });
});

describe('evaluateSellerPrice under hostile input', () => {
  it('an amount beyond the engine’s exact range asks for a check instead of throwing', () => {
    const huge = Number.MAX_SAFE_INTEGER - 1;
    expect(() => evaluateSellerPrice({ ...base, askCents: huge })).not.toThrow();
    expect(() => evaluateSellerPrice({ ...base, shippingCents: huge })).not.toThrow();
    const r = evaluateSellerPrice({ ...base, askCents: huge, shippingCents: huge });
    expect(r.status).toBe('need-quote');
    expect(r.next).toMatch(/too large/);
    expect(
      rawVersusGraded({
        askCents: huge,
        shippingCents: 500,
        taxCents: 0,
        basisCents: 13_000,
        grader: 'psa',
        slabs: SLABS,
      })
    ).toBeNull();
  });

  it('rounds purchase tax to the cent through the engine and judges the delivered total', () => {
    // 8.875% of $99.99 is $8.874...: $8.87, so $99.99 + $5.00 + $8.87.
    const r = evaluateSellerPrice({ ...base, askCents: 9_999, taxPercent: 8.875 });
    expect(r.deliveredCents).toBe(11_386);
    expect(r.verdict.totalCents).toBe(11_386);
  });

  it('never prints a range with identical ends in the verdict or the uncertainty', () => {
    const flat = [
      { date: '2026-12-01', price: 130 },
      { date: '2026-12-15', price: 130 },
    ];
    for (const askCents of [9_000, 13_000, 15_000]) {
      const r = evaluateSellerPrice({ ...base, askCents, shippingCents: 0, observed: flat });
      const text = [r.copy.headline, ...r.copy.lines, r.uncertainty, r.next].join(' ');
      expect(text).not.toMatch(/(\$[\d,]+\.\d{2})\s*(?:to|–|-)\s*\1/);
    }
  });

  it('a stale basis withholds the call even for a bargain, and still names what would settle it', () => {
    const r = evaluateSellerPrice({
      ...base,
      askCents: 1_000,
      basis: { cents: 13_000, date: '2026-06-01', stale: true },
    });
    expect(r.status).toBe('withheld');
    expect(r.withheld?.wouldSettle).toMatch(/last 30 days/);
  });
});
