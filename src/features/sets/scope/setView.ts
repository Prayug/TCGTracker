import { pricing } from '@tcgtracker/shared';
import type { OnePieceCard } from '../../../types/onepiece';
import type { SetTrackerCard } from '../../../services/setTrackerService';
import {
  finishLabel,
  hasCatalogSlots,
  isVariantPrint,
  slotsFromCatalogCards,
  slotsFromPrints,
  type ScopeSlot,
  type SlotStatus,
} from './setScope';

/** A slot with the card to draw for it. */
export interface SetSlotView {
  slot: ScopeSlot;
  card: SetTrackerCard;
  /** What sets this slot apart from the numbered card: "Reverse holo", "Parallel", a finish. */
  tag: string | null;
  /** Finish to record when a copy is added from this slot. */
  variantKey: string | null;
}

export interface SetSlotViews {
  views: SetSlotView[];
  /** 'prices' when an older API sent no slot list and reverse slots are only the priced ones. */
  basis: 'catalog' | 'prices';
}

export function buildPokemonSlotViews(cards: SetTrackerCard[]): SetSlotViews {
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const finishBySlot = new Map<string, NonNullable<SetTrackerCard['finishes']>[number]>();
  for (const card of cards) for (const f of card.finishes ?? []) finishBySlot.set(f.slotId, f);

  const views = slotsFromCatalogCards(cards).map((slot): SetSlotView => {
    const finish = finishBySlot.get(slot.slotId);
    const label = finish?.label ?? finishLabel(slot.finish);
    return {
      slot,
      card: cardById.get(slot.cardId)!,
      tag:
        slot.role === 'primary'
          ? null
          : (label ?? (slot.role === 'reverse' ? 'Reverse holo' : 'Other finish')),
      variantKey:
        finish?.catalogKey ??
        (slot.role === 'reverse' ? 'reverseHolofoil' : (finish?.finish ?? null)),
    };
  });
  return { views, basis: hasCatalogSlots(cards) ? 'catalog' : 'prices' };
}

/** A print is a variant when its image id or name marks it apart from the plain number. */
export function isOnePieceVariant(
  card: Pick<OnePieceCard, 'number' | 'cardImageId' | 'name'>
): boolean {
  return isVariantPrint({ number: card.number, imageId: card.cardImageId, name: card.name });
}

function onePieceTag(card: OnePieceCard): string {
  const named = [...(card.name || '').matchAll(/\(([^)]+)\)/g)]
    .map((m) => m[1])
    .filter((t) => !/^\d+$/.test(t));
  return named.length > 0 ? named[named.length - 1] : 'Parallel';
}

export function buildOnePieceSlotViews(cards: OnePieceCard[]): SetSlotViews {
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const slots = slotsFromPrints(
    cards.map((c) => ({
      id: c.id,
      number: c.number,
      rarity: c.rarity ?? null,
      price: c.marketPrice,
      variant: isOnePieceVariant(c),
      sortKey: c.cardImageId || c.id,
    }))
  );
  const views = slots.map((slot): SetSlotView => {
    const card = cardById.get(slot.cardId)!;
    return {
      slot,
      card: card as unknown as SetTrackerCard,
      tag: slot.role === 'parallel' ? onePieceTag(card) : null,
      variantKey: null,
    };
  });

  // Parallels of one number the catalog names alike ("(Parallel)" three times)
  // are told apart by their print code, so a list or export never shows the
  // same line three times at three prices.
  const sameTag = new Map<string, number>();
  const tagKey = (v: SetSlotView) => `${v.slot.pocket}|${v.tag}`;
  for (const v of views) if (v.tag) sameTag.set(tagKey(v), (sameTag.get(tagKey(v)) ?? 0) + 1);
  for (const v of views) {
    if (!v.tag || (sameTag.get(tagKey(v)) ?? 0) < 2) continue;
    const card = cardById.get(v.slot.cardId)!;
    const code = card.cardImageId || card.id;
    const print = code.startsWith(card.number)
      ? code.slice(card.number.length).replace(/^[_\-\s]+/, '')
      : code;
    if (print) v.tag = `${v.tag} ${print}`;
  }
  return { views, basis: 'catalog' };
}

/** Wishlist key for a slot: the card id for a numbered card, the slot id for its other finishes. */
export function wishKey(slot: ScopeSlot): string {
  return slot.role === 'primary' ? slot.cardId : slot.slotId;
}

/**
 * A slot's name for lists: the card name plus what sets the print apart,
 * without saying it twice ("Kuma (Parallel)" with tag "Parallel p1" reads
 * "Kuma (Parallel p1)", never "Kuma (Parallel) (Parallel p1)").
 */
export function slotDisplayName(view: Pick<SetSlotView, 'card' | 'tag'>): string {
  const name = view.card.name;
  const tag = view.tag;
  if (!tag) return name;
  const trailing = /\s*\(([^)]+)\)\s*$/.exec(name);
  if (trailing && tag.toLowerCase().startsWith(trailing[1].toLowerCase())) {
    return `${name.slice(0, trailing.index)} (${tag})`;
  }
  if (name.toLowerCase().includes(tag.toLowerCase())) return name;
  return `${name} (${tag})`;
}

/**
 * The feed behind every priced slot of a scope, as receipts name it ("TCGplayer
 * daily export"), or null when the priced slots carry more than one feed or a
 * price arrived with no quote behind it. Unpriced slots do not count.
 */
export function scopePriceSource(
  statuses: readonly SlotStatus[],
  viewBySlot: ReadonlyMap<string, SetSlotView>
): string | null {
  let feed: string | null = null;
  for (const status of statuses) {
    if (status.slot.priceCents == null) continue;
    const view = viewBySlot.get(status.slot.slotId);
    const quoteFeed =
      view?.card.finishes?.find((f) => f.slotId === status.slot.slotId)?.quote?.feed ?? null;
    if (!quoteFeed || (feed != null && feed !== quoteFeed)) return null;
    feed = quoteFeed;
  }
  return feed == null ? null : pricing.feedLabel(feed);
}
