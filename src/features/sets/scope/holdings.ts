import { pricing } from '@tcgtracker/shared';
import type { VaultCard } from '../../../types/pokemon';
import { normalizeCardNumber, normalizeName } from '../../../utils/vaultOwnership';
import { normalizeFinishKey, type ScopeLot, type ScopeSlot } from './setScope';

export interface CatalogIdentity {
  id: string;
  number?: string | null;
}

export interface SetIdentity {
  id: string;
  name: string;
}

/** The finish a vault copy was recorded in, when the entry says. */
export function lotFinish(card: {
  preferredVariant?: string | null;
  name?: string | null;
}): string | null {
  const explicit = normalizeFinishKey(card.preferredVariant);
  if (explicit) return explicit;
  // Imports often carry the finish in the name: "Hoppip (Reverse Holofoil)".
  return /reverse[\s-]*holo/i.test(card.name || '') ? 'reverseholofoil' : null;
}

/**
 * Vault entries that are copies of this set's cards, as lots. An entry is
 * matched by catalog id first; otherwise by set and card number, and then to
 * the number's base print (`primaryIds`) so a copy known only by its number
 * lands in one pocket, never in every print that shares the number.
 */
export function lotsFromVault(
  entries: VaultCard[],
  cards: CatalogIdentity[],
  set: SetIdentity,
  primaryIds?: ReadonlySet<string>
): ScopeLot[] {
  const ids = new Set<string>();
  const byNumber = new Map<string, string>();
  for (const card of cards) {
    ids.add(card.id);
    const num = normalizeCardNumber(card.number);
    if (!num) continue;
    const current = byNumber.get(num);
    if (current === undefined || (primaryIds?.has(card.id) && !primaryIds.has(current))) {
      byNumber.set(num, card.id);
    }
  }

  const setId = set.id.toLowerCase();
  const setName = normalizeName(set.name);
  const lots: ScopeLot[] = [];
  for (const entry of entries) {
    const card = entry.card;
    if (!card) continue;
    let cardId: string | undefined = card.id && ids.has(card.id) ? card.id : undefined;
    if (!cardId) {
      const sameSet =
        (card.set?.id || '').toLowerCase() === setId ||
        (setName !== '' &&
          (normalizeName(card.set?.name) === setName ||
            normalizeName((card.set?.id || '').replace(/-/g, ' ')) === setName));
      const num = normalizeCardNumber(card.number);
      if (sameSet && num) cardId = byNumber.get(num);
    }
    if (!cardId) continue;
    lots.push({
      cardId,
      finish: lotFinish(card),
      quantity: entry.quantity == null ? 1 : entry.quantity,
      acquiredOn: entry.purchaseDate || null,
    });
  }
  return lots;
}

/** Edition and finish of a finish key: "holofoil" and "unlimitedHolofoil" are one print. */
function printOf(finish: string): string {
  const { edition, finish: kind } = pricing.parseVariantKey(finish);
  return `${edition}|${kind}`;
}

/**
 * A copy recorded under another spelling of one of its card's prints
 * ("unlimitedHolofoil" for the "holofoil" slot, "1stEditionNormal" for
 * "1stEdition") is that print, as the checklist folds such spellings into
 * one slot. Otherwise it would fall back to the card's standard print and
 * fill a slot the collector does not have.
 */
export function foldLotFinishes(lots: ScopeLot[], slots: readonly ScopeSlot[]): ScopeLot[] {
  const finishesByCard = new Map<string, string[]>();
  for (const slot of slots) {
    if (!slot.finish) continue;
    const list = finishesByCard.get(slot.cardId);
    if (list) list.push(slot.finish);
    else finishesByCard.set(slot.cardId, [slot.finish]);
  }
  return lots.map((lot) => {
    const finish = normalizeFinishKey(lot.finish);
    const finishes = finish ? finishesByCard.get(lot.cardId) : undefined;
    if (!finish || !finishes || finishes.includes(finish)) return lot;
    const print = printOf(finish);
    const same = finishes.filter((f) => printOf(f) === print);
    return same.length === 1 ? { ...lot, finish: same[0] } : lot;
  });
}
