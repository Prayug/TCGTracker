import type { ArtworkSource } from '../../../components/exchange/Artwork';
import { cardPath } from '../../../components/exchange/paths';
import { cardWishlistService, type WishlistItem } from '../../../services/cardWishlistService';
import type { PokemonCard } from '../../../types/pokemon';
import type { MoneyFlowMember, MoneyFlowPayload } from '../../../services/moneyFlowApi';
import { toVariantKey } from '../../../utils/topMovers';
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

/** The catalog price key of a raw row's finish ("1stEditionHolofoil"); null for PSA 10 or when unnamed. */
export function finishKeyOf(row: MoneyFlowMember): string | null {
  const variant = row.finish === 'raw' ? row.variant?.trim() : '';
  return variant ? toVariantKey(variant) : null;
}

/** The exact print in words: "1st Edition Holofoil · Raw", "PSA 10". */
export function finishText(row: MoneyFlowMember): string {
  if (row.finish === 'psa10') return 'PSA 10';
  const variant = row.variant?.trim();
  return variant ? `${variant} · Raw` : 'Raw';
}

/** Card research opened on the row's own finish when it is known. */
export function researchPath(row: MoneyFlowMember & { cardId: string }): string {
  const finish = finishKeyOf(row);
  return finish
    ? `${cardPath(row.cardId)}?finish=${encodeURIComponent(finish)}`
    : cardPath(row.cardId);
}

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

/** What a target action left on the wishlist. */
export interface TargetOutcome {
  /** `set`: this row's start price is now the target; `kept`: the want already had one. */
  kind: 'set' | 'kept';
  /** The target now on the want, in minor units of `currency`; null when it has none. */
  cents: number | null;
  currency: 'USD' | 'JPY';
}

/** A wishlist target can be set from this row: a rise on a raw print with a card id. */
export function canTarget(row: MoneyFlowMember): row is MoneyFlowMember & { cardId: string } {
  // The wishlist holds raw wants by finish and condition; a PSA 10 price is no target for them.
  return Boolean(row.cardId) && row.finish === 'raw' && row.moveCents > 0;
}

function targetCentsOf(item: WishlistItem): number | null {
  if (item.targetCents != null) return item.targetCents > 0 ? item.targetCents : null;
  return item.targetPrice != null && item.targetPrice > 0
    ? Math.round(item.targetPrice * 100)
    : null;
}

/**
 * Put this exact print (card and raw finish) on the wishlist with its
 * start-of-window price as the target. An open want for the same print keeps a
 * target it already has; a want for another finish is never touched.
 */
export function addTarget(
  row: MoneyFlowMember,
  game: 'pokemon' | 'onepiece'
): TargetOutcome | null {
  if (!canTarget(row)) return null;
  const finish = finishKeyOf(row);
  const same = (item: WishlistItem) =>
    item.card.id === row.cardId &&
    !item.acquired &&
    (item.finish?.trim() || '').toLowerCase() === (finish ?? '').toLowerCase();
  const existing = cardWishlistService.getItems(game).find(same);
  if (existing) {
    const held = targetCentsOf(existing);
    if (held != null) {
      return { kind: 'kept', cents: held, currency: existing.targetCurrency ?? 'USD' };
    }
    cardWishlistService.update(
      existing.id,
      { targetCents: row.previousCents, targetCurrency: 'USD' },
      game
    );
    return { kind: 'set', cents: row.previousCents, currency: 'USD' };
  }
  const card = {
    id: row.cardId,
    name: row.name,
    set: { id: row.setId ?? '', name: row.setName ?? '' },
  } as PokemonCard;
  cardWishlistService.add(card, {
    targetCents: row.previousCents,
    targetCurrency: 'USD',
    game,
    finish,
    origin: { kind: 'market', label: 'Market overview' },
    priceWhenAddedCents: row.currentCents,
  });
  return { kind: 'set', cents: row.previousCents, currency: 'USD' };
}
