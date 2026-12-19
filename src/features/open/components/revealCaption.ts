import type { PullCard } from '../types';
import { OP_RARITY_LABELS } from './opRarityStyles';
import { formatCurrency } from '../../../utils/cardDisplay';

/** What a face-up card says, in words, for its caption and its accessible name. */
export function revealCaption(card: PullCard): { rarity: string; price: string } {
  const price = card.marketPrice != null && card.marketPrice > 0 ? card.marketPrice : null;
  return {
    rarity: OP_RARITY_LABELS[card.rarity] ?? card.rarity,
    price: price != null ? formatCurrency(price) : 'No price',
  };
}
