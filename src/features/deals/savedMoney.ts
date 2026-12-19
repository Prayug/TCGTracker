import { cost } from '@tcgtracker/shared';
import type { SavedEbayDeal } from './types';

/** The saved row's figures in cents; market now is null when there is no current price. */
export function savedRowMoney(row: SavedEbayDeal) {
  const askedCents =
    cost.toCents(row.listingPrice) + (row.shippingPrice > 0 ? cost.toCents(row.shippingPrice) : 0);
  const thenCents = cost.toCents(row.marketPriceSnapshot);
  const nowCents = cost.toCentsOrNull(row.currentMarketValue);
  return {
    askedCents,
    thenCents,
    nowCents,
    /** Market now less what the listing asked, delivered as saved. */
    underNowCents: nowCents == null ? null : nowCents - askedCents,
    /** How the market price moved since the row was saved. */
    moveCents: nowCents == null ? null : nowCents - thenCents,
  };
}
