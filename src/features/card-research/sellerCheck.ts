import { cost } from '@tcgtracker/shared';
import {
  CONDITIONS,
  judge,
  money,
  shortDate,
  verdictCopy,
  type Condition,
  type Obs,
  type Verdict,
  type VerdictCopy,
} from '../../components/exchange/rangeMath';
import type { RangeObserved } from '../../components/exchange/RangeMarker';

/** Who is selling: a table at a show (handed over, no postage) or an online listing. */
export type SellerType = 'in-person' | 'online';

/** The figure the ask is held against: the headline quote for exactly this print. */
export interface SellerBasis {
  cents: number;
  /** Observed day of the quote (YYYY-MM-DD), when known. */
  date: string | null;
  /** The quote contract marks the figure stale. */
  stale: boolean;
}

export interface SellerCheckInput {
  askCents: number | null;
  /** null: the seller has not said. In person that means handed over (0); online it stays unknown. */
  shippingCents: number | null;
  /** Purchase tax as a percent of the ask, when the collector enters one. */
  taxPercent?: number | null;
  sellerType: SellerType;
  condition: Condition;
  basis: SellerBasis | null;
  /** Dated observed prices for exactly this print and finish, in dollars. */
  observed: Obs[];
  /** Terms for reselling raw; defaults to the shared engine's editable estimate. */
  saleTerms?: cost.SaleTerms;
}

export type WithheldReason = 'no-basis' | 'stale-basis' | 'condition-unpriced';

export interface SellerCheckResult {
  status: 'need-quote' | 'verdict' | 'withheld';
  withheld: { reason: WithheldReason; why: string; wouldSettle: string } | null;
  /** Ask + shipping + tax through the shared cost engine; null while any part is unknown. */
  deliveredCents: number | null;
  /** The ask plus whatever is known, for wording a lower bound. */
  knownCents: number | null;
  shippingUnknown: boolean;
  verdict: Verdict;
  copy: VerdictCopy;
  /** Reselling raw at the basis: what you would keep after fees, and against what you pay. */
  resale: { saleCents: number; netCents: number; marginCents: number | null } | null;
  /** The one thing most likely to make this answer wrong. */
  uncertainty: string;
  /** The obvious next step. */
  next: string;
}

const conditionLabel = (c: Condition) => CONDITIONS.find((x) => x.key === c)?.label ?? c;

/**
 * Is the seller's price good for this copy? Holds the delivered cost (shared
 * cost engine, integer cents) against the quote for this exact print and its
 * observed days, and withholds the call when the evidence cannot carry one,
 * saying what would.
 */
export function evaluateSellerPrice(input: SellerCheckInput): SellerCheckResult {
  const { askCents, basis, condition, sellerType } = input;
  const observedCents = input.observed
    .filter((o) => Number.isFinite(o.price) && o.price > 0)
    .map((o) => Math.round(o.price * 100));
  const low = lowest(input.observed);
  const high = highest(input.observed);

  const shippingUnknown = input.shippingCents == null && sellerType === 'online';
  const shipping = input.shippingCents ?? (sellerType === 'in-person' ? 0 : null);
  const taxPpm =
    input.taxPercent != null && input.taxPercent > 0 ? cost.rateFromPercent(input.taxPercent) : 0;

  const empty: SellerCheckResult = {
    status: 'need-quote',
    withheld: null,
    deliveredCents: null,
    knownCents: null,
    shippingUnknown,
    verdict: judge({ askCents: null, shippingCents: null, basisCents: null, observedCents }),
    copy: { headline: 'Is the seller’s price good for this copy?', lines: [] },
    resale: null,
    uncertainty: '',
    next: 'Enter the seller’s price.',
  };
  if (askCents == null || askCents <= 0) return empty;
  // The engine refuses amounts it cannot hold exactly; a mistyped figure must not take the page down.
  if (
    !workableCents(askCents) ||
    (input.shippingCents != null && !workableCents(input.shippingCents))
  )
    return { ...empty, next: 'Check the amounts: one is too large to work out exactly.' };

  const delivered = cost.cashCost({
    paidPriceCents: askCents,
    buyerShippingCents: shipping,
    purchaseTaxPpm: taxPpm,
  });
  const taxCents =
    delivered.purchaseTaxCents ?? (taxPpm ? cost.applyRate(askCents, taxPpm, 'half-up') : 0);
  // The verdict reads the delivered total; with postage unstated it reads the known part.
  const judgedExtra = (shipping ?? 0) + taxCents;
  const knownCents = askCents + judgedExtra;
  const verdict = judge({
    askCents,
    shippingCents: judgedExtra,
    basisCents: basis?.cents ?? null,
    observedCents,
  });

  const base = {
    deliveredCents: delivered.totalCents,
    knownCents,
    shippingUnknown,
    verdict,
  };

  if (!basis || basis.cents <= 0) {
    return {
      ...base,
      status: 'withheld',
      withheld: {
        reason: 'no-basis',
        why: 'No market price is on file for this print, so there is nothing honest to hold the price against. Unknown is not $0.',
        wouldSettle: 'A dated sale or market price for this exact print and finish.',
      },
      copy: { headline: `No call on ${money(knownCents)}`, lines: [] },
      resale: null,
      uncertainty: 'There is no price evidence for this print at all.',
      next: 'Check completed sales for this exact print before you pay.',
    };
  }

  const resaleNet = cost.netSale(
    basis.cents,
    input.saleTerms ?? cost.DEFAULT_COST_ASSUMPTIONS.rawSale
  );
  const resale = {
    saleCents: basis.cents,
    netCents: resaleNet.netCents,
    marginCents: delivered.totalCents == null ? null : resaleNet.netCents - delivered.totalCents,
  };

  if (basis.stale) {
    return {
      ...base,
      status: 'withheld',
      withheld: {
        reason: 'stale-basis',
        why: `The newest price on file for this print is from ${basis.date ? shortDate(basis.date, true) : 'an unknown day'}, too old to judge today’s ask.`,
        wouldSettle: 'A price observed for this print in the last 30 days.',
      },
      copy: { headline: `No call on ${money(knownCents)}`, lines: [] },
      resale,
      uncertainty: 'The only price on file is stale.',
      next: 'Look up recent sold listings for this print.',
    };
  }

  const copy = verdictCopy(verdict, {
    basisCents: basis.cents,
    basisDate: basis.date,
    low,
    high,
    condition,
    shippingCents: judgedExtra,
  });

  // A worn copy asking under the Near Mint basis: the evidence cannot say how much under is fair.
  const worn = condition !== 'NM';
  if (worn && (verdict.kind === 'under' || verdict.kind === 'under-range')) {
    const label = conditionLabel(condition);
    return {
      ...base,
      status: 'withheld',
      withheld: {
        reason: 'condition-unpriced',
        why: `Only Near Mint prices are on file for this print. A ${label.toLowerCase()} copy should cost less than ${money(basis.cents)}, but how much less is not on file.`,
        wouldSettle: `${label.charAt(0)}${label.slice(1).toLowerCase()} sales of this print, or the copy graded against Near Mint from photos.`,
      },
      copy: {
        headline: `No call on ${money(knownCents)} for a ${label.toLowerCase()} copy`,
        lines: [],
      },
      resale,
      uncertainty: `Condition: the basis is a Near Mint price and this copy is ${label.toLowerCase()}.`,
      next: 'Ask for photos of the corners and back, or estimate the grade from two photos.',
    };
  }

  const lines = [...copy.lines];
  if (shippingUnknown) lines.push('Shipping is not stated, so this is before postage.');

  return {
    ...base,
    status: 'verdict',
    withheld: null,
    copy: { headline: copy.headline, lines },
    resale,
    uncertainty: biggestUncertainty({
      worn,
      condition,
      shippingUnknown,
      observedCents,
      low,
      high,
    }),
    next: nextAction(verdict, basis.cents, judgedExtra),
  };
}

function workableCents(c: number): boolean {
  return Number.isSafeInteger(c) && c >= 0 && cost.isWorkableDollars(c / 100);
}

/** One graded outcome for a copy bought at the seller's price. */
export interface GradedLine {
  key: string;
  label: string;
  saleCents: number | null;
  /** Every grading cost for this outcome; null while a fee has no schedule and none was entered. */
  gradingCents: number | null;
  /** After paying the seller and grading; null while the delivered price or a cost is unknown. */
  profitCents: number | null;
  /** Against reselling raw at the basis. Needs no purchase price. */
  vsRawCents: number | null;
}

export interface RawVersusGraded {
  raw: { saleCents: number; netCents: number; profitCents: number | null };
  graded: GradedLine[];
}

export interface RawVersusGradedInput {
  askCents: number;
  /** Buyer shipping; null while an online seller has not said. */
  shippingCents: number | null;
  taxCents: number;
  basisCents: number;
  grader: string;
  /** Priced graded outcomes for this print, best grade first. */
  slabs: Array<{ key: string; label: string; cents: number }>;
  /** Defaults to the shared engine's editable estimates. */
  assumptions?: cost.CostAssumptions;
  /** A grading fee the collector typed; otherwise the grader's schedule, when there is one. */
  gradingFeeCents?: number | null;
  insuranceCents?: number | null;
}

/**
 * Raw against graded for a copy bought at the seller's price, through the
 * shared cost engine: resell raw at the basis, or grade and sell each slab.
 * null when there is nothing to compare or an amount is out of the engine's
 * exact range.
 */
export function rawVersusGraded(input: RawVersusGradedInput): RawVersusGraded | null {
  if (input.slabs.length === 0 || input.basisCents <= 0 || input.askCents <= 0) return null;
  const amounts = [
    input.askCents,
    input.basisCents,
    input.taxCents,
    ...input.slabs.map((s) => s.cents),
  ];
  if (input.shippingCents != null) amounts.push(input.shippingCents);
  if (!amounts.every(workableCents)) return null;
  const { result } = cost.quoteGradeDecision({
    position: 'prospective',
    grader: input.grader,
    // Postage unstated online: what you would pay is unknown, so profit stays unknown.
    paidPriceCents: input.shippingCents == null ? null : input.askCents,
    buyerShippingCents: input.shippingCents,
    purchaseTaxCents: input.taxCents,
    rawPriceCents: input.basisCents,
    outcomes: input.slabs.map((s) => ({ key: s.key, label: s.label, salePriceCents: s.cents })),
    ...(input.assumptions ? { assumptions: input.assumptions } : {}),
    serviceFeeOverrideCents: input.gradingFeeCents ?? null,
    ...(input.insuranceCents != null ? { insuranceCents: input.insuranceCents } : {}),
    batchSize: 1,
  });
  if (!result.sellRaw) return null;
  return {
    raw: {
      saleCents: result.sellRaw.salePriceCents,
      netCents: result.sellRaw.sale.netCents,
      profitCents: result.sellRaw.profitCents,
    },
    graded: result.outcomes.map((o) => ({
      key: o.key,
      label: o.label,
      saleCents: o.salePriceCents,
      gradingCents: o.grading.totalCents,
      profitCents: o.gradeProfitCents,
      vsRawCents: o.gradingAdvantageCents,
    })),
  };
}

function lowest(obs: Obs[]): Obs | null {
  let best: Obs | null = null;
  for (const o of obs) if (o.price > 0 && (!best || o.price < best.price)) best = o;
  return best;
}

function highest(obs: Obs[]): Obs | null {
  let best: Obs | null = null;
  for (const o of obs) if (o.price > 0 && (!best || o.price > best.price)) best = o;
  return best;
}

function biggestUncertainty(ctx: {
  worn: boolean;
  condition: Condition;
  shippingUnknown: boolean;
  observedCents: number[];
  low: Obs | null;
  high: Obs | null;
}): string {
  if (ctx.worn)
    return `Condition: the basis is a Near Mint price and this copy is ${conditionLabel(ctx.condition).toLowerCase()}.`;
  if (ctx.shippingUnknown) return 'Shipping is not stated; the delivered price is unknown.';
  const n = ctx.observedCents.length;
  if (n === 0) return 'No dated observations: the basis is a single undated quote.';
  if (n === 1) return 'One observed price: a single point is not a history.';
  if (new Set(ctx.observedCents).size === 1)
    return `Every one of ${n} observations was ${money(ctx.observedCents[0])}: the evidence is concentrated on one figure, more likely a repeated quote than ${n} sales.`;
  if (ctx.low && ctx.high)
    return `Observed prices ran from ${money(Math.round(ctx.low.price * 100))} to ${money(Math.round(ctx.high.price * 100))} over ${n} days; the copy in hand can sit anywhere in that.`;
  return 'Whether this copy matches the print and finish the basis describes.';
}

function nextAction(v: Verdict, basisCents: number, extraCents: number): string {
  switch (v.kind) {
    case 'under-range':
      return 'Log what you paid once the print and finish check out.';
    case 'under':
    case 'at':
      return 'Log what you paid when you buy it.';
    case 'over':
    case 'over-range': {
      const counter = basisCents - extraCents;
      return counter > 0
        ? `Counter at ${money(counter)}${extraCents > 0 ? ` (${money(basisCents)} delivered)` : ''}, or pass.`
        : 'Pass: the extras alone reach the basis.';
    }
    default:
      return 'Enter the seller’s price.';
  }
}

/** The resale terms in words, read from the engine's defaults so the sentence cannot drift. */
export function resaleTermsWords(
  terms: cost.SaleTerms = cost.DEFAULT_COST_ASSUMPTIONS.rawSale
): string {
  const pct = (terms.marketplaceFeePpm + terms.paymentFeePpm) / 10_000;
  const parts = [`${pct.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`];
  if (terms.fixedFeeCents > 0) parts.push(`${money(terms.fixedFeeCents)} a sale`);
  if (terms.sellerShippingCents > 0) parts.push(`${money(terms.sellerShippingCents)} postage`);
  return parts.join(', ');
}

/** Observed low and high for the range marker; null under two dated observations. */
export function observedBand(points: Obs[]): RangeObserved | null {
  const priced = points.filter((p) => p.price > 0);
  if (priced.length < 2) return null;
  let low = priced[0];
  let high = priced[0];
  for (const p of priced) {
    if (p.price < low.price) low = p;
    if (p.price > high.price) high = p;
  }
  return {
    low: { cents: Math.round(low.price * 100), day: low.date },
    high: { cents: Math.round(high.price * 100), day: high.date },
    days: priced.length,
    since: priced[0].date,
  };
}
