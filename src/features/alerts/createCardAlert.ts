import {
  alertServiceFrontend,
  type AlertGame,
  type AlertRuleInput,
  type PriceAlert,
} from '../../services/alertService';

/** Dispatched after an alert is created here; the bell refreshes its watching list. */
export const ALERTS_CHANGED_EVENT = 'tcg:alerts-changed';

export interface CardAlertTarget {
  id: string;
  name: string;
  game: AlertGame;
  /** Variant key of the exact print on screen; null or omitted for the default finish. */
  finish?: string | null;
}

/**
 * Creates a price alert on one exact print. Returns the stored alert: an
 * identical rule is reused, and resumed if it had been paused.
 */
export async function createCardAlert(
  card: CardAlertTarget,
  rule: Pick<AlertRuleInput, 'kind' | 'thresholdCents' | 'thresholdPpm' | 'direction'>
): Promise<{ alert: PriceAlert; created: boolean; resumed: boolean }> {
  const result = await alertServiceFrontend.createRule({
    cardId: card.id,
    cardName: card.name,
    game: card.game,
    finish: card.finish ?? null,
    ...rule,
  });
  window.dispatchEvent(new CustomEvent(ALERTS_CHANGED_EVENT));
  return result;
}
