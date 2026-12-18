import { cost } from '@tcgtracker/shared';
import {
  computeDealMoney,
  shippingAllowanceCents,
  taxRatePpmFromPercent,
} from '../deals/dealMoney';

const base = {
  listingPriceUsd: 80,
  currency: 'USD',
  shippingUsd: 4.5,
  shippingKnown: true,
  listingType: 'bin' as const,
  graded: false,
  marketValueUsd: 120,
};

describe('deal money', () => {
  it('adds stated shipping to the price in whole cents', () => {
    const money = computeDealMoney({ ...base, listingPriceUsd: 19.99, shippingUsd: 0.01 })!;
    expect(money.priceCents).toBe(1999);
    expect(money.shippingCents).toBe(1);
    expect(money.deliveredCents).toBe(2000);
    expect(money.deliveredLowCents).toBe(2000);
    expect(money.deliveredHighCents).toBe(2000);
  });

  it('treats shipping eBay did not state as unknown, not free', () => {
    const money = computeDealMoney({ ...base, shippingUsd: 0, shippingKnown: false })!;
    expect(money.shippingCents).toBeNull();
    expect(money.deliveredCents).toBeNull();
    expect(money.deliveredLowCents).toBe(8000);
    expect(money.deliveredHighCents).toBe(8000 + shippingAllowanceCents(false));
    expect(money.uncertainty).toContain('shipping_unknown');
  });

  it('uses the slab allowance for a graded card with unknown shipping', () => {
    const money = computeDealMoney({
      ...base,
      graded: true,
      shippingUsd: 0,
      shippingKnown: false,
    })!;
    expect(money.shippingAllowanceCents).toBe(
      cost.DEFAULT_COST_ASSUMPTIONS.slabPurchaseShippingCents
    );
    expect(money.deliveredHighCents - money.deliveredLowCents).toBe(money.shippingAllowanceCents);
  });

  it('leaves tax out, and says so, when no rate was given', () => {
    const money = computeDealMoney(base)!;
    expect(money.taxCents).toBeNull();
    expect(money.taxRatePpm).toBeNull();
    expect(money.uncertainty).toContain('tax_not_included');
    expect(money.deliveredCents).toBe(8450);
  });

  it('applies an optional tax rate to price and shipping, rounded half-up to a cent', () => {
    // 8.25% of $84.50 is $6.97125.
    const money = computeDealMoney({ ...base, taxRatePpm: taxRatePpmFromPercent(8.25) })!;
    expect(money.taxCents).toBe(697);
    expect(money.deliveredCents).toBe(8450 + 697);
    expect(money.uncertainty).not.toContain('tax_not_included');
  });

  it('refuses a listing priced in another currency instead of reading it as dollars', () => {
    expect(computeDealMoney({ ...base, currency: 'GBP' })).toBeNull();
    expect(computeDealMoney({ ...base, currency: 'usd' })).not.toBeNull();
  });

  it("does not present an auction's current bid as a purchase", () => {
    const money = computeDealMoney({ ...base, listingType: 'auction' })!;
    expect(money.priceIsFinal).toBe(false);
    expect(money.uncertainty).toContain('auction_not_final');
    expect(money.netAfterResaleCents).toBeNull();
    // What a sale would bring is still shown, so a bidder can set a ceiling.
    expect(money.exit).not.toBeNull();
  });

  it('nets exit proceeds with the shared cost engine and the high delivered cost', () => {
    const money = computeDealMoney({ ...base, shippingUsd: 0, shippingKnown: false })!;
    const sale = cost.netSale(12_000, cost.DEFAULT_COST_ASSUMPTIONS.rawSale);
    expect(money.exit).toEqual({
      saleCents: 12_000,
      sellingFeesCents: sale.variableFeeCents + sale.fixedFeeCents,
      outboundShippingCents: sale.sellerShippingCents,
      proceedsCents: sale.netCents,
    });
    expect(money.netAfterResaleCents).toBe(sale.netCents - money.deliveredHighCents);
    expect(money.assumptions.status).toBe('editable-estimate');
  });

  it('has no exit figure without a market price', () => {
    const money = computeDealMoney({ ...base, marketValueUsd: null })!;
    expect(money.exit).toBeNull();
    expect(money.netAfterResaleCents).toBeNull();
  });

  it('reads a typed tax percentage and rejects nonsense', () => {
    expect(taxRatePpmFromPercent('8.25')).toBe(82_500);
    expect(taxRatePpmFromPercent(0)).toBeNull();
    expect(taxRatePpmFromPercent(-3)).toBeNull();
    expect(taxRatePpmFromPercent(60)).toBeNull();
    expect(taxRatePpmFromPercent('abc')).toBeNull();
    expect(taxRatePpmFromPercent(undefined)).toBeNull();
  });
});
