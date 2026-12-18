/**
 * Money math for a replayed call: what buying at one price and selling at
 * another leaves after costs, the highest entry a given exit supports, and
 * which assumption accounts for the gap between what was expected and what
 * happened. Every figure goes through the shared cost engine. Pure.
 */

import { DEFAULT_COST_ASSUMPTIONS, PPM, cashCost, divRound, netSale } from '../cost';
import type { CostAssumptions } from '../cost';
import type {
  BrokenAssumptionCode,
  CostedResult,
  GapContribution,
  GapExplanation,
  ReplayCostTerms,
} from './types';

/** Costs of buying a raw copy and selling it again, from the shared assumptions. */
export function replayCostTerms(
  assumptions: CostAssumptions = DEFAULT_COST_ASSUMPTIONS
): ReplayCostTerms {
  return {
    buyerShippingCents: assumptions.rawPurchaseShippingCents,
    marketplaceFeePpm: assumptions.rawSale.marketplaceFeePpm,
    paymentFeePpm: assumptions.rawSale.paymentFeePpm,
    fixedFeeCents: assumptions.rawSale.fixedFeeCents,
    sellerShippingCents: assumptions.rawSale.sellerShippingCents,
  };
}

/** Buy at `entryCents`, sell at `exitCents`, after shipping and selling fees. */
export function resultAfterCosts(
  entryCents: number,
  exitCents: number,
  costs: ReplayCostTerms
): CostedResult {
  const cash = cashCost({
    paidPriceCents: entryCents,
    buyerShippingCents: costs.buyerShippingCents,
  });
  const sale = netSale(exitCents, {
    marketplaceFeePpm: costs.marketplaceFeePpm,
    paymentFeePpm: costs.paymentFeePpm,
    fixedFeeCents: costs.fixedFeeCents,
    sellerShippingCents: costs.sellerShippingCents,
  });
  const cashCostCents = cash.totalCents as number;
  const netResultCents = sale.netCents - cashCostCents;
  return {
    entryCents,
    exitCents,
    cashCostCents,
    netProceedsCents: sale.netCents,
    feesCents: sale.variableFeeCents + sale.fixedFeeCents + sale.sellerShippingCents,
    grossResultCents: exitCents - entryCents,
    netResultCents,
    netReturnPpm: cashCostCents > 0 ? divRound(netResultCents * PPM, cashCostCents, 'half-up') : 0,
  };
}

/** Highest entry price at which selling at `exitCents` does not lose money. Never below 0. */
export function maxEntryForExit(exitCents: number, costs: ReplayCostTerms): number {
  const atZero = resultAfterCosts(0, exitCents, costs);
  return Math.max(0, atZero.netResultCents);
}

export interface GapInput {
  /** What the call assumed. `null`: no range was stated. */
  expected: {
    entryCents: number;
    exitLowCents: number;
    exitMidCents: number;
    exitHighCents: number;
  } | null;
  actual: { entryCents: number; exitCents: number };
  costs: ReplayCostTerms;
}

const LABELS: Record<BrokenAssumptionCode, string> = {
  price_direction: 'The price moved the other way from the midpoint of the range.',
  price_beyond_range: 'The price moved the expected way but ended outside the stated range.',
  entry_price: 'The price paid differed from the quote the call assumed.',
  range_held: 'The outcome landed inside the stated range. No assumption broke.',
  no_expectation: 'No range was stated on that date, so there was no assumption to break.',
};

/**
 * Splits `realized - expected` into the part caused by the exit price (entry
 * held at the assumed quote) and the part caused by the entry price (exit held
 * at what happened). The two parts sum exactly to the gap. The larger one in
 * absolute cents names the assumption; a tie goes to the price path.
 */
export function explainGap(input: GapInput): GapExplanation {
  const realized = resultAfterCosts(input.actual.entryCents, input.actual.exitCents, input.costs);
  if (!input.expected) {
    return {
      expectedNetCents: null,
      realizedNetCents: realized.netResultCents,
      gapCents: null,
      contributions: [],
      broken: { code: 'no_expectation', label: LABELS.no_expectation, contributionCents: 0 },
    };
  }
  const { entryCents, exitLowCents, exitMidCents, exitHighCents } = input.expected;
  const expected = resultAfterCosts(entryCents, exitMidCents, input.costs);
  const assumedEntryActualExit = resultAfterCosts(entryCents, input.actual.exitCents, input.costs);
  const pricePath = assumedEntryActualExit.netResultCents - expected.netResultCents;
  const entryPrice = realized.netResultCents - assumedEntryActualExit.netResultCents;
  const contributions: GapContribution[] = [
    { code: 'price_path', cents: pricePath },
    { code: 'entry_price', cents: entryPrice },
  ];

  let code: BrokenAssumptionCode;
  let contributionCents = pricePath;
  const exit = input.actual.exitCents;
  const inRange = exit >= exitLowCents && exit <= exitHighCents;
  if (Math.abs(entryPrice) > Math.abs(pricePath)) {
    code = 'entry_price';
    contributionCents = entryPrice;
  } else if (inRange) {
    code = 'range_held';
  } else {
    const expectedMove = Math.sign(exitMidCents - entryCents);
    const actualMove = Math.sign(exit - entryCents);
    code =
      expectedMove !== 0 && actualMove !== 0 && expectedMove !== actualMove
        ? 'price_direction'
        : 'price_beyond_range';
  }
  return {
    expectedNetCents: expected.netResultCents,
    realizedNetCents: realized.netResultCents,
    gapCents: realized.netResultCents - expected.netResultCents,
    contributions,
    broken: { code, label: LABELS[code], contributionCents },
  };
}

export interface AlternativeCandidate {
  seriesId: string;
  priceCents: number;
}

/**
 * The matched alternative for a print priced at `featuredCents`: among other
 * prints of the same set priced on the same day window, keep those between
 * half and double the featured price, order them by distance in cents and then
 * by series id, and take the first. Returns the whole ordered band.
 */
export function matchAlternatives<T extends AlternativeCandidate>(
  featuredCents: number,
  candidates: readonly T[]
): T[] {
  return candidates
    .filter((c) => c.priceCents > 0 && c.priceCents * 2 >= featuredCents)
    .filter((c) => c.priceCents <= featuredCents * 2)
    .slice()
    .sort(
      (a, b) =>
        Math.abs(a.priceCents - featuredCents) - Math.abs(b.priceCents - featuredCents) ||
        (a.seriesId < b.seriesId ? -1 : a.seriesId > b.seriesId ? 1 : 0)
    );
}

export const MATCH_RULE =
  'Same set, priced on the same days, between half and double this print on the date; the closest price wins and ties go to the lower series id.';

/** Integer quantile of ascending values by the nearest-rank rule. */
export function quantile(sortedAscending: readonly number[], shareHundredths: number): number {
  if (sortedAscending.length === 0) throw new RangeError('quantile of an empty list');
  const rank = Math.ceil((shareHundredths * sortedAscending.length) / 100);
  const index = Math.min(sortedAscending.length - 1, Math.max(0, rank - 1));
  return sortedAscending[index];
}
