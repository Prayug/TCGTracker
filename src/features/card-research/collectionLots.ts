import type { VaultLot } from '@tcgtracker/shared';
import { money } from '../../components/exchange/rangeMath';

export interface LotLine {
  lotId: string;
  quantity: number;
  /** "PSA 10 holder" or the condition as recorded. */
  holding: string;
  /** The lot's finish, or null when the catalog card has one. */
  variant: string | null;
  sameFinish: boolean;
  /** "$120.00 each", "Cost unknown", "$40.00 each, unverified". */
  cost: string;
  acquiredAt: string | null;
}

const CONDITION_WORDS: Record<string, string> = {
  raw: 'Raw',
  'near-mint': 'Near Mint',
  'lightly-played': 'Lightly played',
  'moderately-played': 'Moderately played',
  'heavily-played': 'Heavily played',
  damaged: 'Damaged',
};

/** Held lots of exactly this card, this finish first, newest first within each. */
export function lotsForPrint(
  lots: VaultLot[],
  cardId: string,
  finishKey: string | null
): LotLine[] {
  const same = (l: VaultLot) => finishKey == null || l.variant == null || l.variant === finishKey;
  return lots
    .filter((l) => l.cardId === cardId && !l.deletedAt && l.quantity > 0)
    .sort(
      (a, b) =>
        Number(same(b)) - Number(same(a)) ||
        (b.acquiredAt ?? b.createdAt).localeCompare(a.acquiredAt ?? a.createdAt)
    )
    .map((l) => ({
      lotId: l.lotId,
      quantity: l.quantity,
      holding: l.grade
        ? `${l.grade.company.toUpperCase()} ${l.grade.grade} holder`
        : (CONDITION_WORDS[l.condition] ?? l.condition),
      variant: l.variant,
      sameFinish: same(l),
      cost:
        l.cost.state === 'known'
          ? `${money(l.cost.unitCents)} each`
          : l.cost.state === 'legacy_unverified'
            ? `${money(l.cost.unitCents)} each, unverified`
            : 'Cost unknown',
      acquiredAt: l.acquiredAt,
    }));
}

/**
 * What the collector paid for a raw copy of this finish, from the newest lot
 * with a known cost. Unknown and unverified costs are never used as "paid".
 */
export function latestPaidCents(
  lots: VaultLot[],
  cardId: string,
  finishKey: string | null
): number | null {
  const known = lots
    .filter(
      (l) =>
        l.cardId === cardId &&
        !l.deletedAt &&
        l.quantity > 0 &&
        !l.grade &&
        (finishKey == null || l.variant == null || l.variant === finishKey) &&
        l.cost.state === 'known'
    )
    .sort((a, b) => (b.acquiredAt ?? b.createdAt).localeCompare(a.acquiredAt ?? a.createdAt));
  const lot = known[0];
  return lot && lot.cost.state === 'known' ? lot.cost.unitCents : null;
}
