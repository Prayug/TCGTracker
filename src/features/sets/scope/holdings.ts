import type { VaultCard } from '../../../types/pokemon';
import { normalizeCardNumber, normalizeName } from '../../../utils/vaultOwnership';
import { normalizeFinishKey, type ScopeLot } from './setScope';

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
