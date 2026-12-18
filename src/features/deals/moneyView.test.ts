import { describe, expect, it } from 'vitest';
import { bidCeilingCents, formatCents, moneyView } from './moneyView';
import type { Deal, DealMoney } from './types';

const assumptions: DealMoney['assumptions'] = {
  status: 'assumed',
  marketplaceFeePpm: 132_500,
  fixedFeeCents: 40,
  source: 'eBay trading card fees',
  asOf: '2026-01-01',
};

function money(patch: Partial<DealMoney> = {}): DealMoney {
  return {
    currency: 'USD',
    priceCents: 8_000,
    priceIsFinal: true,
    shippingCents: 499,
    shippingAllowanceCents: 500,
    taxRatePpm: null,
    taxCents: null,
    deliveredCents: 8_499,
    deliveredLowCents: 8_499,
    deliveredHighCents: 8_499,
    uncertainty: ['tax_not_included'],
    exit: {
      saleCents: 12_000,
      sellingFeesCents: 1_630,
      outboundShippingCents: 500,
      proceedsCents: 9_870,
    },
    netAfterResaleCents: 1_371,
    assumptions,
    ...patch,
  };
}

const deal = (m: DealMoney | null, patch: Partial<Deal> = {}) =>
  ({
    listingType: 'bin',
    listingPrice: 80,
    shipping: 4.99,
    allInCost: 84.99,
    endDate: null,
    hoursRemaining: null,
    money: m,
    ...patch,
  }) as Deal;

describe('delivered total', () => {
  it('formats whole cents exactly', () => {
    expect(formatCents(123_456)).toBe('$1,234.56');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(-250)).toBe('-$2.50');
  });

  it('adds stated shipping and says tax is left out when no rate was given', () => {
    const v = moneyView(deal(money()));
    expect(v.label).toBe('Delivered');
    expect(v.amount).toBe('$84.99');
    expect(v.parts).toEqual(['$80.00 price', '$4.99 shipping']);
    expect(v.caveats).toContain('Sales tax is not included. Add your rate to include it.');
    expect(v.caveats).toContain('Priced in US dollars.');
  });

  it('includes tax at the rate the reader gave', () => {
    const v = moneyView(
      deal(
        money({
          taxRatePpm: 82_500,
          taxCents: 701,
          deliveredCents: 9_200,
          deliveredLowCents: 9_200,
          deliveredHighCents: 9_200,
          uncertainty: [],
        })
      )
    );
    expect(v.amount).toBe('$92.00');
    expect(v.parts[2]).toBe('$7.01 tax at 8.25%');
    expect(v.caveats).toEqual(['Priced in US dollars.']);
  });

  it('shows a range, never free shipping, when eBay did not state shipping', () => {
    const v = moneyView(
      deal(
        money({
          shippingCents: null,
          deliveredCents: null,
          deliveredLowCents: 8_000,
          deliveredHighCents: 8_500,
          uncertainty: ['shipping_unknown', 'tax_not_included'],
        })
      )
    );
    expect(v.label).toBe('Delivered, estimated');
    expect(v.amount).toBe('$80.00 to $85.00');
    expect(v.parts[1]).toBe('shipping not stated (up to $5.00 allowed for)');
    expect(v.exit?.net).toBe('$13.71 after reselling, at the higher delivered cost');
  });

  it('calls free shipping free only when eBay says so', () => {
    expect(moneyView(deal(money({ shippingCents: 0 }))).parts[1]).toBe('free shipping');
  });

  it('an auction bid is a current bid, not a delivered total, and has no resale margin', () => {
    const v = moneyView(
      deal(
        money({
          priceIsFinal: false,
          netAfterResaleCents: null,
          uncertainty: ['tax_not_included', 'auction_not_final'],
        }),
        { listingType: 'auction' }
      )
    );
    expect(v.label).toBe('Current bid');
    expect(v.amount).toBe('$80.00');
    expect(v.parts[0]).toBe('$80.00 current bid');
    expect(v.caveats[0]).toBe(
      'A current bid is not a purchase price. It will rise before the auction ends.'
    );
    expect(v.exit?.net).toBeNull();
  });

  it('states exit proceeds after selling fees and postage, with where the fee figures come from', () => {
    const v = moneyView(deal(money()));
    expect(v.exit?.proceeds).toBe('$98.70');
    expect(v.exit?.detail).toBe(
      'Sold at $120.00, less $16.30 selling fees (13.25% + $0.40) and $5.00 postage. Fee figures: eBay trading card fees, assumed, as of 2026-01-01.'
    );
    expect(v.exit?.net).toBe('$13.71 after reselling');
  });

  it('has no exit figure without a market price', () => {
    expect(moneyView(deal(money({ exit: null, netAfterResaleCents: null }))).exit).toBeNull();
  });

  it('falls back to what an older saved deal states, without inventing an exit', () => {
    const v = moneyView(deal(null, { shippingKnown: false }));
    expect(v.label).toBe('Delivered, estimated');
    expect(v.parts).toEqual(['$80.00 price', 'shipping not stated']);
    expect(v.exit).toBeNull();
  });
});

describe('auction bid ceiling (shared cost engine)', () => {
  it('leaves the margin of the after-fee proceeds once the card is delivered', () => {
    // Proceeds $98.70; keep 15% => budget $83.89 (floor); less $4.99 shipping => $78.90.
    expect(bidCeilingCents(money({ priceIsFinal: false }), 15)).toBe(7_890);
  });

  it('counts unstated shipping at its allowance, so the ceiling errs low', () => {
    expect(bidCeilingCents(money({ shippingCents: null }), 15)).toBe(7_889);
  });

  it('includes sales tax on bid and shipping when the reader gave a rate', () => {
    const cents = bidCeilingCents(money({ taxRatePpm: 82_500 }), 15) as number;
    // Delivered at the ceiling fits the budget; one cent more does not.
    const delivered = (bid: number) => bid + 499 + Math.round(((bid + 499) * 82_500) / 1_000_000);
    expect(delivered(cents)).toBeLessThanOrEqual(8_389);
    expect(delivered(cents + 1)).toBeGreaterThan(8_389);
  });

  it('is unknown, never zero, without an exit figure or with an unusable margin', () => {
    expect(bidCeilingCents(money({ exit: null }), 15)).toBeNull();
    expect(bidCeilingCents(money(), 100)).toBeNull();
    expect(bidCeilingCents(money(), Number.NaN)).toBeNull();
    expect(bidCeilingCents(null, 15)).toBeNull();
  });

  it('says no bid works when shipping alone eats the margin', () => {
    const tiny = money({
      exit: { saleCents: 600, sellingFeesCents: 120, outboundShippingCents: 0, proceedsCents: 480 },
    });
    expect(bidCeilingCents(tiny, 15)).toBeNull();
  });
});
