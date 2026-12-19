/**
 * Solvers for explicitly defined scenarios.
 *
 * Fees are tiered, so net proceeds are not a straight line in the sale price:
 * crossing a tier ceiling can cost more than the extra dollar brings in. Each
 * solver searches integer cents against the same functions the decisions use
 * and returns `impossible` with a reason when no answer exists.
 */

import { assertCents, assertNonNegativeCents, gcd, divRound, PPM, type Cents } from './money';
import type { SaleTerms } from './schedules';
import {
  evaluateGradeDecision,
  expectedOutcomeValue,
  type GradeDecisionInput,
  type GradeDecisionResult,
} from './decision';
import {
  cashCost,
  dedupeMissing,
  gradingCostFor,
  missingCost,
  netSale,
  timeCost,
  type GradingCostInput,
  type MissingCost,
} from './terms';

/** Highest sale price any solver will consider: $10,000,000. */
export const SOLVER_PRICE_CEILING_CENTS = 1_000_000_000;

/** Smallest integer in [lo, hi] where `ok` holds, given `ok` never flips back within the range. */
function firstTrue(lo: number, hi: number, ok: (x: number) => boolean): number | null {
  if (!ok(hi)) return null;
  let a = lo;
  let b = hi;
  while (a < b) {
    const mid = a + Math.floor((b - a) / 2);
    if (ok(mid)) b = mid;
    else a = mid + 1;
  }
  return a;
}

// ---------------------------------------------------------------------------
// Break-even sale price
// ---------------------------------------------------------------------------

export interface BreakEvenSaleInput {
  slabSale: SaleTerms;
  grading: GradingCostInput;
  /**
   * What the graded sale has to clear after selling and grading costs: the raw
   * net proceeds (grade it or sell it raw), or the cash cost (get the money
   * back), plus any profit wanted on top.
   */
  hurdleCents: Cents;
  /** Time cost already worked out for this scenario. */
  timeCostCents?: Cents;
  maxSalePriceCents?: Cents;
}

export interface LossBand {
  fromCents: Cents;
  toCents: Cents;
}

export type BreakEvenSale =
  | {
      status: 'ok';
      /** Lowest sale price that clears the hurdle. */
      salePriceCents: Cents;
      netSaleCents: Cents;
      gradingCostCents: Cents;
      tierName: string | null;
      /**
       * Higher sale prices that fall back under the hurdle because a fee tier
       * steps up. Empty when the answer holds for every higher price.
       */
      lossBands: LossBand[];
    }
  | {
      status: 'impossible';
      reason: 'missing-costs' | 'no-price-clears';
      missing: MissingCost[];
      /** The highest price that was considered. */
      ceilingCents: Cents;
      message: string;
    };

/** Lowest graded sale price at which `netSale - gradingCosts - timeCost` reaches the hurdle. */
export function solveBreakEvenSalePrice(input: BreakEvenSaleInput): BreakEvenSale {
  assertCents(input.hurdleCents, 'hurdle');
  const timeCostCents = input.timeCostCents ?? 0;
  assertNonNegativeCents(timeCostCents, 'time cost');
  const hardCeiling = input.maxSalePriceCents ?? SOLVER_PRICE_CEILING_CENTS;
  assertNonNegativeCents(hardCeiling, 'price ceiling');

  const atZero = gradingCostFor(input.grading, 0);
  if (atZero.totalCents == null) {
    return {
      status: 'impossible',
      reason: 'missing-costs',
      missing: atZero.missing,
      ceilingCents: hardCeiling,
      message: `A break-even price needs ${atZero.missing.map((m) => m.label).join(', ')}.`,
    };
  }

  // Prices above the last listed ceiling cannot be priced; stop there.
  const tiers =
    input.grading.serviceFeeOverrideCents != null ? [] : (input.grading.schedule?.tiers ?? []);
  const top = tiers.length > 0 ? tiers[tiers.length - 1].maxDeclaredValueCents : null;
  const ceiling =
    top != null && input.grading.declaredValueCents != null
      ? Math.min(hardCeiling, Math.max(top, input.grading.declaredValueCents))
      : hardCeiling;

  const value = (s: Cents): number => {
    const grading = gradingCostFor(input.grading, s).totalCents;
    if (grading == null) return Number.NEGATIVE_INFINITY;
    return netSale(s, input.slabSale).netCents - grading - timeCostCents;
  };
  const clears = (s: Cents): boolean => value(s) >= input.hurdleCents;

  // The fee is constant between tier ceilings, so value is non-decreasing
  // inside each segment and a binary search per segment is exact.
  const cuts = [
    ...new Set(
      tiers.map((t) => t.maxDeclaredValueCents).filter((c): c is Cents => c != null && c < ceiling)
    ),
  ].sort((a, b) => a - b);
  const segments: Array<[Cents, Cents]> = [];
  let from = 0;
  for (const cut of cuts) {
    segments.push([from, cut]);
    from = cut + 1;
  }
  if (from <= ceiling) segments.push([from, ceiling]);

  let answer: Cents | null = null;
  const lossBands: LossBand[] = [];
  for (const [lo, hi] of segments) {
    const first = firstTrue(lo, hi, clears);
    if (answer == null) {
      if (first != null) answer = first;
      continue;
    }
    if (first == null) lossBands.push({ fromCents: lo, toCents: hi });
    else if (first > lo) lossBands.push({ fromCents: lo, toCents: first - 1 });
  }

  if (answer == null) {
    return {
      status: 'impossible',
      reason: 'no-price-clears',
      missing: [],
      ceilingCents: ceiling,
      message:
        ceiling < hardCeiling
          ? 'No sale price inside the listed fee tiers clears the costs. Above the top tier the grader quotes individually.'
          : 'No sale price clears the costs.',
    };
  }
  const grading = gradingCostFor(input.grading, answer);
  return {
    status: 'ok',
    salePriceCents: answer,
    netSaleCents: netSale(answer, input.slabSale).netCents,
    gradingCostCents: grading.totalCents as Cents,
    tierName: grading.upchargedToTierName ?? grading.tierName,
    lossBands,
  };
}

export type BreakEvenAgainst = 'sell-raw' | 'cash-cost';

/**
 * Break-even graded sale price for a decision.
 * - `sell-raw`: the slab price at which grading nets the same as selling raw now
 * - `cash-cost`: the slab price that returns everything paid for the card and the grading
 */
export function breakEvenForDecision(
  input: GradeDecisionInput,
  against: BreakEvenAgainst,
  targetProfitCents: Cents = 0
): BreakEvenSale {
  assertCents(targetProfitCents, 'target profit');
  const cost = cashCost(input.acquisition);
  const rawNet =
    input.rawExitCents == null ? null : netSale(input.rawExitCents, input.rawSale).netCents;
  const base = against === 'sell-raw' ? rawNet : cost.totalCents;
  const ceilingCents = SOLVER_PRICE_CEILING_CENTS;
  if (base == null) {
    const missing = against === 'sell-raw' ? [missingCost('raw-price')] : cost.missing;
    return {
      status: 'impossible',
      reason: 'missing-costs',
      missing,
      ceilingCents,
      message: `A break-even price needs ${missing.map((m) => m.label).join(', ')}.`,
    };
  }

  let timeCostCents = 0;
  const annualPpm = input.turnaround?.timeCostAnnualPpm ?? 0;
  if (annualPpm > 0) {
    const grading = gradingCostFor(input.grading, null).totalCents;
    const tied = input.position === 'owned' ? rawNet : cost.totalCents;
    const missing: MissingCost[] = [];
    if (input.turnaround?.days == null) missing.push(missingCost('turnaround'));
    if (tied == null) {
      missing.push(...(input.position === 'owned' ? [missingCost('raw-price')] : cost.missing));
    }
    if (missing.length > 0 || grading == null || tied == null || input.turnaround?.days == null) {
      return {
        status: 'impossible',
        reason: 'missing-costs',
        missing: dedupeMissing(missing),
        ceilingCents,
        message: 'The time cost cannot be worked out with the inputs given.',
      };
    }
    timeCostCents = timeCost(Math.max(0, tied) + grading, annualPpm, input.turnaround.days);
  }

  return solveBreakEvenSalePrice({
    slabSale: input.slabSale,
    grading: input.grading,
    hurdleCents: base + targetProfitCents,
    timeCostCents,
  });
}

// ---------------------------------------------------------------------------
// Maximum offer
// ---------------------------------------------------------------------------

export type OfferScenario =
  /** Resell raw. */
  | { kind: 'sell-raw' }
  /** Grade it and it comes back as this outcome. */
  | { kind: 'outcome'; outcomeKey: string }
  /** Grade it; weigh the outcomes by the chances supplied on them. */
  | { kind: 'expected' };

export type MaxOffer =
  | {
      status: 'ok';
      /** Highest purchase price that still leaves the target profit. */
      maxPaidPriceCents: Cents;
      /** Profit in the scenario at that price. */
      profitAtMaxCents: Cents;
    }
  | {
      status: 'impossible';
      reason: 'target-out-of-reach' | 'missing-costs' | 'no-expected-value';
      /** How far short the scenario falls even at a purchase price of zero. */
      shortfallCents: Cents | null;
      missing: MissingCost[];
      message: string;
    };

function scenarioProfit(
  result: GradeDecisionResult,
  scenario: OfferScenario
): { profitCents: Cents | null; reason: 'missing-costs' | 'no-expected-value'; message: string } {
  if (scenario.kind === 'sell-raw') {
    return {
      profitCents: result.sellRaw?.profitCents ?? null,
      reason: 'missing-costs',
      message: 'A maximum offer for reselling raw needs a raw sale price.',
    };
  }
  if (scenario.kind === 'outcome') {
    const outcome = result.outcomes.find((o) => o.key === scenario.outcomeKey);
    if (!outcome) throw new RangeError(`no outcome with key ${scenario.outcomeKey}`);
    return {
      profitCents: outcome.gradeProfitCents,
      reason: 'missing-costs',
      message: `A maximum offer for ${outcome.label} needs ${outcome.missing.map((m) => m.label).join(', ') || 'every cost'}.`,
    };
  }
  const ev = expectedOutcomeValue(result, 'grade-profit');
  return ev.status === 'ok'
    ? { profitCents: ev.expectedCents, reason: 'no-expected-value', message: '' }
    : { profitCents: null, reason: 'no-expected-value', message: ev.message };
}

/**
 * Highest purchase price at which the scenario still makes `targetProfitCents`.
 * The price is searched in whole cents against the full decision, so purchase
 * tax, time cost and tiered fees are all honoured.
 */
export function solveMaxOffer(
  input: GradeDecisionInput,
  scenario: OfferScenario,
  targetProfitCents: Cents = 0
): MaxOffer {
  assertCents(targetProfitCents, 'target profit');
  const at = (paid: Cents) =>
    scenarioProfit(
      evaluateGradeDecision({
        ...input,
        acquisition: { ...input.acquisition, paidPriceCents: paid },
      }),
      scenario
    );

  const free = at(0);
  if (free.profitCents == null) {
    const result = evaluateGradeDecision({
      ...input,
      acquisition: { ...input.acquisition, paidPriceCents: 0 },
    });
    return {
      status: 'impossible',
      reason: free.reason,
      shortfallCents: null,
      missing: result.missing,
      message: free.message,
    };
  }
  if (free.profitCents < targetProfitCents) {
    return {
      status: 'impossible',
      reason: 'target-out-of-reach',
      shortfallCents: targetProfitCents - free.profitCents,
      missing: [],
      message: 'Even at a purchase price of zero the costs leave less than the target.',
    };
  }

  // Each extra cent paid lowers profit by at least a cent, so the answer is at
  // most (profit at zero - target) and profit never rises with the price.
  const hi = free.profitCents - targetProfitCents;
  const firstShort = firstTrue(0, hi + 1, (paid) => {
    const p = at(paid).profitCents;
    return p == null || p < targetProfitCents;
  }) as number;
  const maxPaidPriceCents = firstShort - 1;
  return {
    status: 'ok',
    maxPaidPriceCents,
    profitAtMaxCents: at(maxPaidPriceCents).profitCents as Cents,
  };
}

// ---------------------------------------------------------------------------
// Minimum gem probability, two-outcome scenario
// ---------------------------------------------------------------------------

export interface GemProbabilityInput {
  /** Value if the card gets the grade hoped for. */
  hitCents: Cents;
  /** Value if it misses, in this two-outcome scenario. */
  missCents: Cents;
  /** Value of the alternative it has to match: selling raw, passing. */
  alternativeCents: Cents;
}

export type MinGemProbability =
  | {
      /** A real threshold between 0 and 1. */
      status: 'threshold';
      /** alternative - miss, in cents. */
      numeratorCents: Cents;
      /** hit - miss, in cents. */
      denominatorCents: Cents;
      /** The same fraction in lowest terms. */
      reduced: { numerator: number; denominator: number };
      /** Rounded up to the next millionth, so meeting it always suffices. */
      probabilityPpm: number;
      scenario: 'two-outcome';
    }
  | {
      /** Both results match the alternative: any chance will do. */
      status: 'always';
      scenario: 'two-outcome';
    }
  | {
      /**
       * The miss matches the alternative and the hit does not, so the "hit" is
       * the worse result and no minimum chance of it helps. Seen when a higher
       * grade is priced under a lower one.
       */
      status: 'inverted';
      scenario: 'two-outcome';
      message: string;
    }
  | {
      /** Even a certain hit falls short of the alternative. */
      status: 'impossible';
      shortfallCents: Cents;
      scenario: 'two-outcome';
      message: string;
    };

/**
 * Smallest chance of the hit at which `p x hit + (1 - p) x miss` matches the
 * alternative, in a scenario with exactly two outcomes. It is a hurdle the
 * copy has to clear, not an estimate of the copy's chance.
 */
export function solveMinGemProbability(input: GemProbabilityInput): MinGemProbability {
  assertCents(input.hitCents, 'hit value');
  assertCents(input.missCents, 'miss value');
  assertCents(input.alternativeCents, 'alternative value');
  const { hitCents, missCents, alternativeCents } = input;
  if (missCents >= alternativeCents) {
    if (hitCents >= alternativeCents) return { status: 'always', scenario: 'two-outcome' };
    return {
      status: 'inverted',
      scenario: 'two-outcome',
      message:
        'The miss matches the alternative and the hit does not, so there is no minimum chance to clear.',
    };
  }
  if (hitCents < alternativeCents) {
    return {
      status: 'impossible',
      shortfallCents: alternativeCents - hitCents,
      scenario: 'two-outcome',
      message: 'Even a certain hit does not match the alternative.',
    };
  }
  const numeratorCents = alternativeCents - missCents;
  const denominatorCents = hitCents - missCents;
  const g = gcd(numeratorCents, denominatorCents);
  return {
    status: 'threshold',
    numeratorCents,
    denominatorCents,
    reduced: { numerator: numeratorCents / g, denominator: denominatorCents / g },
    probabilityPpm: divRound(numeratorCents * PPM, denominatorCents, 'ceil'),
    scenario: 'two-outcome',
  };
}

export type GemAlternative = 'sell-raw' | 'pass';

/**
 * The two-outcome hurdle for a decision: the card comes back as `hitKey` or as
 * `missKey`, nothing else.
 * - `sell-raw`: compares what grading adds over selling raw now. Needs no
 *   purchase price.
 * - `pass`: compares the profit with not buying at all. Needs the cash cost.
 * Returns null while either outcome is missing a price or a cost.
 */
export function minGemProbabilityForDecision(
  result: GradeDecisionResult,
  hitKey: string,
  missKey: string,
  against: GemAlternative
): MinGemProbability | null {
  const hit = result.outcomes.find((o) => o.key === hitKey);
  const miss = result.outcomes.find((o) => o.key === missKey);
  if (!hit || !miss) return null;
  const pick = (o: (typeof result.outcomes)[number]) =>
    against === 'sell-raw' ? o.gradingAdvantageCents : o.gradeProfitCents;
  const hitCents = pick(hit);
  const missCents = pick(miss);
  if (hitCents == null || missCents == null) return null;
  return solveMinGemProbability({ hitCents, missCents, alternativeCents: 0 });
}
