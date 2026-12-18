/**
 * What a pile on the table is worth to this collector, and the most they
 * should offer for it. Pure: the same stack and settings always give the same
 * answer, so removing a card is just calling these again without it.
 */

import {
  applyRate,
  buildGradeDecisionInput,
  formatCents,
  netSale,
  solveMaxOffer,
  type Cents,
} from '../cost';
import { buildReceipt, type ResolvedQuote } from '../pricing';
import {
  assertQuantity,
  assertShowCents,
  shareBps,
  type ShowMode,
  type ShowReference,
  type ShowSettings,
  type ShowStackItem,
} from './types';

/**
 * A reference value from the shared quote contract, with its receipt. Only a
 * resolved US dollar amount above zero is a value; anything else is unknown
 * and says why.
 */
export function referenceFromQuote(quote: ResolvedQuote): ShowReference {
  const receipt = buildReceipt(quote);
  const ref = {
    traceRef: receipt.traceRef,
    purpose: receipt.purpose,
    line: receipt.line.text,
    day: receipt.line.day,
    stale: receipt.line.stale,
  };
  const amount = quote.status === 'resolved' ? quote.amount : null;
  if (amount && amount.currency === 'USD' && amount.scale === 2 && amount.minor > 0) {
    return { unitCents: amount.minor, receipt: ref, unknownReason: null };
  }
  return {
    unitCents: null,
    receipt: ref,
    unknownReason:
      receipt.unknown?.text ??
      (amount ? 'The price on file is not a US dollar amount above zero.' : 'No price is known.'),
  };
}

export type ValueBasis = 'reference' | 'own-value' | 'left-out' | 'undecided';

export interface StackLineValue {
  itemId: string;
  cardName: string;
  quantity: number;
  unitCents: Cents | null;
  /** Value of every copy on the line. `null` when the line has no value. */
  valueCents: Cents | null;
  basis: ValueBasis;
  /** Share of the pile's value, in hundredths of a percent. */
  shareBps: number | null;
}

export interface StackAnalysis {
  lines: number;
  copies: number;
  /** Everything with a value: quote references plus the collector's own values. `null`: nothing has one. */
  valueCents: Cents | null;
  /** The part of `valueCents` backed by a quote receipt. */
  referenceCents: Cents;
  /** The part that is the collector's own estimate. */
  ownValueCents: Cents;
  /** Copies with a quote reference. */
  pricedCopies: number;
  /** Copies with no quote reference, whatever the collector decided for them. */
  unpricedCopies: number;
  unpricedLines: number;
  /** Unpriced copies as a share of the pile, in hundredths of a percent. */
  unpricedCopiesBps: number | null;
  /** Unpriced lines still waiting for a decision. */
  undecidedItemIds: string[];
  leftOutItemIds: string[];
  /** The three lines carrying the most value, largest first; stack order breaks ties. */
  drivers: StackLineValue[];
  topShareBps: number | null;
  top3ShareBps: number | null;
  /** The seller's individual prices. A blank is counted as blank, never as $0. */
  asks: { statedCents: Cents; statedLines: number; blankLines: number };
  values: StackLineValue[];
}

function lineValue(item: ShowStackItem): { unitCents: Cents | null; basis: ValueBasis } {
  if (item.reference.unitCents != null) {
    return { unitCents: item.reference.unitCents, basis: 'reference' };
  }
  if (item.unknownTreatment?.kind === 'own-value') {
    return { unitCents: item.unknownTreatment.unitCents, basis: 'own-value' };
  }
  if (item.unknownTreatment?.kind === 'leave-out') return { unitCents: null, basis: 'left-out' };
  return { unitCents: null, basis: 'undecided' };
}

function assertItem(item: ShowStackItem): void {
  assertQuantity(item.quantity, `quantity of ${item.itemId}`);
  if (item.askCents != null) assertShowCents(item.askCents, 'seller price');
  if (item.reference.unitCents != null) assertShowCents(item.reference.unitCents, 'reference');
  if (item.unknownTreatment?.kind === 'own-value') {
    assertShowCents(item.unknownTreatment.unitCents, 'own value');
  }
}

export function analyzeStack(items: readonly ShowStackItem[]): StackAnalysis {
  items.forEach(assertItem);
  const raw = items.map((item) => ({ item, ...lineValue(item) }));
  const valued = raw.filter((entry) => entry.unitCents != null);
  const total = valued.reduce(
    (sum, entry) => sum + (entry.unitCents as Cents) * entry.item.quantity,
    0
  );
  const values: StackLineValue[] = raw.map(({ item, unitCents, basis }) => {
    const valueCents = unitCents == null ? null : unitCents * item.quantity;
    return {
      itemId: item.itemId,
      cardName: item.cardName,
      quantity: item.quantity,
      unitCents,
      valueCents,
      basis,
      shareBps: valueCents == null ? null : shareBps(valueCents, total),
    };
  });
  const copies = items.reduce((sum, item) => sum + item.quantity, 0);
  const unpriced = items.filter((item) => item.reference.unitCents == null);
  const unpricedCopies = unpriced.reduce((sum, item) => sum + item.quantity, 0);
  const drivers = values
    .map((value, index) => ({ value, index }))
    .filter(({ value }) => value.valueCents != null && value.valueCents > 0)
    .sort(
      (a, b) => (b.value.valueCents as Cents) - (a.value.valueCents as Cents) || a.index - b.index
    )
    .slice(0, 3)
    .map(({ value }) => value);
  const top3 = drivers.reduce((sum, driver) => sum + (driver.valueCents as Cents), 0);
  const stated = items.filter((item) => item.askCents != null);
  return {
    lines: items.length,
    copies,
    valueCents: valued.length === 0 ? null : total,
    referenceCents: raw
      .filter((entry) => entry.basis === 'reference')
      .reduce((sum, entry) => sum + (entry.unitCents as Cents) * entry.item.quantity, 0),
    ownValueCents: raw
      .filter((entry) => entry.basis === 'own-value')
      .reduce((sum, entry) => sum + (entry.unitCents as Cents) * entry.item.quantity, 0),
    pricedCopies: copies - unpricedCopies,
    unpricedCopies,
    unpricedLines: unpriced.length,
    unpricedCopiesBps: shareBps(unpricedCopies, copies),
    undecidedItemIds: raw
      .filter((entry) => entry.basis === 'undecided')
      .map((entry) => entry.item.itemId),
    leftOutItemIds: raw
      .filter((entry) => entry.basis === 'left-out')
      .map((entry) => entry.item.itemId),
    drivers,
    topShareBps: drivers.length > 0 ? shareBps(drivers[0].valueCents as Cents, total) : null,
    top3ShareBps: drivers.length > 0 ? shareBps(top3, total) : null,
    asks: {
      statedCents: stated.reduce((sum, item) => sum + (item.askCents as Cents) * item.quantity, 0),
      statedLines: stated.length,
      blankLines: items.length - stated.length,
    },
    values,
  };
}

export interface ItemCeiling {
  itemId: string;
  quantity: number;
  /** Which assumption valued this card. Differs from the mode when grading had no case. */
  valuedAs: ShowMode;
  valueBasis: 'reference' | 'own-value';
  /** The most to pay for one copy under that assumption. */
  unitCeilingCents: Cents;
  ceilingCents: Cents;
  /** What selling one copy at its value would leave after the raw selling costs. */
  afterFeeUnitCents: Cents;
  note: string | null;
}

export interface PileOffer {
  /**
   * - `ok`: `maxOfferCents` is the answer.
   * - `needs-decision`: a card has no price and no decision, so no maximum is given.
   * - `nothing-valued`: no card in the pile has a value to offer against.
   */
  status: 'ok' | 'needs-decision' | 'nothing-valued';
  mode: ShowMode;
  /** The most to offer for the pile. `null` unless `status` is `ok`. */
  maxOfferCents: Cents | null;
  /** What the valued cards support on their own, before the ceiling and the budget. */
  supportedCents: Cents;
  /** Which limit set the maximum. */
  boundBy: 'value' | 'offer-ceiling' | 'budget' | null;
  items: ItemCeiling[];
  undecidedItemIds: string[];
  leftOutItemIds: string[];
  /** Cards valued as a raw resale because grading had no prices or odds for them. */
  gradingFallbackItemIds: string[];
}

function resaleCeiling(unitCents: Cents, settings: ShowSettings, targetPpm: number): Cents {
  const input = buildGradeDecisionInput({
    position: 'prospective',
    grader: 'none',
    paidPriceCents: null,
    // Bought in person: nothing is paid to receive the card.
    buyerShippingCents: 0,
    rawPriceCents: unitCents,
    outcomes: [],
    assumptions: settings.assumptions,
    schedule: null,
  });
  const solved = solveMaxOffer(
    input,
    { kind: 'sell-raw' },
    applyRate(unitCents, targetPpm, 'half-up')
  );
  return solved.status === 'ok' ? solved.maxPaidPriceCents : 0;
}

function itemCeiling(item: ShowStackItem, unitCents: Cents, settings: ShowSettings): ItemCeiling {
  const valueBasis: ItemCeiling['valueBasis'] =
    item.reference.unitCents != null ? 'reference' : 'own-value';
  const afterFeeUnitCents = netSale(unitCents, settings.assumptions.rawSale).netCents;
  const base = { itemId: item.itemId, quantity: item.quantity, valueBasis, afterFeeUnitCents };
  const done = (valuedAs: ShowMode, unit: Cents, note: string | null): ItemCeiling => ({
    ...base,
    valuedAs,
    unitCeilingCents: unit,
    ceilingCents: unit * item.quantity,
    note,
  });

  if (settings.mode === 'collecting') {
    return done('collecting', applyRate(unitCents, settings.collectingCeilingPpm, 'floor'), null);
  }
  if (settings.mode === 'grading') {
    const grading = item.grading;
    if (!grading || grading.outcomes.length === 0) {
      return done(
        'resale',
        resaleCeiling(unitCents, settings, settings.resaleTargetProfitPpm),
        'No graded prices or odds for this card, so it is valued as a raw resale.'
      );
    }
    const solved = solveMaxOffer(
      buildGradeDecisionInput({
        position: 'prospective',
        grader: grading.grader,
        paidPriceCents: null,
        buyerShippingCents: 0,
        rawPriceCents: unitCents,
        outcomes: grading.outcomes,
        assumptions: settings.assumptions,
      }),
      { kind: 'expected' },
      applyRate(unitCents, settings.gradingTargetProfitPpm, 'half-up')
    );
    if (solved.status === 'ok') return done('grading', solved.maxPaidPriceCents, null);
    if (solved.reason === 'target-out-of-reach') {
      return done(
        'grading',
        0,
        'Grading costs leave less than the target even if the card were free.'
      );
    }
    return done(
      'resale',
      resaleCeiling(unitCents, settings, settings.resaleTargetProfitPpm),
      `${solved.message || 'The grading case is incomplete.'} Valued as a raw resale instead.`
    );
  }
  const unit = resaleCeiling(unitCents, settings, settings.resaleTargetProfitPpm);
  return done(
    'resale',
    unit,
    unit === 0 ? 'Selling costs leave less than the target even if the card were free.' : null
  );
}

/**
 * The most to offer for the pile under the chosen assumptions, capped by the
 * personal ceiling and by what is left of the budget.
 */
export function maxOfferForStack(
  items: readonly ShowStackItem[],
  settings: ShowSettings,
  budgetLeftCents: Cents | null = null
): PileOffer {
  items.forEach(assertItem);
  if (budgetLeftCents != null) assertShowCents(budgetLeftCents, 'budget left');
  const ceilings: ItemCeiling[] = [];
  const undecidedItemIds: string[] = [];
  const leftOutItemIds: string[] = [];
  for (const item of items) {
    const { unitCents, basis } = lineValue(item);
    if (basis === 'undecided') undecidedItemIds.push(item.itemId);
    else if (basis === 'left-out') leftOutItemIds.push(item.itemId);
    else ceilings.push(itemCeiling(item, unitCents as Cents, settings));
  }
  const supportedCents = ceilings.reduce((sum, ceiling) => sum + ceiling.ceilingCents, 0);
  const shared = {
    mode: settings.mode,
    supportedCents,
    items: ceilings,
    undecidedItemIds,
    leftOutItemIds,
    gradingFallbackItemIds:
      settings.mode === 'grading'
        ? ceilings.filter((c) => c.valuedAs !== 'grading').map((c) => c.itemId)
        : [],
  };
  if (undecidedItemIds.length > 0) {
    return { ...shared, status: 'needs-decision', maxOfferCents: null, boundBy: null };
  }
  if (ceilings.length === 0) {
    return { ...shared, status: 'nothing-valued', maxOfferCents: null, boundBy: null };
  }
  let maxOfferCents = supportedCents;
  let boundBy: PileOffer['boundBy'] = 'value';
  if (settings.offerCeilingCents != null && settings.offerCeilingCents < maxOfferCents) {
    maxOfferCents = settings.offerCeilingCents;
    boundBy = 'offer-ceiling';
  }
  if (budgetLeftCents != null && budgetLeftCents < maxOfferCents) {
    maxOfferCents = budgetLeftCents;
    boundBy = 'budget';
  }
  return { ...shared, status: 'ok', maxOfferCents, boundBy };
}

export type WalkAwayCode =
  | 'over-budget'
  | 'unknown-undecided'
  | 'nothing-valued'
  | 'over-offer-ceiling'
  | 'over-value'
  | 'mostly-unpriced'
  | 'stale-reference'
  | 'concentrated';

/** "1 of 3 cards has no market price, so part of this pile ..." with the share stated honestly. */
function unpricedMessage(unpriced: number, copies: number): string {
  const share = unpriced >= copies ? 'all' : unpriced * 2 > copies ? 'most' : 'part';
  return `${unpriced} of ${copies} card${copies === 1 ? '' : 's'} ${unpriced === 1 ? 'has' : 'have'} no market price, so ${share} of this pile rests on your own judgement.`;
}

export interface WalkAway {
  code: WalkAwayCode;
  /** `stop`: the price breaks a limit. `caution`: the price fits but the evidence is thin. */
  severity: 'stop' | 'caution';
  message: string;
  /** How far the price is over the limit it breaks. */
  gapCents: Cents | null;
}

export interface WalkAwayInput {
  items: readonly ShowStackItem[];
  settings: ShowSettings;
  /** The seller's price for the pile: the bundle price, or the stated prices when every line has one. */
  priceCents: Cents | null;
  budgetLeftCents: Cents | null;
}

/**
 * The single most important reason not to take this deal, or `null` when
 * nothing argues against it. Checked in a fixed order: limits the price
 * breaks first, then weaknesses in the evidence.
 */
export function mainReasonToWalkAway(input: WalkAwayInput): WalkAway | null {
  const { items, settings, priceCents, budgetLeftCents } = input;
  if (priceCents != null) assertShowCents(priceCents, 'price');
  const analysis = analyzeStack(items);
  const offer = maxOfferForStack(items, settings, budgetLeftCents);

  if (priceCents != null && budgetLeftCents != null && priceCents > budgetLeftCents) {
    const gap = priceCents - budgetLeftCents;
    return {
      code: 'over-budget',
      severity: 'stop',
      gapCents: gap,
      message: `${formatCents(priceCents)} is ${formatCents(gap)} more than the ${formatCents(budgetLeftCents)} left in your budget.`,
    };
  }
  if (offer.status === 'needs-decision') {
    const n = offer.undecidedItemIds.length;
    return {
      code: 'unknown-undecided',
      severity: 'stop',
      gapCents: null,
      message:
        n === 1
          ? 'One card has no price and no decision. Value it yourself or leave it out before agreeing a price.'
          : `${n} cards have no price and no decision. Value them yourself or leave them out before agreeing a price.`,
    };
  }
  if (offer.status === 'nothing-valued') {
    return {
      code: 'nothing-valued',
      severity: 'stop',
      gapCents: null,
      message: 'No card in this pile has a value to offer against.',
    };
  }
  const max = offer.maxOfferCents as Cents;
  if (priceCents != null && priceCents > max) {
    const gap = priceCents - max;
    if (offer.boundBy === 'offer-ceiling') {
      return {
        code: 'over-offer-ceiling',
        severity: 'stop',
        gapCents: gap,
        message: `${formatCents(priceCents)} is ${formatCents(gap)} over the ${formatCents(max)} ceiling you set for one pile.`,
      };
    }
    return {
      code: 'over-value',
      severity: 'stop',
      gapCents: gap,
      message: `${formatCents(priceCents)} is ${formatCents(gap)} more than the ${formatCents(max)} these cards support for ${settings.mode}.`,
    };
  }
  if (
    analysis.unpricedCopiesBps != null &&
    analysis.unpricedCopies > 0 &&
    analysis.unpricedCopiesBps > settings.unpricedWarnBps
  ) {
    return {
      code: 'mostly-unpriced',
      severity: 'caution',
      gapCents: null,
      message: unpricedMessage(analysis.unpricedCopies, analysis.copies),
    };
  }
  const staleDriver = analysis.drivers.find(
    (driver) => items.find((item) => item.itemId === driver.itemId)?.reference.receipt?.stale
  );
  if (staleDriver) {
    return {
      code: 'stale-reference',
      severity: 'caution',
      gapCents: null,
      message: `The price for ${staleDriver.cardName} is stale, and it is one of the cards carrying this pile.`,
    };
  }
  if (
    analysis.lines > 1 &&
    analysis.topShareBps != null &&
    analysis.topShareBps > settings.concentrationWarnBps
  ) {
    const top = analysis.drivers[0];
    return {
      code: 'concentrated',
      severity: 'caution',
      gapCents: null,
      message: `${top.cardName} is ${Math.round(analysis.topShareBps / 100)}% of the value. The deal depends on that one card, so check it closely.`,
    };
  }
  return null;
}
