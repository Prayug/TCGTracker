/**
 * Card Show Mode contract shared by the API and every client.
 *
 * A show session is a budget, a stack of prints on the table and the offers
 * made for them. Money is integer cents and rates are parts per million. An
 * amount that is not known is `null`, never 0: a card without a price stays
 * unpriced until the collector says how to treat it.
 */

import type { Cents, CostAssumptions, GradeOutcomeInput, RatePpm } from '../cost';
import { DEFAULT_COST_ASSUMPTIONS } from '../cost';
import type { QuotePurpose } from '../pricing';

export const SHOW_CONTRACT_VERSION = 1;

export type ShowGame = 'pokemon' | 'onepiece';

/**
 * What the collector intends to do with the pile, which decides what a card
 * is worth paying for:
 * - `collecting`: keep it. Pay up to a chosen share of the reference value.
 * - `resale`: sell it raw. Pay what leaves the target profit after selling costs.
 * - `grading`: submit it. Pay what leaves the target profit over the supplied odds.
 */
export type ShowMode = 'collecting' | 'resale' | 'grading';
export const SHOW_MODES: readonly ShowMode[] = ['collecting', 'resale', 'grading'];

/** The quote receipt a reference value came from, so the number never stands alone. */
export interface ShowReceiptRef {
  traceRef: string;
  purpose: QuotePurpose;
  /** One line at rest, for example "$60.00 · Holofoil · Near Mint · Dec 5, 2026". */
  line: string;
  /** ISO market day the value was observed. */
  day: string | null;
  stale: boolean;
}

export interface ShowReference {
  /** Value of one copy. `null`: no price is known. Never 0 for "no price". */
  unitCents: Cents | null;
  receipt: ShowReceiptRef | null;
  /** Why there is no value, when there is none. */
  unknownReason: string | null;
}

/**
 * The collector's own decision for a card with no reference value.
 * - `own-value`: value it at this amount. It is their estimate, not a market price.
 * - `leave-out`: it adds nothing to what they will offer for the pile.
 */
export type UnknownTreatment = { kind: 'own-value'; unitCents: Cents } | { kind: 'leave-out' };

/** Graded prices and the collector's own odds. The engine never invents either. */
export interface ShowGradingCase {
  grader: string;
  outcomes: GradeOutcomeInput[];
}

export interface ShowStackItem {
  itemId: string;
  game: ShowGame;
  cardId: string;
  cardName: string;
  /** Exact print variant, for example `reverseHolofoil`. */
  variant: string | null;
  condition: string;
  quantity: number;
  /** The seller's price for one copy. `null`: left blank. */
  askCents: Cents | null;
  reference: ShowReference;
  unknownTreatment: UnknownTreatment | null;
  grading?: ShowGradingCase | null;
}

export interface ShowSettings {
  mode: ShowMode;
  /** Collecting: the most to pay, as a share of the reference value. 900_000 is 90%. */
  collectingCeilingPpm: RatePpm;
  /** Resale: profit wanted on each card, as a share of its reference value. */
  resaleTargetProfitPpm: RatePpm;
  /** Grading: profit wanted on each card, as a share of its reference value. */
  gradingTargetProfitPpm: RatePpm;
  /** Never offer more than this for one pile. `null`: no personal ceiling. */
  offerCeilingCents: Cents | null;
  /** Selling, shipping and grading assumptions from the shared cost engine. */
  assumptions: CostAssumptions;
  /** One card above this share of the value is a concentrated pile. Hundredths of a percent. */
  concentrationWarnBps: number;
  /** Unpriced copies above this share of the pile are a reason for caution. */
  unpricedWarnBps: number;
}

export const DEFAULT_SHOW_SETTINGS: ShowSettings = {
  mode: 'collecting',
  collectingCeilingPpm: 900_000,
  resaleTargetProfitPpm: 200_000,
  gradingTargetProfitPpm: 200_000,
  offerCeilingCents: null,
  assumptions: DEFAULT_COST_ASSUMPTIONS,
  concentrationWarnBps: 6_000,
  unpricedWarnBps: 3_000,
};

/** A whole, non-negative cent amount inside the range the vault accepts. */
export function isShowCents(value: unknown): value is Cents {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 100_000_000_000
  );
}

export function assertShowCents(value: unknown, name: string): asserts value is Cents {
  if (!isShowCents(value)) throw new RangeError(`${name} must be a whole number of cents`);
}

export function assertQuantity(value: unknown, name: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 100_000) {
    throw new RangeError(`${name} must be a whole number of copies, at least 1`);
  }
}

/** `part / whole` in hundredths of a percent, rounded half-up. `null` when `whole` is 0. */
export function shareBps(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.floor((part * 20_000 + whole) / (2 * whole));
}
