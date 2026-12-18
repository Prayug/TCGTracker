/**
 * Paying cash for a bundle versus paying part of it with cards from the trade
 * pile, at the percentage of value the seller credits.
 */

import { divRound, netSale, PPM, type Cents, type RatePpm, type SaleTerms } from '../cost';
import { assertQuantity, assertShowCents } from './types';

export interface TradePileItem {
  itemId: string;
  cardName: string;
  quantity: number;
  /** Reference value of one copy. `null`: unknown, so the seller cannot be asked to credit it. */
  referenceUnitCents: Cents | null;
}

export interface TradeScenario {
  /** Share of the trade cards' value the seller credits. 700_000 is 70%. */
  percentPpm: RatePpm;
  creditCents: Cents;
  /** Cash still owed after the credit. */
  cashCents: Cents;
  /** Credit beyond the bundle price. It buys nothing. */
  unusedCreditCents: Cents;
  /**
   * Cash plus what the trade cards would have left if sold instead: the real
   * cost of this route. `null` when a trade card has no value.
   */
  effectiveCostCents: Cents | null;
  /** Cash-only price minus `effectiveCostCents`. Positive: trading costs less. */
  savingVersusCashCents: Cents | null;
  better: 'cash' | 'trade' | 'even' | 'unknown';
}

export interface TradeComparison {
  bundlePriceCents: Cents;
  /** Value of the trade cards that have one. */
  tradeValueCents: Cents;
  /** What selling those cards instead would leave after selling costs. */
  tradeNetIfSoldCents: Cents;
  /** Trade cards with no reference value. They earn no credit in these scenarios. */
  unpricedItemIds: string[];
  scenarios: TradeScenario[];
  /**
   * The lowest seller percentage at which trading costs no more than cash.
   * `null` when there is nothing to trade or no percentage under 100% gets there.
   */
  breakEvenPercentPpm: RatePpm | null;
}

/**
 * Compare a cash bundle with cash plus trade credit at each seller percentage.
 * Credit is rounded down to a cent, the way a seller would round it.
 */
export function compareCashAndTrade(input: {
  bundlePriceCents: Cents;
  tradeItems: readonly TradePileItem[];
  sellerPercentsPpm: readonly RatePpm[];
  /** Selling costs for the alternative of selling the trade cards. */
  saleTerms: SaleTerms;
}): TradeComparison {
  const { bundlePriceCents, tradeItems, sellerPercentsPpm, saleTerms } = input;
  assertShowCents(bundlePriceCents, 'bundle price');
  let tradeValueCents = 0;
  let tradeNetIfSoldCents = 0;
  const unpricedItemIds: string[] = [];
  for (const item of tradeItems) {
    assertQuantity(item.quantity, `quantity of ${item.itemId}`);
    if (item.referenceUnitCents == null) {
      unpricedItemIds.push(item.itemId);
      continue;
    }
    assertShowCents(item.referenceUnitCents, 'trade value');
    tradeValueCents += item.referenceUnitCents * item.quantity;
    // A sale that would cost more than it brings in is simply not made.
    tradeNetIfSoldCents +=
      Math.max(0, netSale(item.referenceUnitCents, saleTerms).netCents) * item.quantity;
  }

  const scenarios = sellerPercentsPpm.map((percentPpm): TradeScenario => {
    if (!Number.isSafeInteger(percentPpm) || percentPpm < 0 || percentPpm > PPM) {
      throw new RangeError('seller percentage must be from 0% to 100%');
    }
    const creditCents = divRound(tradeValueCents * percentPpm, PPM, 'floor');
    const cashCents = Math.max(0, bundlePriceCents - creditCents);
    const effectiveCostCents = cashCents + tradeNetIfSoldCents;
    const saving = bundlePriceCents - effectiveCostCents;
    return {
      percentPpm,
      creditCents,
      cashCents,
      unusedCreditCents: Math.max(0, creditCents - bundlePriceCents),
      effectiveCostCents,
      savingVersusCashCents: saving,
      better: saving > 0 ? 'trade' : saving < 0 ? 'cash' : 'even',
    };
  });

  // Trading matches cash once the credit used covers what the cards would have sold for.
  let breakEvenPercentPpm: RatePpm | null = null;
  if (tradeValueCents > 0 && tradeNetIfSoldCents <= bundlePriceCents) {
    const needed = divRound(tradeNetIfSoldCents * PPM, tradeValueCents, 'ceil');
    if (needed <= PPM) breakEvenPercentPpm = needed;
  }
  return {
    bundlePriceCents,
    tradeValueCents,
    tradeNetIfSoldCents,
    unpricedItemIds,
    scenarios,
    breakEvenPercentPpm,
  };
}
