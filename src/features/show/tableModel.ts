import { show } from '@tcgtracker/shared';
import type { OutboxEntry } from './outbox';

type BudgetFigures = ReturnType<typeof show.budgetAfter>;

/**
 * What the table looks like once purchases are taken into account, including
 * one that is still waiting in the outbox for a signal. Pure, so the page and
 * the tests read the same answer.
 */

/** Offers this device has decided to buy that the server has not confirmed yet. */
export function queuedPurchaseIds(entries: readonly OutboxEntry[]): Set<string> {
  const ids = new Set<string>();
  for (const entry of entries) if (entry.op.kind === 'accept') ids.add(entry.op.offerId);
  return ids;
}

/** Offers that took cards off the table: bought, or bought and waiting to be recorded. */
export function buyingOffers(
  offers: readonly show.ShowOffer[],
  queued: ReadonlySet<string>
): show.ShowOffer[] {
  return offers.filter((offer) => offer.status === 'accepted' || queued.has(offer.offerId));
}

/**
 * The cards still in front of the collector. A card that was bought leaves the
 * pile, so it can neither be counted in the next maximum offer nor bought a
 * second time; undoing the purchase puts it back.
 */
export function stillOnTable<T extends { itemId: string }>(
  stack: readonly T[],
  offers: readonly show.ShowOffer[],
  queued: ReadonlySet<string>
): T[] {
  const gone = new Set<string>();
  for (const offer of buyingOffers(offers, queued))
    for (const line of offer.lines) gone.add(line.itemId);
  return stack.filter((item) => !gone.has(item.itemId));
}

/** Purchases waiting in the outbox, as the collector would describe them. */
export function waitingPurchases(
  offers: readonly show.ShowOffer[],
  queued: ReadonlySet<string>
): Array<{ offerId: string; copies: number; cashCents: number; tradeCreditCents: number }> {
  return offers
    .filter((offer) => offer.status !== 'accepted' && queued.has(offer.offerId))
    .map((offer) => ({
      offerId: offer.offerId,
      copies: offer.lines.reduce((sum, line) => sum + line.quantity, 0),
      cashCents: offer.cashCents,
      tradeCreditCents: offer.tradeCreditCents,
    }));
}

/**
 * The budget as it will stand once the waiting purchases are recorded, so a
 * purchase made with no signal still counts against the next pile.
 */
export function budgetWithWaiting(budget: BudgetFigures, waitingCashCents: number): BudgetFigures {
  return show.budgetAfter(budget.budgetCents, budget.spentCents + waitingCashCents);
}
