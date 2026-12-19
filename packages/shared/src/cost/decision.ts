/**
 * Grade-or-not decisions on top of the named terms.
 *
 * Two kinds of output live here and must not be mixed up:
 *  - scenario P/L: "if it comes back a 10, you net this". No probabilities.
 *  - expected value: a probability-weighted figure. Only from odds the caller
 *    supplies, and refused when too much of that probability has no price.
 */

import { PPM, assertNonNegativeCents, divRound, type Cents } from './money';
import type { SaleTerms } from './schedules';
import {
  cashCost,
  dedupeMissing,
  gradingCostFor,
  missingCost,
  netSale,
  priceAfterChange,
  timeCost,
  type AcquisitionTerms,
  type CashCost,
  type GradingCostBreakdown,
  type GradingCostInput,
  type MissingCost,
  type NetSale,
  type TurnaroundAssumption,
} from './terms';

/**
 * - `owned`: the card is already in hand. The question is grade it or sell it
 *   raw now; what was paid is sunk and cancels out of that comparison.
 * - `prospective`: nothing is bought yet. The question is buy raw and submit,
 *   buy the slab, or pass.
 */
export type Position = 'owned' | 'prospective';

export interface GradeOutcomeInput {
  /** Stable key: '10', '9', 'no-grade'. */
  key: string;
  label: string;
  /** Sale price for this outcome today. null: no price on file. */
  salePriceCents: Cents | null;
  /**
   * `no-grade`: the grader returns the card without a grade and it sells raw
   * at `salePriceCents` under the raw sale terms.
   */
  kind?: 'graded' | 'no-grade';
  /** Part of the service fee refunded on a no-grade outcome. */
  feeRefundCents?: Cents;
  /** A chance the user assigned. The engine never fills this in. */
  probabilityPpm?: number | null;
}

export interface SlabPurchaseInput {
  /** Which outcome this slab matches. */
  outcomeKey: string;
  /** Asking price. null: not known. */
  priceCents: Cents | null;
  buyerShippingCents: Cents;
  purchaseTaxCents?: Cents;
}

export interface GradeDecisionInput {
  position: Position;
  acquisition: AcquisitionTerms;
  /** What the raw copy sells for today. null: not known. */
  rawExitCents: Cents | null;
  rawSale: SaleTerms;
  slabSale: SaleTerms;
  grading: GradingCostInput;
  outcomes: GradeOutcomeInput[];
  turnaround?: TurnaroundAssumption | null;
  /** Prospective purchases: the slab that could be bought instead. */
  slabPurchase?: SlabPurchaseInput | null;
}

export type ReturnDenominator = 'cash-outlay' | 'grading-outlay';

export interface ReturnRatio {
  numeratorCents: Cents;
  denominatorCents: Cents;
  denominator: ReturnDenominator;
  /** What the denominator is, in words, so no screen shows a bare percentage. */
  denominatorLabel: string;
  /** numerator / denominator in ppm (250_000 = 25%). null when the denominator is zero. */
  ratioPpm: number | null;
}

export interface OutcomeResult {
  key: string;
  label: string;
  kind: 'graded' | 'no-grade';
  probabilityPpm: number | null;
  /** Price on file today. */
  listedPriceCents: Cents | null;
  /** Price at the sale, after any assumed move during the turnaround. */
  salePriceCents: Cents | null;
  sale: NetSale | null;
  grading: GradingCostBreakdown;
  timeCostCents: Cents | null;
  /** Sale price minus the raw price, before any cost. */
  grossSpreadCents: Cents | null;
  /** netSale - gradingCosts - timeCost: cash from here on, ignoring what was paid. */
  netFromHereCents: Cents | null;
  /** netFromHere - cashCost. null while the purchase cost is unknown. */
  gradeProfitCents: Cents | null;
  /**
   * gradeProfit - sellRawProfit. The purchase cost cancels, so this exists
   * for an owned card with no purchase price on record.
   */
  gradingAdvantageCents: Cents | null;
  /** gradeProfit over the cash paid for the card and the grading. */
  returnOnCash: ReturnRatio | null;
  /** gradingAdvantage over the extra cash the grading costs. */
  returnOnGrading: ReturnRatio | null;
  missing: MissingCost[];
}

export interface SellRawResult {
  salePriceCents: Cents;
  sale: NetSale;
  /** netSale(rawExit) - cashCost. null while the purchase cost is unknown. */
  profitCents: Cents | null;
}

export interface SlabPurchaseResult {
  outcomeKey: string;
  priceCents: Cents | null;
  /** price + shipping + tax */
  costCents: Cents | null;
  /** Selling that slab today at the price on file, minus what it cost. */
  resaleProfitCents: Cents | null;
  /** Cash to hold that grade by buying raw and submitting, if it lands. */
  submitCostIfItLandsCents: Cents | null;
  /** costCents - submitCostIfItLands. Positive: submitting is cheaper when it lands. */
  savingIfItLandsCents: Cents | null;
  missing: MissingCost[];
}

export interface GradeDecisionResult {
  position: Position;
  cashCost: CashCost;
  /** null while there is no raw price. */
  sellRaw: SellRawResult | null;
  outcomes: OutcomeResult[];
  slabPurchase: SlabPurchaseResult | null;
  /** Passing on a prospective purchase: always exactly zero. */
  passProfitCents: 0;
  turnaroundDays: number | null;
  /** Every missing input found anywhere above, without repeats. */
  missing: MissingCost[];
}

function ratio(
  numeratorCents: Cents,
  denominatorCents: Cents,
  denominator: ReturnDenominator
): ReturnRatio {
  return {
    numeratorCents,
    denominatorCents,
    denominator,
    denominatorLabel:
      denominator === 'cash-outlay'
        ? 'cash paid for the card and the grading'
        : 'extra cash spent on grading',
    ratioPpm:
      denominatorCents > 0 ? divRound(numeratorCents * PPM, denominatorCents, 'half-up') : null,
  };
}

function assertOutcomes(outcomes: GradeOutcomeInput[]): void {
  const seen = new Set<string>();
  for (const o of outcomes) {
    if (seen.has(o.key)) throw new RangeError(`duplicate outcome key ${o.key}`);
    seen.add(o.key);
    if (o.salePriceCents != null) assertNonNegativeCents(o.salePriceCents, `price for ${o.key}`);
    if (o.probabilityPpm != null) {
      if (
        !Number.isSafeInteger(o.probabilityPpm) ||
        o.probabilityPpm < 0 ||
        o.probabilityPpm > PPM
      ) {
        throw new RangeError(`probability for ${o.key} must be between 0 and 1,000,000 ppm`);
      }
    }
  }
}

/** Evaluate every outcome of grading one card, next to selling it raw. */
export function evaluateGradeDecision(input: GradeDecisionInput): GradeDecisionResult {
  assertOutcomes(input.outcomes);
  const cost = cashCost(input.acquisition);
  const missing: MissingCost[] = [];
  // What was paid only matters when a profit figure is wanted. For an owned
  // card the grade-or-sell-raw comparison stands without it.
  missing.push(...cost.missing);

  let sellRaw: SellRawResult | null = null;
  if (input.rawExitCents == null) {
    missing.push(missingCost('raw-price'));
  } else {
    const sale = netSale(input.rawExitCents, input.rawSale);
    sellRaw = {
      salePriceCents: input.rawExitCents,
      sale,
      profitCents: cost.totalCents == null ? null : sale.netCents - cost.totalCents,
    };
  }

  const turnaround = input.turnaround ?? null;
  const changePpm = turnaround?.priceChangePpm ?? 0;
  const annualPpm = turnaround?.timeCostAnnualPpm ?? 0;

  const outcomes = input.outcomes.map((o): OutcomeResult => {
    const kind = o.kind ?? 'graded';
    const own: MissingCost[] = [];
    const listed = o.salePriceCents;
    const salePriceCents =
      listed == null ? null : kind === 'graded' ? priceAfterChange(listed, changePpm) : listed;
    if (salePriceCents == null) own.push(missingCost('slab-price', o.key));

    const sale =
      salePriceCents == null
        ? null
        : netSale(salePriceCents, kind === 'graded' ? input.slabSale : input.rawSale);
    const grading = gradingCostFor(
      input.grading,
      kind === 'graded' ? salePriceCents : null,
      kind === 'no-grade' ? (o.feeRefundCents ?? 0) : 0
    );
    own.push(...grading.missing);

    let timeCostCents: Cents | null = 0;
    if (annualPpm > 0) {
      // Money tied up while the card is away: for an owned card, the raw
      // proceeds given up plus the grading spend; for a purchase, all the cash.
      const base = input.position === 'owned' ? (sellRaw?.sale.netCents ?? null) : cost.totalCents;
      if (turnaround?.days == null) {
        own.push(missingCost('turnaround'));
        timeCostCents = null;
      } else if (base == null || grading.totalCents == null) {
        timeCostCents = null;
      } else {
        timeCostCents = timeCost(
          Math.max(0, base) + grading.totalCents,
          annualPpm,
          turnaround.days
        );
      }
    }

    const netFromHereCents =
      sale == null || grading.totalCents == null || timeCostCents == null
        ? null
        : sale.netCents - grading.totalCents - timeCostCents;
    const gradeProfitCents =
      netFromHereCents == null || cost.totalCents == null
        ? null
        : netFromHereCents - cost.totalCents;
    const gradingAdvantageCents =
      netFromHereCents == null || sellRaw == null ? null : netFromHereCents - sellRaw.sale.netCents;

    missing.push(...own);
    return {
      key: o.key,
      label: o.label,
      kind,
      probabilityPpm: o.probabilityPpm ?? null,
      listedPriceCents: listed,
      salePriceCents,
      sale,
      grading,
      timeCostCents,
      grossSpreadCents:
        salePriceCents == null || input.rawExitCents == null
          ? null
          : salePriceCents - input.rawExitCents,
      netFromHereCents,
      gradeProfitCents,
      gradingAdvantageCents,
      returnOnCash:
        gradeProfitCents == null || cost.totalCents == null || grading.totalCents == null
          ? null
          : ratio(gradeProfitCents, cost.totalCents + grading.totalCents, 'cash-outlay'),
      returnOnGrading:
        gradingAdvantageCents == null || grading.totalCents == null
          ? null
          : ratio(gradingAdvantageCents, grading.totalCents, 'grading-outlay'),
      missing: own,
    };
  });

  let slabPurchase: SlabPurchaseResult | null = null;
  if (input.slabPurchase) {
    const sp = input.slabPurchase;
    const own: MissingCost[] = [];
    assertNonNegativeCents(sp.buyerShippingCents, 'slab shipping');
    const tax = sp.purchaseTaxCents ?? 0;
    assertNonNegativeCents(tax, 'slab purchase tax');
    if (sp.priceCents == null) own.push(missingCost('slab-purchase-price'));
    else assertNonNegativeCents(sp.priceCents, 'slab price');
    const costCents = sp.priceCents == null ? null : sp.priceCents + sp.buyerShippingCents + tax;
    const target = outcomes.find((o) => o.key === sp.outcomeKey) ?? null;
    const resale =
      target?.listedPriceCents == null ? null : netSale(target.listedPriceCents, input.slabSale);
    const submitCostIfItLandsCents =
      cost.totalCents == null || target?.grading.totalCents == null
        ? null
        : cost.totalCents + target.grading.totalCents;
    slabPurchase = {
      outcomeKey: sp.outcomeKey,
      priceCents: sp.priceCents,
      costCents,
      resaleProfitCents: costCents == null || resale == null ? null : resale.netCents - costCents,
      submitCostIfItLandsCents,
      savingIfItLandsCents:
        costCents == null || submitCostIfItLandsCents == null
          ? null
          : costCents - submitCostIfItLandsCents,
      missing: own,
    };
    missing.push(...own);
  }

  return {
    position: input.position,
    cashCost: cost,
    sellRaw,
    outcomes,
    slabPurchase,
    passProfitCents: 0,
    turnaroundDays: turnaround?.days ?? null,
    missing: dedupeMissing(missing),
  };
}

// ---------------------------------------------------------------------------
// Expected value: only from supplied odds, never over unpriced mass
// ---------------------------------------------------------------------------

/** Unpriced probability above this is material and blocks an expected value: 1%. */
export const DEFAULT_MATERIAL_UNPRICED_PPM = 10_000;
/** How far supplied chances may be from summing to 100% before they are rejected: 0.01%. */
export const DEFAULT_MASS_TOLERANCE_PPM = 100;

export interface ExpectedValueEntry {
  key: string;
  /** Chance the caller assigned. null: none given. */
  probabilityPpm: number | null;
  /** Value if this happens. null: unknown. */
  valueCents: Cents | null;
  /** The least this outcome can be worth (the card sells for nothing). */
  floorCents?: Cents | null;
}

export interface ExpectedValueOptions {
  materialUnpricedPpm?: number;
  massTolerancePpm?: number;
}

export type ExpectedValueRefusal =
  | 'no-outcomes'
  | 'no-probabilities'
  | 'mass-not-one'
  | 'unpriced-mass';

export type ExpectedValue =
  | {
      status: 'ok';
      /** Probability-weighted value, rounded half-up to a cent. */
      expectedCents: Cents;
      /** Always the caller's own odds; the engine has none of its own. */
      basis: 'supplied-odds';
      totalMassPpm: number;
      /** Mass with no value that was small enough to carry at its floor. */
      unpricedMassPpm: number;
      unpricedKeys: string[];
    }
  | {
      status: 'refused';
      reason: ExpectedValueRefusal;
      totalMassPpm: number;
      pricedMassPpm: number;
      /** How much probability has no value attached. */
      unpricedMassPpm: number;
      unpricedKeys: string[];
      /** Expected value if every unpriced outcome were worth its floor. null: no floor known. */
      lowerBoundCents: Cents | null;
      message: string;
    };

function pct(ppm: number): string {
  const tenths = divRound(ppm, 1_000, 'half-up');
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

/**
 * Probability-weighted value over supplied odds. Unpriced outcomes are never
 * dropped and the rest renormalised: that would erase the downside. Instead
 * the call is refused, with the unpriced share stated, unless that share is
 * immaterial and has a floor to stand in for it.
 */
export function expectedValue(
  entries: readonly ExpectedValueEntry[],
  options: ExpectedValueOptions = {}
): ExpectedValue {
  const material = options.materialUnpricedPpm ?? DEFAULT_MATERIAL_UNPRICED_PPM;
  const tolerance = options.massTolerancePpm ?? DEFAULT_MASS_TOLERANCE_PPM;
  const refuse = (
    reason: ExpectedValueRefusal,
    message: string,
    extra: Partial<{
      totalMassPpm: number;
      pricedMassPpm: number;
      unpricedMassPpm: number;
      unpricedKeys: string[];
      lowerBoundCents: Cents | null;
    }> = {}
  ): ExpectedValue => ({
    status: 'refused',
    reason,
    totalMassPpm: 0,
    pricedMassPpm: 0,
    unpricedMassPpm: 0,
    unpricedKeys: [],
    lowerBoundCents: null,
    message,
    ...extra,
  });

  if (entries.length === 0) return refuse('no-outcomes', 'There are no outcomes to weigh.');
  if (entries.some((e) => e.probabilityPpm == null)) {
    return refuse(
      'no-probabilities',
      'No chances were supplied for every outcome, so there is no expected value. Scenario results still apply.'
    );
  }

  let totalMassPpm = 0;
  let pricedMassPpm = 0;
  let unpricedMassPpm = 0;
  let weighted = 0;
  let floorWeighted = 0;
  let floorKnown = true;
  const unpricedKeys: string[] = [];
  for (const e of entries) {
    const p = e.probabilityPpm as number;
    if (!Number.isSafeInteger(p) || p < 0 || p > PPM) {
      throw new RangeError(`probability for ${e.key} must be between 0 and 1,000,000 ppm`);
    }
    totalMassPpm += p;
    if (p === 0) continue;
    if (e.valueCents == null) {
      unpricedMassPpm += p;
      unpricedKeys.push(e.key);
      if (e.floorCents == null) floorKnown = false;
      else floorWeighted += p * e.floorCents;
    } else {
      pricedMassPpm += p;
      weighted += p * e.valueCents;
    }
  }
  const stats = { totalMassPpm, pricedMassPpm, unpricedMassPpm, unpricedKeys };
  const lowerBoundCents = floorKnown ? divRound(weighted + floorWeighted, PPM, 'half-up') : null;

  if (Math.abs(totalMassPpm - PPM) > tolerance) {
    return refuse(
      'mass-not-one',
      `The chances add up to ${pct(totalMassPpm)}, not 100%. The missing share is not spread over the other outcomes.`,
      { ...stats, lowerBoundCents: null }
    );
  }
  if (unpricedMassPpm > material || (unpricedMassPpm > 0 && !floorKnown)) {
    return refuse(
      'unpriced-mass',
      `${pct(unpricedMassPpm)} of the outcomes have no price, so there is no expected value.`,
      { ...stats, lowerBoundCents }
    );
  }
  return {
    status: 'ok',
    expectedCents: divRound(weighted + floorWeighted, PPM, 'half-up'),
    basis: 'supplied-odds',
    ...stats,
  };
}

export type ExpectedMeasure = 'grade-profit' | 'grading-advantage' | 'net-from-here';

/**
 * Expected value of one measure across a decision's outcomes, using the
 * chances the caller put on them. An outcome with no sale price stands at its
 * floor (the card sells for nothing, so only the grading spend is lost).
 */
export function expectedOutcomeValue(
  result: GradeDecisionResult,
  measure: ExpectedMeasure,
  options: ExpectedValueOptions = {}
): ExpectedValue {
  const rawNet = result.sellRaw?.sale.netCents ?? null;
  const paid = result.cashCost.totalCents;
  const entries = result.outcomes.map((o): ExpectedValueEntry => {
    const spend =
      o.grading.totalCents == null || o.timeCostCents == null
        ? null
        : o.grading.totalCents + o.timeCostCents;
    let valueCents: Cents | null;
    let floorCents: Cents | null;
    if (measure === 'grade-profit') {
      valueCents = o.gradeProfitCents;
      floorCents = spend == null || paid == null ? null : -spend - paid;
    } else if (measure === 'grading-advantage') {
      valueCents = o.gradingAdvantageCents;
      floorCents = spend == null || rawNet == null ? null : -spend - rawNet;
    } else {
      valueCents = o.netFromHereCents;
      floorCents = spend == null ? null : -spend;
    }
    return { key: o.key, probabilityPpm: o.probabilityPpm, valueCents, floorCents };
  });
  return expectedValue(entries, options);
}
