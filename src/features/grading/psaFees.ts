import { cost } from '@tcgtracker/shared';

/**
 * PSA fee estimate in dollars, read from the shared cost engine's schedule.
 *
 * The schedule is an editable estimate, not PSA's current price list: see
 * `cost.PSA_FEE_SCHEDULE_ESTIMATE.provenance` for its source and date. New code
 * should call `cost.quoteGradeDecision` and pass the grader, so a card going to
 * another company never picks up a PSA price.
 */
export const PSA_REGULAR_FLOOR = cost.fromCents(cost.PSA_FEE_SCHEDULE_ESTIMATE.tiers[0].feeCents);

export function estimatePsaGradingFee(declaredValue: number): {
  /** Service fee plus the insurance estimate. */
  fee: number;
  baseFee: number;
  insurance: number;
  tier: string;
} {
  const estimate = cost.gradingFeeEstimateUsd('psa', declaredValue);
  if (!estimate) throw new Error('The PSA fee schedule has no tier for this declared value.');
  const { fee, baseFee, insurance, tier } = estimate;
  return { fee, baseFee, insurance, tier };
}
