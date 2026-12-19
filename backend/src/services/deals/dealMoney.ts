/**
 * What a deal costs delivered, and what it would bring back.
 *
 * All arithmetic is the shared cost engine's (`cost.cashCost`, `cost.netSale`,
 * integer cents, rates in parts per million). This module only decides which
 * inputs a listing gives us and says so when one is missing: shipping eBay did
 * not state is unknown, never free; tax is left out unless the reader gave a
 * rate; an auction's current bid is not a purchase price.
 */
import { cost } from '@tcgtracker/shared';

export type MoneyUncertainty =
  /** eBay gave no shipping cost; the high end of the range adds an allowance. */
  | 'shipping_unknown'
  /** No tax rate was given, so sales tax is not in any figure. */
  | 'tax_not_included'
  /** The price is a current bid and will move before the auction ends. */
  | 'auction_not_final';

export interface DealMoneyInput {
  listingPriceUsd: number;
  currency: string;
  shippingUsd: number;
  /** False when eBay did not state a shipping cost. */
  shippingKnown: boolean;
  listingType: 'bin' | 'auction';
  graded: boolean;
  /** Market price for this exact copy: same print, same grade or condition. */
  marketValueUsd: number | null;
  /** Buyer's sales tax rate in parts per million, when they gave one. */
  taxRatePpm?: number | null;
  assumptions?: cost.CostAssumptions;
}

export interface DealMoney {
  currency: 'USD';
  priceCents: number;
  /** False for an auction: the current bid is not what the card will cost. */
  priceIsFinal: boolean;
  /** Null when eBay did not state shipping. */
  shippingCents: number | null;
  /** Added to the high end of the range when shipping is not stated. */
  shippingAllowanceCents: number;
  taxRatePpm: number | null;
  /** Null when no rate was given: tax is not included, not zero. */
  taxCents: number | null;
  /** Price, shipping and tax, when shipping is stated. Null otherwise. */
  deliveredCents: number | null;
  /** The least this can cost delivered at the listed price. */
  deliveredLowCents: number;
  /** The most, using the shipping allowance when shipping is not stated. */
  deliveredHighCents: number;
  uncertainty: MoneyUncertainty[];
  /** Selling at the market price, after selling fees and postage out. */
  exit: {
    saleCents: number;
    sellingFeesCents: number;
    outboundShippingCents: number;
    proceedsCents: number;
  } | null;
  /** Exit proceeds less the high delivered cost. Null for an auction bid. */
  netAfterResaleCents: number | null;
  /** Where the fee and postage figures come from. */
  assumptions: {
    status: cost.AssumptionStatus;
    marketplaceFeePpm: number;
    fixedFeeCents: number;
    source: string;
    asOf: string;
  };
}

/** A percentage a reader typed (8.25) as parts per million, or null when unusable. */
export function taxRatePpmFromPercent(percent: unknown): number | null {
  const value = typeof percent === 'string' && percent.trim() !== '' ? Number(percent) : percent;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 25) return null;
  return cost.rateFromPercent(value);
}

/** Shipping to assume when a listing does not state it. */
export function shippingAllowanceCents(
  graded: boolean,
  assumptions: cost.CostAssumptions = cost.DEFAULT_COST_ASSUMPTIONS
): number {
  return graded ? assumptions.slabPurchaseShippingCents : assumptions.rawPurchaseShippingCents;
}

/** Null when the listing is not priced in US dollars: nothing here converts currency. */
export function computeDealMoney(input: DealMoneyInput): DealMoney | null {
  if ((input.currency || 'USD').toUpperCase() !== 'USD') return null;
  const assumptions = input.assumptions ?? cost.DEFAULT_COST_ASSUMPTIONS;
  const priceCents = cost.toCents(input.listingPriceUsd);
  const shippingCents = input.shippingKnown ? cost.toCents(input.shippingUsd) : null;
  const allowance = shippingAllowanceCents(input.graded, assumptions);
  const taxRatePpm = input.taxRatePpm ?? null;

  const total = (shipping: number): number => {
    const result = cost.cashCost({
      paidPriceCents: priceCents,
      buyerShippingCents: shipping,
      purchaseTaxPpm: taxRatePpm,
      taxShipping: true,
    });
    return result.totalCents as number;
  };
  const taxOn = (shipping: number): number | null =>
    taxRatePpm == null
      ? null
      : cost.cashCost({
          paidPriceCents: priceCents,
          buyerShippingCents: shipping,
          purchaseTaxPpm: taxRatePpm,
          taxShipping: true,
        }).purchaseTaxCents;

  const deliveredCents = shippingCents == null ? null : total(shippingCents);
  const deliveredLowCents = total(shippingCents ?? 0);
  const deliveredHighCents = total(shippingCents ?? allowance);

  const uncertainty: MoneyUncertainty[] = [];
  if (shippingCents == null) uncertainty.push('shipping_unknown');
  if (taxRatePpm == null) uncertainty.push('tax_not_included');
  const priceIsFinal = input.listingType !== 'auction';
  if (!priceIsFinal) uncertainty.push('auction_not_final');

  const terms = input.graded ? assumptions.slabSale : assumptions.rawSale;
  let exit: DealMoney['exit'] = null;
  if (input.marketValueUsd != null && input.marketValueUsd > 0) {
    const sale = cost.netSale(cost.toCents(input.marketValueUsd), terms);
    exit = {
      saleCents: sale.saleCents,
      sellingFeesCents: sale.variableFeeCents + sale.fixedFeeCents,
      outboundShippingCents: sale.sellerShippingCents,
      proceedsCents: sale.netCents,
    };
  }

  return {
    currency: 'USD',
    priceCents,
    priceIsFinal,
    shippingCents,
    shippingAllowanceCents: allowance,
    taxRatePpm,
    taxCents: taxOn(shippingCents ?? allowance),
    deliveredCents,
    deliveredLowCents,
    deliveredHighCents,
    uncertainty,
    exit,
    netAfterResaleCents: exit && priceIsFinal ? exit.proceedsCents - deliveredHighCents : null,
    assumptions: {
      status: assumptions.provenance.status,
      marketplaceFeePpm: terms.marketplaceFeePpm + terms.paymentFeePpm,
      fixedFeeCents: terms.fixedFeeCents,
      source: assumptions.provenance.source,
      asOf: assumptions.provenance.asOf,
    },
  };
}
