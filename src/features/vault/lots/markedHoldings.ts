import type { VaultLot, VaultQuote } from '@tcgtracker/shared';
import type { VaultCard } from '../../../types/pokemon';
import { withDisplayMark } from '../../../utils/vaultCost';

/**
 * The Vault page's holdings (one legacy entry per lot) valued with the marks
 * every other vault figure uses: `quoteFor` is the ledger's reader (see
 * `useLotQuotes`), so Holdings, By set and Portfolio agree with the ledger,
 * the shelf and the insurance inventory. A lot without a quote stays
 * unpriced (never $0 value); an entry with no lot behind it is left as read.
 */
export function markHoldings(
  cards: VaultCard[],
  lots: readonly VaultLot[],
  quoteFor: (lot: VaultLot) => VaultQuote | null
): VaultCard[] {
  const byId = new Map(lots.map((l) => [l.lotId, l]));
  return cards.map((vc) => {
    const lot = byId.get(vc.id);
    if (!lot) return vc;
    const quote = quoteFor(lot);
    return withDisplayMark(vc, quote === null ? null : quote.unitCents / 100);
  });
}
