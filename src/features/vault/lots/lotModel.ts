/**
 * Display model for the lot ledger. Lots stay separate records; they are
 * grouped by print (game, card, finish) for display only.
 */
import { activeSales, summarizeVaultLots } from '@tcgtracker/shared';
import type { CostBasis, VaultLot, VaultQuote, VaultStats } from '@tcgtracker/shared';
import { getCardQuote, type AnyCard } from '../../../utils/cardPrice';
import { centsText } from './csv';

export interface PrintGroup {
  key: string;
  cardId: string;
  cardName: string;
  variant: string | null;
  game: VaultLot['game'];
  card: Record<string, unknown> | null;
  /** Open lots first (oldest acquisition first), then fully sold lots. */
  lots: VaultLot[];
  copies: number;
  soldCopies: number;
  /** Quote of the first open lot that has one (display only). */
  quote: VaultQuote | null;
  /** Market value of the held copies that have a quote; `null` when none has. */
  valueCents: number | null;
  quotedCopies: number;
}

export function printKey(lot: Pick<VaultLot, 'game' | 'cardId' | 'variant'>): string {
  return `${lot.game}|${lot.cardId}|${lot.variant ?? ''}`;
}

const acquiredOrder = (a: VaultLot, b: VaultLot) =>
  (a.acquiredAt ?? a.createdAt).localeCompare(b.acquiredAt ?? b.createdAt) ||
  a.lotId.localeCompare(b.lotId);

/**
 * Condition words that name a played or damaged copy, letters only, as the
 * server's `rawConditionOf` reads them; any other text is a Near Mint copy.
 */
const NOT_NEAR_MINT = new Set([
  'lightlyplayed',
  'lp',
  'moderatelyplayed',
  'mp',
  'heavilyplayed',
  'hp',
  'damaged',
  'dmg',
]);

/**
 * Whether a raw Near Mint market price may mark this lot. Like the server's
 * marks, a slab is never marked at the raw price and a played copy never at
 * the Near Mint price; the client has neither figure, so those stay unquoted.
 * Condition text is read as the server reads it (NM, Near Mint and raw are
 * the same copy), so a lot written over the API is marked on both or neither.
 */
export function markableLot(lot: Pick<VaultLot, 'deletedAt' | 'grade' | 'condition'>): boolean {
  if (lot.deletedAt !== null || lot.grade !== null) return false;
  // String(): a record from older storage may carry no condition; it must not throw here.
  return !NOT_NEAR_MINT.has(
    String(lot.condition)
      .toLowerCase()
      .replace(/[^a-z]/g, '')
  );
}

/**
 * The quote a lot's catalog snapshot gives it: the exact finish the lot
 * records, read through the shared quote reader. `null` when the snapshot
 * carries no price for that finish: unknown, never $0. Slabs and played
 * copies are unquoted (see `markableLot`). Live quotes come first; see
 * `quoteReader` in ./serverQuotes.
 */
export function lotQuote(lot: VaultLot): VaultQuote | null {
  if (!lot.card || typeof lot.card !== 'object') return null;
  if (!markableLot(lot)) return null;
  try {
    const q = getCardQuote(lot.card as unknown as AnyCard, lot.variant);
    if (q.cents === null || q.cents <= 0) return null;
    if (lot.variant && q.finish && q.finishDefaulted) return null;
    const finish = q.basis?.finish ? ` ${q.basis.finish}` : '';
    return {
      unitCents: q.cents,
      source: `${q.basis?.marketplace ?? 'market'}${finish}`.trim(),
      asOf: q.basis?.day ?? null,
    };
  } catch {
    return null;
  }
}

export function groupLotsByPrint(
  lots: readonly VaultLot[],
  quoteFor: (lot: VaultLot) => VaultQuote | null = lotQuote
): PrintGroup[] {
  const groups = new Map<string, PrintGroup>();
  for (const lot of lots) {
    if (lot.deletedAt !== null) continue;
    const sold = activeSales(lot).reduce((n, s) => n + s.quantity, 0);
    if (lot.quantity === 0 && sold === 0) continue;
    const key = printKey(lot);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        cardId: lot.cardId,
        cardName: lot.cardName,
        variant: lot.variant,
        game: lot.game,
        card: lot.card,
        lots: [],
        copies: 0,
        soldCopies: 0,
        quote: null,
        valueCents: null,
        quotedCopies: 0,
      };
      groups.set(key, group);
    }
    group.lots.push(lot);
    group.copies += lot.quantity;
    group.soldCopies += sold;
    if (!group.card && lot.card) group.card = lot.card;
  }
  for (const group of groups.values()) {
    group.lots.sort(
      (a, b) => Number(b.quantity > 0) - Number(a.quantity > 0) || acquiredOrder(a, b)
    );
    for (const lot of group.lots) {
      if (lot.quantity === 0) continue;
      const quote = quoteFor(lot);
      if (!quote) continue;
      group.quote ??= quote;
      group.quotedCopies += lot.quantity;
      group.valueCents = (group.valueCents ?? 0) + quote.unitCents * lot.quantity;
    }
  }
  return [...groups.values()];
}

export type LedgerSort = 'name' | 'value' | 'recent';

export function sortGroups(groups: PrintGroup[], sort: LedgerSort): PrintGroup[] {
  const value = (g: PrintGroup) => g.valueCents ?? -1;
  const recent = (g: PrintGroup) =>
    g.lots.reduce(
      (m, l) => ((l.acquiredAt ?? l.createdAt) > m ? (l.acquiredAt ?? l.createdAt) : m),
      ''
    );
  return groups.slice().sort((a, b) => {
    if (sort === 'value') return value(b) - value(a) || a.cardName.localeCompare(b.cardName);
    if (sort === 'recent')
      return recent(b).localeCompare(recent(a)) || a.cardName.localeCompare(b.cardName);
    return a.cardName.localeCompare(b.cardName) || a.key.localeCompare(b.key);
  });
}

export function filterGroups(groups: PrintGroup[], query: string): PrintGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups.filter((g) => {
    const set = setNameOf(g.card);
    return (
      g.cardName.toLowerCase().includes(q) ||
      g.cardId.toLowerCase().includes(q) ||
      set.toLowerCase().includes(q) ||
      g.lots.some((l) => (l.notes ?? '').toLowerCase().includes(q))
    );
  });
}

export function setNameOf(card: Record<string, unknown> | null): string {
  const set = (card?.set ?? null) as { name?: unknown } | null;
  return typeof set?.name === 'string' ? set.name : '';
}

export function numberOf(card: Record<string, unknown> | null): string {
  return typeof card?.number === 'string' ? card.number : '';
}

/** "$1,240.10" from integer cents, exact. */
export function money(cents: number): string {
  const [whole, part] = centsText(cents).split('.');
  return `$${Number(whole).toLocaleString('en-US')}.${part}`;
}

export function signedMoney(cents: number): string {
  return cents === 0 ? money(0) : `${cents > 0 ? '+' : '−'}${money(Math.abs(cents))}`;
}

/** The cost of a lot in words: a confirmed $0 says why, unknown never reads as $0. */
export function costLabel(cost: CostBasis, acquisition: VaultLot['acquisition']): string {
  if (cost.state === 'unknown') return 'Cost not recorded';
  if (cost.state === 'legacy_unverified') return `${money(cost.unitCents)} each, unverified`;
  if (cost.unitCents === 0) {
    if (acquisition === 'gift') return '$0.00, a gift';
    if (acquisition === 'pull') return '$0.00, pulled';
    if (acquisition === 'trade') return '$0.00, traded for';
    return '$0.00, confirmed';
  }
  return `${money(cost.unitCents)} each`;
}

export const CONDITION_NAME: Record<string, string> = {
  raw: 'Raw',
  'near-mint': 'Near Mint',
  'lightly-played': 'Lightly Played',
  'moderately-played': 'Moderately Played',
  'heavily-played': 'Heavily Played',
  damaged: 'Damaged',
};

export function conditionName(condition: string): string {
  return CONDITION_NAME[condition] ?? condition;
}

/** "Holofoil" from "holofoil", "Reverse Holofoil" from "reverseHolofoil". */
export function finishName(variant: string | null): string {
  if (!variant) return '';
  const spaced = variant.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^1st/, '1st');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Totals for the ledger header: the shared summary, so unknown cost is never
 * valued at market. Pass the same `quoteFor` the rows, shelf and insurance
 * inventory use so every figure agrees.
 */
export function ledgerStats(
  lots: readonly VaultLot[],
  quoteFor: (lot: VaultLot) => VaultQuote | null = lotQuote
): VaultStats {
  return summarizeVaultLots(
    lots.filter((l) => l.deletedAt === null),
    quoteFor
  );
}
