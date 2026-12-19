/**
 * One cost engine for every grade, sell and buy decision.
 *
 * Import it as a namespace from the shared package:
 *
 *   import { cost } from '@tcgtracker/shared';
 *
 *   const { result } = cost.quoteGradeDecision({
 *     position: 'owned',
 *     grader: 'psa',
 *     paidPriceCents: null, // not known: the grade-or-sell-raw answer still works
 *     rawPriceCents: cost.toCents(130),
 *     outcomes: [
 *       { key: '10', label: 'PSA 10', salePriceCents: cost.toCents(220) },
 *       { key: '9', label: 'PSA 9', salePriceCents: cost.toCents(140) },
 *     ],
 *   });
 *   result.outcomes[0].gradingAdvantageCents; // net dollars versus selling raw now
 *   result.missing; // which inputs are still unknown
 *
 * Amounts are integer cents, rates are parts per million, unknown is null.
 */

export * from './money';
export * from './schedules';
export * from './terms';
export * from './decision';
export * from './solvers';
export * from './quote';
