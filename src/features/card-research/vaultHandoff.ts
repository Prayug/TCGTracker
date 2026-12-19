import type { PokemonCard } from '../../types/pokemon';
import type { AnyCard } from './useCardResearch';

/**
 * The card handed to the add-to-vault flow names the exact print on screen:
 * `preferredVariant` is the selected finish's variant key and `marketPrice`
 * that finish's headline value in dollars (absent when unknown), so the dialog
 * and the holding use the finish the collector chose, not the record's default.
 */
export function toVaultCard(
  card: AnyCard,
  finish: string | null = null,
  value: number | null = null
): PokemonCard {
  if ('tcgplayer' in card || ('set' in card && 'releaseDate' in (card.set ?? {}))) {
    const pokemon = card as PokemonCard;
    if (!finish) return pokemon;
    return { ...pokemon, preferredVariant: finish, marketPrice: value ?? undefined };
  }
  return {
    id: card.id,
    name: card.name,
    images: card.images,
    set: { id: card.set.id, name: card.set.name, releaseDate: '', total: 0 },
    number: card.number,
    rarity: card.rarity,
    marketPrice: card.marketPrice,
  };
}
