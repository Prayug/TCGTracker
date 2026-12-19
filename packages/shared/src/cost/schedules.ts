/**
 * Fee schedules and default cost assumptions, as data.
 *
 * Nothing here is presented as a provider's current price list. Every entry
 * carries where the numbers came from, the date they describe, and whether
 * anyone checked them against the provider's own dated terms. An entry whose
 * status is `editable-estimate` is a starting point the user can overwrite.
 */

import type { Cents, RatePpm } from './money';

export type AssumptionStatus = 'verified' | 'editable-estimate';

export interface Provenance {
  status: AssumptionStatus;
  /** Where the numbers came from, in plain words. */
  source: string;
  /** The provider's own page for checking, when there is one. */
  sourceUrl: string | null;
  /** ISO date (or year-month) the numbers describe. */
  asOf: string;
  /** ISO date someone compared them with the provider's dated terms, else null. */
  verifiedOn: string | null;
}

export interface GradingFeeTier {
  id: string;
  name: string;
  /** Highest declared value this tier accepts, inclusive. null: no ceiling listed. */
  maxDeclaredValueCents: Cents | null;
  /** Service fee per card. */
  feeCents: Cents;
  /** Quoted turnaround in business days, when the source gives one. */
  turnaroundBusinessDays: number | null;
}

export interface GraderFeeSchedule {
  id: string;
  /** Normalised grader id: `psa`, `cgc`, `bgs`, ... */
  grader: string;
  label: string;
  provenance: Provenance;
  /** Ascending by declared-value ceiling. */
  tiers: GradingFeeTier[];
  /**
   * What the grader bills when a card comes back worth more than the ceiling
   * of the tier it was submitted under.
   * - `to-matching-tier`: the difference up to the tier that fits the graded value
   * - `none`: nothing extra
   */
  upcharge: 'to-matching-tier' | 'none';
  notes: string[];
}

/** Value-based insurance estimate: `rate` on the declared value above `aboveCents`. */
export interface InsuranceEstimate {
  aboveCents: Cents;
  ratePpm: RatePpm;
}

export interface SaleTerms {
  /** Marketplace fee on the sale price. */
  marketplaceFeePpm: RatePpm;
  /** Payment processing on the sale price, when billed separately. Usually 0. */
  paymentFeePpm: RatePpm;
  /** Fixed fees per sale. */
  fixedFeeCents: Cents;
  /** Postage (and postal insurance) the seller pays to deliver the sale. */
  sellerShippingCents: Cents;
}

export interface GradingLogistics {
  /** Per-submission freight to the grader. Shared by every card in the batch. */
  shipToGraderCents: Cents;
  /** Per-submission return freight. Shared by every card in the batch. */
  returnShippingCents: Cents;
  /** Round-trip insurance estimate, by declared value. Counted once. */
  insurance: InsuranceEstimate | null;
}

export interface CostAssumptions {
  rawSale: SaleTerms;
  slabSale: SaleTerms;
  /** Shipping a buyer pays to receive a raw card. */
  rawPurchaseShippingCents: Cents;
  /** Shipping a buyer pays to receive a slab. */
  slabPurchaseShippingCents: Cents;
  grading: GradingLogistics;
  provenance: Provenance;
}

/**
 * PSA service tiers as this app has carried them since mid-2026. The provider's
 * page could not be read while the cost engine was written, so this is an
 * editable estimate and not PSA's current price list.
 */
export const PSA_FEE_SCHEDULE_ESTIMATE: GraderFeeSchedule = {
  id: 'psa-estimate-2026-06',
  grader: 'psa',
  label: 'PSA (estimate)',
  provenance: {
    status: 'editable-estimate',
    source:
      "Carried over from this app's earlier PSA fee helper. Not checked against PSA's published terms.",
    sourceUrl: 'https://www.psacard.com/services/tradingcardgrading',
    asOf: '2026-06',
    verifiedOn: null,
  },
  tiers: [
    {
      id: 'regular',
      name: 'Regular',
      maxDeclaredValueCents: 149_900,
      feeCents: 7_999,
      turnaroundBusinessDays: null,
    },
    {
      id: 'express',
      name: 'Express',
      maxDeclaredValueCents: 299_900,
      feeCents: 14_900,
      turnaroundBusinessDays: null,
    },
    {
      id: 'super-express',
      name: 'Super Express',
      maxDeclaredValueCents: 499_900,
      feeCents: 29_900,
      turnaroundBusinessDays: null,
    },
    {
      id: 'walk-through',
      name: 'Walk-Through',
      maxDeclaredValueCents: null,
      feeCents: 59_900,
      turnaroundBusinessDays: null,
    },
  ],
  upcharge: 'to-matching-tier',
  notes: [
    'Bulk and Value tiers were treated as paused when this table was written, so Regular is the lowest tier.',
    'Turnaround times are not included because no dated source was available.',
  ],
};

const SCHEDULES: Record<string, GraderFeeSchedule> = {
  psa: PSA_FEE_SCHEDULE_ESTIMATE,
};

const GRADER_ALIASES: Record<string, string> = {
  beckett: 'bgs',
};

/** Lower-case grader id with known aliases folded (`Beckett` is `bgs`). */
export function normalizeGraderId(grader: string | null | undefined): string {
  const id = String(grader ?? '')
    .trim()
    .toLowerCase();
  return GRADER_ALIASES[id] ?? id;
}

/**
 * The fee schedule for a grader, or null when the app has none. A null means
 * the fee has to be entered: another grader's prices are never substituted.
 */
export function getGraderFeeSchedule(grader: string | null | undefined): GraderFeeSchedule | null {
  return SCHEDULES[normalizeGraderId(grader)] ?? null;
}

/** Graders that have a schedule on file. */
export function gradersWithSchedules(): string[] {
  return Object.keys(SCHEDULES);
}

/**
 * Default selling, shipping and insurance assumptions. One set, used by every
 * screen until the user edits it. These are estimates, not any marketplace's
 * or carrier's quoted terms.
 */
export const DEFAULT_COST_ASSUMPTIONS: CostAssumptions = {
  rawSale: {
    marketplaceFeePpm: 132_500,
    paymentFeePpm: 0,
    fixedFeeCents: 30,
    sellerShippingCents: 100,
  },
  slabSale: {
    marketplaceFeePpm: 132_500,
    paymentFeePpm: 0,
    fixedFeeCents: 30,
    sellerShippingCents: 500,
  },
  rawPurchaseShippingCents: 100,
  slabPurchaseShippingCents: 500,
  grading: {
    shipToGraderCents: 1_000,
    returnShippingCents: 1_500,
    insurance: { aboveCents: 49_900, ratePpm: 20_000 },
  },
  provenance: {
    status: 'editable-estimate',
    source:
      "This app's earlier defaults: 13.25% plus $0.30 per sale, $1 postage for a raw card, $5 for a slab, $25 round-trip freight per grading submission, and insurance at 2% of declared value above $499. Not any marketplace's or carrier's quoted terms.",
    sourceUrl: null,
    asOf: '2026-11',
    verifiedOn: null,
  },
};

/** Sale terms with no fees at all. Useful for tests and for cash-in-hand sales. */
export const NO_SALE_COSTS: SaleTerms = {
  marketplaceFeePpm: 0,
  paymentFeePpm: 0,
  fixedFeeCents: 0,
  sellerShippingCents: 0,
};

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** `2026-06` as "June 2026", `2026-06-03` as "3 June 2026". Anything else is returned as is. */
export function formatAsOf(asOf: string): string {
  const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(asOf);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  if (!match || !month) return asOf;
  return match[3] ? `${Number(match[3])} ${month} ${match[1]}` : `${month} ${match[1]}`;
}

/** One line a screen can show under any figure built on a schedule or default. */
export function describeProvenance(p: Provenance): string {
  if (p.status === 'verified' && p.verifiedOn) {
    return `Checked against the provider's terms on ${formatAsOf(p.verifiedOn)}.`;
  }
  return `Editable estimate as of ${formatAsOf(p.asOf)}. ${p.source}`;
}
