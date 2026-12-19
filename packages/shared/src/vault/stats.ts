import { activeSales } from './apply';
import { ratioBps } from './money';
import type { VaultHoldingStats, VaultLot, VaultQuote, VaultStats } from './types';

/**
 * Portfolio figures for a set of lots, in integer cents.
 *
 * `quoteFor` returns the price to mark a lot at, or `null` when there is no
 * quote. A lot without a quote adds nothing to market value and is counted in
 * `unquotedCopies`; it is never a $0 holding. A lot whose cost is unknown or
 * unverified adds to market value but to no profit figure: gains are stated
 * only over copies that have both a quote and a known cost.
 *
 * Deleted lots and their sales are left out.
 */
export function summarizeVaultLots(
  lots: readonly VaultLot[],
  quoteFor: (lot: VaultLot) => VaultQuote | null
): VaultStats {
  const stats: VaultStats = {
    lots: 0,
    copies: 0,
    marketValueCents: null,
    quotedCopies: 0,
    unquotedCopies: 0,
    knownBasisCents: 0,
    costKnownCopies: 0,
    costUnknownCopies: 0,
    costUnverifiedCopies: 0,
    unverifiedBasisCents: 0,
    comparableCopies: 0,
    comparableMarketValueCents: 0,
    comparableBasisCents: 0,
    unrealizedCents: null,
    unrealizedBps: null,
    saleCount: 0,
    proceedsCents: 0,
    realizedCents: null,
    realizedSaleCount: 0,
    unknownResultSaleCount: 0,
    holdings: [],
  };
  let marketValue = 0;
  let realized = 0;

  for (const lot of lots) {
    if (lot.deletedAt !== null) continue;

    for (const sale of activeSales(lot)) {
      stats.saleCount += 1;
      stats.proceedsCents += sale.quantity * sale.unitPriceCents - sale.feesCents;
      if (sale.realizedCents === null) {
        stats.unknownResultSaleCount += 1;
      } else {
        stats.realizedSaleCount += 1;
        realized += sale.realizedCents;
      }
    }

    if (lot.quantity <= 0) continue;
    stats.lots += 1;
    stats.copies += lot.quantity;

    const quote = quoteFor(lot);
    const marketValueCents = quote ? quote.unitCents * lot.quantity : null;
    if (marketValueCents === null) {
      stats.unquotedCopies += lot.quantity;
    } else {
      stats.quotedCopies += lot.quantity;
      marketValue += marketValueCents;
    }

    let basisCents: number | null = null;
    if (lot.cost.state === 'known') {
      basisCents = lot.cost.unitCents * lot.quantity;
      stats.knownBasisCents += basisCents;
      stats.costKnownCopies += lot.quantity;
    } else if (lot.cost.state === 'legacy_unverified') {
      stats.costUnverifiedCopies += lot.quantity;
      stats.unverifiedBasisCents += lot.cost.unitCents * lot.quantity;
    } else {
      stats.costUnknownCopies += lot.quantity;
    }

    let unrealizedCents: number | null = null;
    if (marketValueCents !== null && basisCents !== null) {
      unrealizedCents = marketValueCents - basisCents;
      stats.comparableCopies += lot.quantity;
      stats.comparableMarketValueCents += marketValueCents;
      stats.comparableBasisCents += basisCents;
    }

    const holding: VaultHoldingStats = {
      lotId: lot.lotId,
      game: lot.game,
      cardId: lot.cardId,
      cardName: lot.cardName,
      quantity: lot.quantity,
      cost: lot.cost,
      quote,
      marketValueCents,
      basisCents,
      unrealizedCents,
      unrealizedBps:
        unrealizedCents !== null && basisCents !== null
          ? ratioBps(unrealizedCents, basisCents)
          : null,
    };
    stats.holdings.push(holding);
  }

  if (stats.copies === 0) stats.marketValueCents = 0;
  else if (stats.quotedCopies > 0) stats.marketValueCents = marketValue;

  if (stats.comparableCopies > 0) {
    stats.unrealizedCents = stats.comparableMarketValueCents - stats.comparableBasisCents;
    stats.unrealizedBps = ratioBps(stats.unrealizedCents, stats.comparableBasisCents);
  }
  if (stats.realizedSaleCount > 0) stats.realizedCents = realized;

  return stats;
}
