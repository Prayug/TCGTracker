import type { ArtworkSource } from '../../../components/exchange/Artwork';
import { cardWishlistService } from '../../../services/cardWishlistService';
import type { PokemonCard } from '../../../types/pokemon';
import type { MoneyFlowMember, MoneyFlowPayload } from '../../../services/moneyFlowApi';
import type { Scope } from './overview';

export type ImageIndex = Map<string, { small: string | null; large: string | null }>;

/** Card art the payload carries (ranked tapes and segment faces), by card id. */
export function imageIndex(data: MoneyFlowPayload): ImageIndex {
  const index: ImageIndex = new Map();
  const add = (id: string | null, small: string | null, large: string | null) => {
    if (id && (small || large) && !index.has(id)) index.set(id, { small, large });
  };
  for (const r of [...data.topGainers, ...data.topLosers])
    add(r.cardId, r.imageSmall, r.imageLarge);
  for (const c of [...data.eraFinishes, ...data.specials]) {
    for (const e of c.exemplars) add(e.cardId, e.imageSmall, e.imageLarge);
  }
  return index;
}

export function artOf(row: MoneyFlowMember, images: ImageIndex): ArtworkSource {
  const img = row.cardId ? images.get(row.cardId) : undefined;
  const number = row.cardId?.split('-').pop();
  return {
    id: row.cardId ?? undefined,
    name: row.name,
    images: img
      ? { small: img.small ?? undefined, large: img.large ?? img.small ?? undefined }
      : undefined,
    number,
    set: { id: row.setId ?? undefined, name: row.setName ?? undefined },
  };
}

export const finishText = (row: MoneyFlowMember) => (row.finish === 'psa10' ? 'PSA 10' : 'Raw');

export const SCOPE_COPY: Record<Scope, string> = {
  all: 'All tracked',
  holdings: 'My cards',
  wishlist: 'Wishlist',
  missing: 'Missing from my sets',
};

/** Each scope inside a sentence: "117 prints missing from your sets". */
export const SCOPE_PRINTS: Record<Scope, string> = {
  all: 'tracked prints',
  holdings: 'prints in your collection',
  wishlist: 'prints on your wishlist',
  missing: 'prints missing from your sets',
};

/** The same choices in a word, for the phone control. */
export const SCOPE_SHORT: Record<Scope, string> = {
  all: 'All',
  holdings: 'Mine',
  wishlist: 'Wishlist',
  missing: 'Missing',
};

/** Add the card to the wishlist with a target; an existing want keeps its own target. */
export function addTarget(row: MoneyFlowMember, game: 'pokemon' | 'onepiece'): void {
  if (!row.cardId) return;
  const card = {
    id: row.cardId,
    name: row.name,
    set: { id: row.setId ?? '', name: row.setName ?? '' },
  } as PokemonCard;
  const existing = cardWishlistService.getItem(row.cardId, game);
  if (existing) {
    if (existing.targetPrice == null) {
      cardWishlistService.update(existing.id, { targetPrice: row.previousCents / 100 }, game);
    }
    return;
  }
  cardWishlistService.add(card, { targetPrice: row.previousCents / 100, game });
}
