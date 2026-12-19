/**
 * End of the day: what was bought, what it cost and how that compares with
 * the market. Paper gains (value over cost of cards still held) are kept
 * apart from money actually earned (credit received for cards traded away,
 * less what those cards cost).
 */

import type { Cents } from '../cost';
import { budgetAfter } from './allocation';

export interface SummaryAcquiredLine {
  quantity: number;
  /** What the copies on this line cost in total. */
  costCents: Cents;
  /** Reference value of one copy when it was bought. `null`: unknown. */
  referenceUnitCents: Cents | null;
}

export interface SummaryTradedLine {
  quantity: number;
  /** Credit the seller gave for the copies on this line. */
  creditCents: Cents;
  /** What the collector had paid for one copy. `null`: not known. */
  costUnitCents: Cents | null;
}

export interface SummaryTransaction {
  transactionId: string;
  /** Undone transactions are counted and otherwise ignored. */
  undone: boolean;
  cashCents: Cents;
  tradeCreditCents: Cents;
  acquired: SummaryAcquiredLine[];
  tradedAway: SummaryTradedLine[];
}

export interface DaySummary {
  transactions: number;
  undoneTransactions: number;
  declinedOffers: number;
  cardsAcquired: number;
  cashSpentCents: Cents;
  /** Credit received for cards traded away. */
  tradeCreditCents: Cents;
  cardsTradedAway: number;
  budgetCents: Cents;
  budgetLeftCents: Cents;
  overBudgetCents: Cents;
  market: {
    /** Copies bought that had a reference value. */
    comparableCopies: number;
    comparableCostCents: Cents;
    comparableReferenceCents: Cents;
    /** Copies bought with no reference value. They are in no gain figure. */
    unpricedCopies: number;
    unpricedCostCents: Cents;
  };
  /** Reference value over cost for the comparable copies. Not money: nothing was sold. `null`: nothing comparable. */
  paperGainCents: Cents | null;
  /** Money actually earned: trade credit less the known cost of the cards traded. `null`: no trade with a known cost. */
  realized: {
    proceedsCents: Cents;
    basisCents: Cents;
    earnedCents: Cents | null;
    /** Traded copies whose cost is unknown. Their credit is in no earned figure. */
    unknownCostCopies: number;
    unknownCostCreditCents: Cents;
  };
}

export function summarizeDay(input: {
  budgetCents: Cents;
  transactions: readonly SummaryTransaction[];
  declinedOffers: number;
}): DaySummary {
  const live = input.transactions.filter((transaction) => !transaction.undone);
  let cardsAcquired = 0;
  let cashSpentCents = 0;
  let tradeCreditCents = 0;
  let cardsTradedAway = 0;
  const market = {
    comparableCopies: 0,
    comparableCostCents: 0,
    comparableReferenceCents: 0,
    unpricedCopies: 0,
    unpricedCostCents: 0,
  };
  const realized = {
    proceedsCents: 0,
    basisCents: 0,
    earnedCents: null as Cents | null,
    unknownCostCopies: 0,
    unknownCostCreditCents: 0,
  };
  let knownCostTrades = 0;
  for (const transaction of live) {
    cashSpentCents += transaction.cashCents;
    tradeCreditCents += transaction.tradeCreditCents;
    for (const line of transaction.acquired) {
      cardsAcquired += line.quantity;
      if (line.referenceUnitCents == null) {
        market.unpricedCopies += line.quantity;
        market.unpricedCostCents += line.costCents;
      } else {
        market.comparableCopies += line.quantity;
        market.comparableCostCents += line.costCents;
        market.comparableReferenceCents += line.referenceUnitCents * line.quantity;
      }
    }
    for (const line of transaction.tradedAway) {
      cardsTradedAway += line.quantity;
      if (line.costUnitCents == null) {
        realized.unknownCostCopies += line.quantity;
        realized.unknownCostCreditCents += line.creditCents;
      } else {
        knownCostTrades += 1;
        realized.proceedsCents += line.creditCents;
        realized.basisCents += line.costUnitCents * line.quantity;
      }
    }
  }
  if (knownCostTrades > 0) realized.earnedCents = realized.proceedsCents - realized.basisCents;
  const budget = budgetAfter(input.budgetCents, cashSpentCents);
  return {
    transactions: live.length,
    undoneTransactions: input.transactions.length - live.length,
    declinedOffers: input.declinedOffers,
    cardsAcquired,
    cashSpentCents,
    tradeCreditCents,
    cardsTradedAway,
    budgetCents: budget.budgetCents,
    budgetLeftCents: budget.leftCents,
    overBudgetCents: budget.overCents,
    market,
    paperGainCents:
      market.comparableCopies > 0
        ? market.comparableReferenceCents - market.comparableCostCents
        : null,
    realized,
  };
}
