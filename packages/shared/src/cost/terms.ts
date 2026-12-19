/**
 * The named terms every decision is built from.
 *
 *   netSale(s)          = s - variableFee(s) - fixedFee - sellerShipping
 *   cashCost            = paidPrice + buyerShipping + purchaseTax
 *   gradingCosts[g]     = serviceFee + upcharge[g] + freight + insurance + other
 *   sellRawProfit       = netSale(rawExit) - cashCost
 *   gradeProfit(g)      = netSale(slabExit[g]) - cashCost - gradingCosts[g]
 *   gradingAdvantage(g) = gradeProfit(g) - sellRawProfit
 *
 * All amounts are integer cents. An unknown input is null and stays null in
 * everything that depends on it; it is never read as zero.
 */

import {
  PPM,
  allocate,
  applyRate,
  assertFeeRate,
  assertNonNegativeCents,
  divRound,
  type Cents,
  type RatePpm,
} from './money';
import type { GraderFeeSchedule, GradingFeeTier, InsuranceEstimate, SaleTerms } from './schedules';

export type MissingCostCode =
  | 'paid-price'
  | 'buyer-shipping'
  | 'raw-price'
  | 'slab-price'
  | 'grading-fee'
  | 'declared-value'
  | 'ship-to-grader'
  | 'return-shipping'
  | 'insurance'
  | 'slab-purchase-price'
  | 'turnaround';

export interface MissingCost {
  code: MissingCostCode;
  /** Plain-language name a screen can show as "enter X". */
  label: string;
  /** Outcome key this applies to, when it is specific to one outcome. */
  outcomeKey?: string;
}

const MISSING_LABEL: Record<MissingCostCode, string> = {
  'paid-price': 'what you paid',
  'buyer-shipping': 'shipping you paid on the purchase',
  'raw-price': 'a raw sale price',
  'slab-price': 'a sale price for this grade',
  'grading-fee': 'the grading fee',
  'declared-value': 'a declared value',
  'ship-to-grader': 'shipping to the grader',
  'return-shipping': 'return shipping',
  insurance: 'insurance',
  'slab-purchase-price': 'the price of the slab you could buy',
  turnaround: 'the turnaround time',
};

export function missingCost(code: MissingCostCode, outcomeKey?: string): MissingCost {
  return outcomeKey == null
    ? { code, label: MISSING_LABEL[code] }
    : { code, label: MISSING_LABEL[code], outcomeKey };
}

export function dedupeMissing(items: MissingCost[]): MissingCost[] {
  const seen = new Set<string>();
  return items.filter((m) => {
    const key = `${m.code}|${m.outcomeKey ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Selling
// ---------------------------------------------------------------------------

export interface NetSale {
  saleCents: Cents;
  marketplaceFeeCents: Cents;
  paymentFeeCents: Cents;
  /** marketplace + payment fee */
  variableFeeCents: Cents;
  fixedFeeCents: Cents;
  sellerShippingCents: Cents;
  /** What reaches the seller. Can be negative on a very small sale. */
  netCents: Cents;
}

export function assertSaleTerms(terms: SaleTerms): void {
  assertFeeRate(terms.marketplaceFeePpm, 'marketplace fee');
  assertFeeRate(terms.paymentFeePpm, 'payment fee');
  if (terms.marketplaceFeePpm + terms.paymentFeePpm >= PPM) {
    throw new RangeError('selling fees must total under 100%');
  }
  assertNonNegativeCents(terms.fixedFeeCents, 'fixed fee');
  assertNonNegativeCents(terms.sellerShippingCents, 'seller shipping');
}

/**
 * `netSale(s) = s - variableFee - fixedFee - sellerShipping`. Each percentage
 * fee is rounded half-up to a cent on its own, the way it would be billed.
 */
export function netSale(saleCents: Cents, terms: SaleTerms): NetSale {
  assertNonNegativeCents(saleCents, 'sale price');
  assertSaleTerms(terms);
  const marketplaceFeeCents = applyRate(saleCents, terms.marketplaceFeePpm, 'half-up');
  const paymentFeeCents = applyRate(saleCents, terms.paymentFeePpm, 'half-up');
  const variableFeeCents = marketplaceFeeCents + paymentFeeCents;
  return {
    saleCents,
    marketplaceFeeCents,
    paymentFeeCents,
    variableFeeCents,
    fixedFeeCents: terms.fixedFeeCents,
    sellerShippingCents: terms.sellerShippingCents,
    netCents: saleCents - variableFeeCents - terms.fixedFeeCents - terms.sellerShippingCents,
  };
}

// ---------------------------------------------------------------------------
// Buying
// ---------------------------------------------------------------------------

export interface AcquisitionTerms {
  /** What was (or would be) paid for the card. null: not known. */
  paidPriceCents: Cents | null;
  /** Shipping paid on the way in. null: not known. */
  buyerShippingCents: Cents | null;
  /** Purchase tax as an amount. Wins over `purchaseTaxPpm`. */
  purchaseTaxCents?: Cents | null;
  /** Purchase tax as a rate on the price (and on shipping when `taxShipping`). */
  purchaseTaxPpm?: RatePpm | null;
  taxShipping?: boolean;
}

export interface CashCost {
  paidPriceCents: Cents | null;
  buyerShippingCents: Cents | null;
  purchaseTaxCents: Cents | null;
  /** paidPrice + buyerShipping + purchaseTax, or null while any part is unknown. */
  totalCents: Cents | null;
  missing: MissingCost[];
}

/** `cashCost = paidPrice + buyerShipping + purchaseTax`. */
export function cashCost(acquisition: AcquisitionTerms): CashCost {
  const { paidPriceCents, buyerShippingCents } = acquisition;
  const missing: MissingCost[] = [];
  if (paidPriceCents == null) missing.push(missingCost('paid-price'));
  else assertNonNegativeCents(paidPriceCents, 'paid price');
  if (buyerShippingCents == null) missing.push(missingCost('buyer-shipping'));
  else assertNonNegativeCents(buyerShippingCents, 'buyer shipping');

  let purchaseTaxCents: Cents | null = 0;
  if (acquisition.purchaseTaxCents != null) {
    assertNonNegativeCents(acquisition.purchaseTaxCents, 'purchase tax');
    purchaseTaxCents = acquisition.purchaseTaxCents;
  } else if (acquisition.purchaseTaxPpm != null && acquisition.purchaseTaxPpm !== 0) {
    assertFeeRate(acquisition.purchaseTaxPpm, 'purchase tax rate');
    if (paidPriceCents == null || (acquisition.taxShipping && buyerShippingCents == null)) {
      purchaseTaxCents = null;
    } else {
      const base = paidPriceCents + (acquisition.taxShipping ? (buyerShippingCents as Cents) : 0);
      purchaseTaxCents = applyRate(base, acquisition.purchaseTaxPpm, 'half-up');
    }
  }

  const totalCents =
    paidPriceCents == null || buyerShippingCents == null || purchaseTaxCents == null
      ? null
      : paidPriceCents + buyerShippingCents + purchaseTaxCents;
  return { paidPriceCents, buyerShippingCents, purchaseTaxCents, totalCents, missing };
}

// ---------------------------------------------------------------------------
// Grading
// ---------------------------------------------------------------------------

export interface TierMatch {
  tier: GradingFeeTier;
  index: number;
}

/**
 * The lowest tier whose ceiling covers `valueCents` (ceilings are inclusive),
 * or null when the value is above every listed ceiling.
 */
export function selectTier(schedule: GraderFeeSchedule, valueCents: Cents): TierMatch | null {
  assertNonNegativeCents(valueCents, 'declared value');
  for (let index = 0; index < schedule.tiers.length; index += 1) {
    const tier = schedule.tiers[index];
    if (tier.maxDeclaredValueCents == null || valueCents <= tier.maxDeclaredValueCents) {
      return { tier, index };
    }
  }
  return null;
}

/** Value-based insurance: `rate` on the declared value above the threshold. */
export function insuranceEstimate(
  estimate: InsuranceEstimate | null,
  declaredValueCents: Cents | null
): Cents | null {
  if (estimate == null) return 0;
  if (declaredValueCents == null) return null;
  assertNonNegativeCents(declaredValueCents, 'declared value');
  if (declaredValueCents <= estimate.aboveCents) return 0;
  return applyRate(declaredValueCents - estimate.aboveCents, estimate.ratePpm, 'half-up');
}

export interface GradingCostInput {
  /** Grader the card is going to. Free text; the schedule decides the prices. */
  grader: string;
  /**
   * Schedule to price the service fee from, or null when there is none for
   * this grader. With no schedule and no override the fee is missing.
   */
  schedule: GraderFeeSchedule | null;
  /** Value written on the submission form. null: not known. */
  declaredValueCents: Cents | null;
  /** A fee the user typed in. Wins over the schedule and switches upcharges off. */
  serviceFeeOverrideCents?: Cents | null;
  /** This card's share of freight to the grader. null: not known. */
  shipToGraderCents: Cents | null;
  /** This card's share of return freight. null: not known. */
  returnShippingCents: Cents | null;
  /** This card's insurance for the round trip. Counted here and nowhere else. */
  insuranceCents: Cents | null;
  /** Anything else per card: supplies, membership share. */
  otherCents?: Cents;
}

export interface GradingCostBreakdown {
  grader: string;
  scheduleId: string | null;
  tierId: string | null;
  tierName: string | null;
  declaredValueCents: Cents | null;
  /** Service fee before any upcharge. null: unknown. */
  serviceFeeCents: Cents | null;
  /** Extra billed because the graded card is worth more than the tier ceiling. */
  upchargeCents: Cents;
  upchargedToTierName: string | null;
  shipToGraderCents: Cents | null;
  returnShippingCents: Cents | null;
  insuranceCents: Cents | null;
  otherCents: Cents;
  /** Fee refunded on a no-grade outcome. */
  refundCents: Cents;
  /** Everything above, or null while any part is unknown. */
  totalCents: Cents | null;
  turnaroundBusinessDays: number | null;
  missing: MissingCost[];
}

/**
 * Grading cost for one card and one outcome. `gradedValueCents` is what the
 * card is worth at that outcome: when it is above the ceiling of the tier the
 * card was submitted under, a schedule with `to-matching-tier` bills the
 * difference, which is what makes the fee step up at tier boundaries.
 */
export function gradingCostFor(
  input: GradingCostInput,
  gradedValueCents: Cents | null = null,
  refundCents: Cents = 0
): GradingCostBreakdown {
  const missing: MissingCost[] = [];
  const otherCents = input.otherCents ?? 0;
  assertNonNegativeCents(otherCents, 'other grading cost');
  assertNonNegativeCents(refundCents, 'fee refund');

  let serviceFeeCents: Cents | null = null;
  let upchargeCents = 0;
  let upchargedToTierName: string | null = null;
  let tier: GradingFeeTier | null = null;

  if (input.serviceFeeOverrideCents != null) {
    assertNonNegativeCents(input.serviceFeeOverrideCents, 'grading fee');
    serviceFeeCents = input.serviceFeeOverrideCents;
  } else if (input.schedule == null) {
    missing.push(missingCost('grading-fee'));
  } else if (input.declaredValueCents == null) {
    missing.push(missingCost('declared-value'));
  } else {
    const match = selectTier(input.schedule, input.declaredValueCents);
    if (match == null) {
      // Above the top listed ceiling: the grader quotes these individually.
      missing.push(missingCost('grading-fee'));
    } else {
      tier = match.tier;
      serviceFeeCents = match.tier.feeCents;
      if (
        input.schedule.upcharge === 'to-matching-tier' &&
        gradedValueCents != null &&
        gradedValueCents > input.declaredValueCents
      ) {
        const fits = selectTier(input.schedule, gradedValueCents);
        if (fits == null) {
          serviceFeeCents = null;
          missing.push(missingCost('grading-fee'));
        } else if (fits.index > match.index && fits.tier.feeCents > match.tier.feeCents) {
          upchargeCents = fits.tier.feeCents - match.tier.feeCents;
          upchargedToTierName = fits.tier.name;
        }
      }
    }
  }

  if (input.shipToGraderCents == null) missing.push(missingCost('ship-to-grader'));
  else assertNonNegativeCents(input.shipToGraderCents, 'shipping to the grader');
  if (input.returnShippingCents == null) missing.push(missingCost('return-shipping'));
  else assertNonNegativeCents(input.returnShippingCents, 'return shipping');
  if (input.insuranceCents == null) missing.push(missingCost('insurance'));
  else assertNonNegativeCents(input.insuranceCents, 'insurance');

  const refund = serviceFeeCents == null ? 0 : Math.min(refundCents, serviceFeeCents);
  const totalCents =
    serviceFeeCents == null ||
    input.shipToGraderCents == null ||
    input.returnShippingCents == null ||
    input.insuranceCents == null
      ? null
      : serviceFeeCents +
        upchargeCents +
        input.shipToGraderCents +
        input.returnShippingCents +
        input.insuranceCents +
        otherCents -
        refund;

  return {
    grader: input.grader,
    scheduleId: input.schedule?.id ?? null,
    tierId: tier?.id ?? null,
    tierName: tier?.name ?? null,
    declaredValueCents: input.declaredValueCents,
    serviceFeeCents,
    upchargeCents,
    upchargedToTierName,
    shipToGraderCents: input.shipToGraderCents,
    returnShippingCents: input.returnShippingCents,
    insuranceCents: input.insuranceCents,
    otherCents,
    refundCents: refund,
    totalCents,
    turnaroundBusinessDays: tier?.turnaroundBusinessDays ?? null,
    missing,
  };
}

// ---------------------------------------------------------------------------
// Batches: shared freight is paid once, then split
// ---------------------------------------------------------------------------

export interface BatchCard {
  id: string;
  /** Used to split insurance. null: not known, so insurance splits equally. */
  declaredValueCents: Cents | null;
}

export interface BatchSharedCosts {
  shipToGraderCents: Cents;
  returnShippingCents: Cents;
  insuranceCents: Cents;
  otherCents?: Cents;
}

export interface BatchAllocation {
  id: string;
  shipToGraderCents: Cents;
  returnShippingCents: Cents;
  insuranceCents: Cents;
  otherCents: Cents;
}

/**
 * Split one submission's shared costs across its cards. Freight and other
 * shared costs split equally; insurance splits by declared value when every
 * card has one. Each line sums back to the shared amount exactly: leftover
 * cents go to the largest remainders, earliest card first on ties.
 */
export function allocateBatchCosts(
  shared: BatchSharedCosts,
  cards: readonly BatchCard[]
): BatchAllocation[] {
  if (cards.length === 0) throw new RangeError('a batch needs at least one card');
  const equal = cards.map(() => 1);
  const allDeclared = cards.every((c) => c.declaredValueCents != null);
  const byValue = allDeclared ? cards.map((c) => c.declaredValueCents as Cents) : equal;

  const toGrader = allocate(shared.shipToGraderCents, equal);
  const back = allocate(shared.returnShippingCents, equal);
  const insurance = allocate(shared.insuranceCents, byValue);
  const other = allocate(shared.otherCents ?? 0, equal);
  return cards.map((card, i) => ({
    id: card.id,
    shipToGraderCents: toGrader[i],
    returnShippingCents: back[i],
    insuranceCents: insurance[i],
    otherCents: other[i],
  }));
}

/**
 * One card's share of a submission's freight when all that is known is how
 * many cards travel together. The first card carries any leftover cent, so
 * `cardIndex` 0 is the conservative share.
 */
export function perCardShare(sharedCents: Cents, batchSize: number, cardIndex = 0): Cents {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError('batch size must be a whole number of at least 1');
  }
  if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= batchSize) {
    throw new RangeError('card index is outside the batch');
  }
  assertNonNegativeCents(sharedCents, 'shared cost');
  // Closed form of an equal `allocate`: no array the size of the batch.
  const leftover = sharedCents % batchSize;
  return (sharedCents - leftover) / batchSize + (cardIndex < leftover ? 1 : 0);
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

export interface TurnaroundAssumption {
  /** Calendar days between sending the card and selling the slab. null: not known. */
  days: number | null;
  /**
   * Signed change in slab prices over that time: -100_000 is a 10% drop.
   * Applied to graded sale prices only; selling raw happens today.
   */
  priceChangePpm?: number;
  /** Optional yearly cost of having money tied up, as a rate. */
  timeCostAnnualPpm?: RatePpm;
}

/**
 * Cost of having `capitalCents` tied up for `days` at a yearly rate. The
 * period rate is rounded half-up to a millionth, then the cost to a cent.
 */
export function timeCost(capitalCents: Cents, annualPpm: RatePpm, days: number): Cents {
  assertNonNegativeCents(capitalCents, 'capital');
  assertNonNegativeCents(annualPpm, 'time cost rate');
  if (!Number.isInteger(days) || days < 0) throw new RangeError('days must be a whole number');
  const periodPpm = divRound(annualPpm * days, 365, 'half-up');
  return applyRate(capitalCents, periodPpm, 'half-up');
}

/** A sale price after a signed percentage move, rounded half-up, never below zero. */
export function priceAfterChange(priceCents: Cents, changePpm: number): Cents {
  assertNonNegativeCents(priceCents, 'price');
  if (!Number.isSafeInteger(changePpm) || changePpm < -PPM) {
    throw new RangeError('price change must be a whole ppm value of -100% or more');
  }
  return Math.max(0, priceCents + applyRate(priceCents, changePpm, 'half-up'));
}
