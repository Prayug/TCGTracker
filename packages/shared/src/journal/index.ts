/**
 * Market replay and the decision journal.
 *
 *   import { journal } from '@tcgtracker/shared';
 *
 * Types for frozen records, as-of views, outcomes and journal entries, plus
 * the pure math both sides share: canonical bytes, results after costs, the
 * gap explanation, scoring, sorting and the anonymized receipt.
 */
export * from './types';
export * from './canonical';
export * from './outcome';
export * from './scoring';
export * from './receipt';
