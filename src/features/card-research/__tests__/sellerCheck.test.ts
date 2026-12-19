import { describe, expect, it } from 'vitest';
import { cost } from '@tcgtracker/shared';
import { evaluateSellerPrice, resaleTermsWords, type SellerCheckInput } from '../sellerCheck';

// The brief's golden terms: 10% variable sale fee, $2 fixed fee, $3 seller shipping.
const GOLDEN_TERMS: cost.SaleTerms = {
  marketplaceFeePpm: 100_000,
  paymentFeePpm: 0,
  fixedFeeCents: 200,
  sellerShippingCents: 300,
};

const observed = [
  { date: '2026-12-01', price: 128 },
  { date: '2026-12-08', price: 131 },
  { date: '2026-12-15', price: 130 },
];

const base: SellerCheckInput = {
  askCents: 10_000,
  shippingCents: 500,
  sellerType: 'online',
  condition: 'NM',
  basis: { cents: 13_000, date: '2026-12-15', stale: false },
  observed,
  saleTerms: GOLDEN_TERMS,
};

describe('evaluateSellerPrice', () => {
  it('golden case: $100 + $5 shipping against a $130 basis keeps $112 and clears $7', () => {
    const r = evaluateSellerPrice(base);
    expect(r.status).toBe('verdict');
    expect(r.deliveredCents).toBe(10_500);
    expect(r.resale).toEqual({ saleCents: 13_000, netCents: 11_200, marginCents: 700 });
    // $105 delivered is under every observed day ($128-$131).
    expect(r.verdict.kind).toBe('under-range');
    expect(r.verdict.diffCents).toBe(-2_500);
    expect(r.copy.lines.join(' ')).toMatch(/Confirm it is this exact print/);
    expect(r.next).toBe('Log what you paid once the print and finish check out.');
  });

  it('adds purchase tax through the engine and judges the delivered total', () => {
    const r = evaluateSellerPrice({ ...base, taxPercent: 8 });
    // 8% of $100 is $8: $100 + $5 + $8.
    expect(r.deliveredCents).toBe(11_300);
    expect(r.verdict.totalCents).toBe(11_300);
    expect(r.resale?.marginCents).toBe(-100);
  });

  it('in person with no shipping stated is handed over: shipping is zero, not unknown', () => {
    const r = evaluateSellerPrice({ ...base, sellerType: 'in-person', shippingCents: null });
    expect(r.deliveredCents).toBe(10_000);
    expect(r.shippingUnknown).toBe(false);
  });

  it('online with shipping unstated keeps the delivered price unknown and says so', () => {
    const r = evaluateSellerPrice({ ...base, shippingCents: null });
    expect(r.deliveredCents).toBeNull();
    expect(r.shippingUnknown).toBe(true);
    expect(r.resale?.marginCents).toBeNull();
    expect(r.copy.lines.join(' ')).toMatch(/before postage/);
  });

  it('says when shipping erases the discount', () => {
    const r = evaluateSellerPrice({
      ...base,
      askCents: 12_800,
      shippingCents: 400,
      observed: [],
    });
    // $128 alone is under $130; $132 shipped is not.
    expect(r.verdict.shippingErasesDiscount).toBe(true);
    expect(r.copy.lines.join(' ')).toMatch(/discount disappears after \$4\.00 shipping/);
  });

  it('an ask over the basis gets a counter at the basis less the extras', () => {
    const r = evaluateSellerPrice({ ...base, askCents: 15_000 });
    expect(r.verdict.kind).toBe('over-range');
    expect(r.next).toBe('Counter at $125.00 ($130.00 delivered), or pass.');
  });

  it('withholds the call when no price is on file, and says what would settle it', () => {
    const r = evaluateSellerPrice({ ...base, basis: null });
    expect(r.status).toBe('withheld');
    expect(r.withheld?.reason).toBe('no-basis');
    expect(r.withheld?.wouldSettle).toMatch(/exact print and finish/);
    expect(r.resale).toBeNull();
  });

  it('withholds the call on a stale basis', () => {
    const r = evaluateSellerPrice({
      ...base,
      basis: { cents: 13_000, date: '2026-09-01', stale: true },
    });
    expect(r.status).toBe('withheld');
    expect(r.withheld?.reason).toBe('stale-basis');
    expect(r.withheld?.why).toMatch(/Sep 1, 2026/);
  });

  it('withholds a bargain call on a worn copy when only Near Mint prices exist', () => {
    const r = evaluateSellerPrice({ ...base, condition: 'LP' });
    expect(r.status).toBe('withheld');
    expect(r.withheld?.reason).toBe('condition-unpriced');
    expect(r.uncertainty).toMatch(/Near Mint/);
    expect(r.withheld?.wouldSettle).toMatch(/^Lightly played sales of this print/);
  });

  it('still calls a worn copy priced over the Near Mint basis', () => {
    const r = evaluateSellerPrice({ ...base, condition: 'MP', askCents: 14_000, shippingCents: 0 });
    expect(r.status).toBe('verdict');
    expect(r.verdict.kind).toBe('over-range');
    expect(r.copy.lines.join(' ')).toMatch(/Near Mint price/);
  });

  it('names concentrated evidence instead of a range when every observation is the same', () => {
    const flat = [
      { date: '2026-12-01', price: 130 },
      { date: '2026-12-08', price: 130 },
    ];
    const r = evaluateSellerPrice({ ...base, askCents: 12_900, shippingCents: 0, observed: flat });
    expect(r.uncertainty).toMatch(/concentrated on one figure/);
    expect(r.uncertainty).not.toMatch(/\$130\.00 to \$130\.00/);
  });

  it('one observation is described as one, not as a history', () => {
    const r = evaluateSellerPrice({
      ...base,
      askCents: 12_900,
      shippingCents: 0,
      observed: [{ date: '2026-12-15', price: 130 }],
    });
    expect(r.uncertainty).toMatch(/One observed price/);
  });

  it('asks for a price before saying anything', () => {
    const r = evaluateSellerPrice({ ...base, askCents: null });
    expect(r.status).toBe('need-quote');
    expect(r.deliveredCents).toBeNull();
  });
});

describe('resaleTermsWords', () => {
  it('reads the terms from the engine', () => {
    expect(resaleTermsWords(GOLDEN_TERMS)).toBe('10%, $2.00 a sale, $3.00 postage');
    expect(resaleTermsWords()).toBe('13.25%, $0.30 a sale, $1.00 postage');
  });
});
