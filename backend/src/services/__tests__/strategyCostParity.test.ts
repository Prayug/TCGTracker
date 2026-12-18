/**
 * The strategy backtest's round-trip costs are the shared cost engine's: the
 * same default terms and the same `cost.netSale` arithmetic in integer cents,
 * so a strategy's after-fee return agrees with the grading and deal screens.
 */
import { cost } from '@tcgtracker/shared';
import {
  COST_MODELS,
  CostModel,
  breakEvenPrice,
  buyCost,
  netReturn,
  saleProceeds,
  saleTermsFor,
} from '../strategyBacktest/engine';

const { DEFAULT_COST_ASSUMPTIONS: DEFAULTS } = cost;

/** Every whole-cent price from 1 cent to $5,000 at uneven steps, plus a few large ones. */
const prices: number[] = [];
for (let cents = 1; cents <= 500_000; cents += cents < 2_000 ? 7 : cents < 50_000 ? 131 : 2_917) {
  prices.push(cents / 100);
}
prices.push(9_999.99, 25_000, 123_456.78);

/** The dollar formula the strategy engine used before it moved onto the shared engine. */
const legacyProceeds = (price: number, c: CostModel) =>
  price * (1 - c.sellFeePct) - c.sellFixedFee - c.sellShipping;

describe('strategy costs come from the shared cost engine', () => {
  it('publishes the same terms as before, now read from the engine defaults', () => {
    expect(COST_MODELS.raw).toEqual({
      sellFeePct: 0.1325,
      sellFixedFee: 0.3,
      sellShipping: 1,
      buyShipping: 1,
    });
    expect(COST_MODELS.psa10).toEqual({
      sellFeePct: 0.1325,
      sellFixedFee: 0.3,
      sellShipping: 5,
      buyShipping: 5,
    });
    expect(saleTermsFor(COST_MODELS.raw)).toEqual(DEFAULTS.rawSale);
    expect(saleTermsFor(COST_MODELS.psa10)).toEqual(DEFAULTS.slabSale);
  });

  it.each([
    ['raw', COST_MODELS.raw, DEFAULTS.rawSale, DEFAULTS.rawPurchaseShippingCents],
    ['psa10', COST_MODELS.psa10, DEFAULTS.slabSale, DEFAULTS.slabPurchaseShippingCents],
  ] as const)(
    '%s: proceeds and returns are cost.netSale over cost.cashCost',
    (_m, c, sale, ship) => {
      for (const price of prices) {
        const cents = cost.toCents(price);
        const net = cost.netSale(cents, sale).netCents;
        expect(saleProceeds(price, c)).toBe(net / 100);
        // The fee is billed to the cent; the old dollar formula is never more than half a cent off.
        expect(Math.abs(saleProceeds(price, c) - legacyProceeds(price, c))).toBeLessThanOrEqual(
          0.005 + 1e-9
        );
        const paid = cost.cashCost({ paidPriceCents: cents, buyerShippingCents: ship }).totalCents;
        expect(buyCost(price, c)).toBe((paid as number) / 100);
        expect(netReturn(price, price, c)).toBe(net / (paid as number) - 1);
      }
    }
  );

  it('break-even is the lowest whole-cent price whose proceeds cover the cost', () => {
    for (const c of [COST_MODELS.raw, COST_MODELS.psa10]) {
      for (const buy of prices.filter((_, i) => i % 9 === 0)) {
        const be = breakEvenPrice(buy, c);
        expect(cost.fromCents(cost.toCents(be))).toBe(be);
        expect(netReturn(buy, be, c)).toBeGreaterThanOrEqual(0);
        expect(netReturn(buy, Math.round(be * 100 - 1) / 100, c)).toBeLessThan(0);
        const closedForm =
          (buy + c.buyShipping + c.sellFixedFee + c.sellShipping) / (1 - c.sellFeePct);
        expect(Math.abs(be - closedForm)).toBeLessThanOrEqual(0.01 + 1e-9);
      }
    }
  });

  it("reproduces the brief's golden raw case", () => {
    // 10% fee, $2 fixed, $3 seller shipping, $100 paid plus $5 shipping, sold raw at $130.
    const golden: CostModel = { sellFeePct: 0.1, sellFixedFee: 2, sellShipping: 3, buyShipping: 5 };
    expect(saleProceeds(130, golden)).toBe(112);
    expect(buyCost(100, golden)).toBe(105);
    // Raw profit $7 on $105 of cash cost.
    expect(saleProceeds(130, golden) - buyCost(100, golden)).toBe(7);
    expect(netReturn(100, 130, golden)).toBeCloseTo(7 / 105, 12);
    // $122.22 less a $12.22 fee and $5 nets exactly the $105 it cost.
    expect(breakEvenPrice(100, golden)).toBe(122.22);
  });
});
