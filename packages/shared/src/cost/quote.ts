/**
 * The one entry point screens should use.
 *
 * `quoteGradeDecision` turns "this copy, these prices, this grader" into a
 * full decision using one set of default assumptions, so two screens asking
 * about the same copy cannot disagree. Every default can be overridden.
 */

import { fromCents, toCents, type Cents, type RatePpm } from './money';
import {
  DEFAULT_COST_ASSUMPTIONS,
  getGraderFeeSchedule,
  normalizeGraderId,
  type CostAssumptions,
  type GraderFeeSchedule,
} from './schedules';
import {
  evaluateGradeDecision,
  type GradeDecisionInput,
  type GradeDecisionResult,
  type GradeOutcomeInput,
  type Position,
  type SlabPurchaseInput,
} from './decision';
import { insuranceEstimate, perCardShare, selectTier, type TurnaroundAssumption } from './terms';

export interface GradeQuoteRequest {
  position: Position;
  /** Grader the card would go to. Decides which fee schedule applies, if any. */
  grader: string;
  /** What was paid, or would be paid, for the raw card. null: not known. */
  paidPriceCents: Cents | null;
  /**
   * Shipping on the purchase. Left out, an owned card's price is taken as
   * all-in (0) and a prospective purchase uses the default raw shipping.
   */
  buyerShippingCents?: Cents | null;
  purchaseTaxCents?: Cents | null;
  purchaseTaxPpm?: RatePpm | null;
  /** What the raw copy sells for today. null: not known. */
  rawPriceCents: Cents | null;
  outcomes: GradeOutcomeInput[];
  /** Selling, shipping and insurance assumptions. Defaults to the shared set. */
  assumptions?: CostAssumptions;
  /** Fee schedule. Left out: the schedule on file for the grader, or none. */
  schedule?: GraderFeeSchedule | null;
  /** Declared value. Left out: `defaultDeclaredValueCents`. */
  declaredValueCents?: Cents | null;
  /** A grading fee the user typed in. */
  serviceFeeOverrideCents?: Cents | null;
  /** Cards sharing one submission's freight. Default 1. */
  batchSize?: number;
  /** Insurance for this card. Left out: the default estimate on the declared value. */
  insuranceCents?: Cents | null;
  turnaround?: TurnaroundAssumption | null;
  slabPurchase?: SlabPurchaseInput | null;
}

export interface GradeQuote {
  input: GradeDecisionInput;
  result: GradeDecisionResult;
  /** The schedule the fee came from. null: no schedule; the fee was typed in or is missing. */
  schedule: GraderFeeSchedule | null;
  assumptions: CostAssumptions;
}

/**
 * The value to declare when none is given: what the card would be worth in
 * its best priced grade, because that is what the grader insures and bills
 * against. The raw price is only the fallback when no graded price exists.
 */
export function defaultDeclaredValueCents(
  outcomes: readonly GradeOutcomeInput[],
  rawPriceCents: Cents | null
): Cents | null {
  const graded = outcomes
    .filter((o) => (o.kind ?? 'graded') === 'graded' && o.salePriceCents != null)
    .map((o) => o.salePriceCents as Cents);
  if (graded.length > 0) return Math.max(...graded);
  return rawPriceCents;
}

export function buildGradeDecisionInput(request: GradeQuoteRequest): GradeDecisionInput {
  const assumptions = request.assumptions ?? DEFAULT_COST_ASSUMPTIONS;
  const schedule =
    request.schedule === undefined ? getGraderFeeSchedule(request.grader) : request.schedule;
  const declaredValueCents =
    request.declaredValueCents === undefined
      ? defaultDeclaredValueCents(request.outcomes, request.rawPriceCents)
      : request.declaredValueCents;
  const batchSize = request.batchSize ?? 1;
  const buyerShippingCents =
    request.buyerShippingCents === undefined
      ? request.position === 'owned'
        ? 0
        : assumptions.rawPurchaseShippingCents
      : request.buyerShippingCents;

  return {
    position: request.position,
    acquisition: {
      paidPriceCents: request.paidPriceCents,
      buyerShippingCents,
      purchaseTaxCents: request.purchaseTaxCents ?? null,
      purchaseTaxPpm: request.purchaseTaxPpm ?? null,
    },
    rawExitCents: request.rawPriceCents,
    rawSale: assumptions.rawSale,
    slabSale: assumptions.slabSale,
    grading: {
      grader: normalizeGraderId(request.grader),
      schedule,
      declaredValueCents,
      serviceFeeOverrideCents: request.serviceFeeOverrideCents ?? null,
      shipToGraderCents: perCardShare(assumptions.grading.shipToGraderCents, batchSize),
      returnShippingCents: perCardShare(assumptions.grading.returnShippingCents, batchSize),
      insuranceCents:
        request.insuranceCents === undefined
          ? insuranceEstimate(assumptions.grading.insurance, declaredValueCents)
          : request.insuranceCents,
    },
    outcomes: request.outcomes,
    turnaround: request.turnaround ?? null,
    slabPurchase: request.slabPurchase ?? null,
  };
}

/** Build and evaluate in one call. This is what a screen should call. */
export function quoteGradeDecision(request: GradeQuoteRequest): GradeQuote {
  const input = buildGradeDecisionInput(request);
  return {
    input,
    result: evaluateGradeDecision(input),
    schedule: input.grading.schedule,
    assumptions: request.assumptions ?? DEFAULT_COST_ASSUMPTIONS,
  };
}

export interface GradingFeeEstimateUsd {
  /** Service fee plus the insurance estimate, in dollars. */
  fee: number;
  /** Service fee alone. */
  baseFee: number;
  /** Insurance estimate alone. */
  insurance: number;
  tier: string;
  scheduleId: string;
}

/**
 * Dollar-denominated fee estimate for a grader and declared value, for older
 * callers that work in dollars. Returns null when the grader has no schedule
 * or the value is above its top tier: there is no substitute price.
 */
export function gradingFeeEstimateUsd(
  grader: string,
  declaredValueUsd: number,
  assumptions: CostAssumptions = DEFAULT_COST_ASSUMPTIONS
): GradingFeeEstimateUsd | null {
  const schedule = getGraderFeeSchedule(grader);
  if (!schedule) return null;
  const declared = toCents(Math.max(0, Number.isFinite(declaredValueUsd) ? declaredValueUsd : 0));
  const match = selectTier(schedule, declared);
  if (!match) return null;
  const insurance = insuranceEstimate(assumptions.grading.insurance, declared) ?? 0;
  return {
    fee: fromCents(match.tier.feeCents + insurance),
    baseFee: fromCents(match.tier.feeCents),
    insurance: fromCents(insurance),
    tier: match.tier.name,
    scheduleId: schedule.id,
  };
}

/** The lowest service fee on a grader's schedule, in dollars, or null without a schedule. */
export function lowestServiceFeeUsd(grader: string): number | null {
  const schedule = getGraderFeeSchedule(grader);
  if (!schedule || schedule.tiers.length === 0) return null;
  return fromCents(Math.min(...schedule.tiers.map((t) => t.feeCents)));
}
