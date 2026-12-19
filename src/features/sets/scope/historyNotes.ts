import { BASKET_MIN_COVERAGE, type BasketHistory } from './setScope';

function day(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The coverage a basket needs before its line is drawn, as a whole percent. */
export const RULE_PCT = Math.round(BASKET_MIN_COVERAGE * 100);

/** What a basket's line covers, or why it was not drawn. `plural` when the subject is. */
export function basketNote(subject: string, basket: BasketHistory, plural = false): string {
  if (basket.basketCount === 0) return `${subject}: nothing to follow.`;
  const notDrawn = `${subject} ${plural ? 'are' : 'is'} not drawn`;
  if (!basket.meetsCoverageRule) {
    if (basket.stableCount === 0) {
      return `${notDrawn}: ${basket.observedCount} of ${basket.basketCount} slots have a price in this window, and a line needs ${RULE_PCT}%.`;
    }
    if (basket.points.length < 2) {
      return `${notDrawn}: this window holds one day of prices.`;
    }
    const share = basket.valueCoveragePct == null ? null : Math.floor(basket.valueCoveragePct);
    return `${notDrawn}: the ${basket.stableCount} slots priced since ${day(basket.startDate)} carry ${share ?? 0}% of today's value, and a line needs ${RULE_PCT}%.`;
  }
  const left = basket.excludedLateStart + basket.excludedNoHistory;
  const leftOut =
    left === 0
      ? ''
      : ` ${left} left out (${[
          basket.excludedNoHistory > 0 ? `${basket.excludedNoHistory} with no price` : null,
          basket.excludedLateStart > 0 ? `${basket.excludedLateStart} priced later` : null,
        ]
          .filter(Boolean)
          .join(', ')}).`;
  return `${subject} ${plural ? 'follow' : 'follows'} the same ${basket.stableCount} of ${basket.basketCount} slots every day since ${day(basket.startDate)}.${leftOut}`;
}

/**
 * The lines under the history chart: what each basket covers, how the cost
 * to complete relates to it, and anything the price archive could not follow.
 */
export function historyNotes(input: {
  value: BasketHistory;
  completion: BasketHistory | null;
  /** Slots, owned and missing counts of the scope as the page shows them. */
  required: number;
  owned: number;
  missing: number;
  game: 'pokemon' | 'onepiece';
}): string[] {
  const { value, completion, required, owned, missing, game } = input;
  const notes = [basketNote('Set value', value)];
  if (missing === 0) {
    notes.push('Nothing is missing under this scope, so there is no cost to complete to follow.');
  } else if (owned === 0) {
    notes.push('You own none of this scope yet, so the cost to complete is the set value line.');
  } else if (completion) {
    notes.push(basketNote("Today's missing slots", completion, true));
    if (completion.basketCount < missing) {
      notes.push(
        `The price archive knows ${completion.basketCount} of the ${missing} missing slots; the others have no history to follow.`
      );
    }
  }
  if (value.basketCount < required) {
    notes.push(
      `The price archive knows ${value.basketCount} of the ${required} slots in this scope; the others have no history to follow.`
    );
  }
  if (game === 'onepiece') {
    notes.push(
      'Each print is followed at its daily market price. Days with no price recorded keep the last one.'
    );
  }
  return notes;
}
