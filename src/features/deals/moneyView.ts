/**
 * The words for what a listing costs delivered and what it would bring back.
 *
 * The server does the arithmetic in whole cents (the shared cost engine); this
 * only chooses what to say, and says so when a figure is missing instead of
 * showing a zero.
 */
import { cost } from '@tcgtracker/shared';
import type { Deal, DealMoney } from './types';
import { isLiveAuction } from './types';

/**
 * The most to bid so that the card, delivered (bid, shipping and tax), still
 * leaves `marginPercent` of what it would bring back sold at market after
 * selling fees and postage (the server's exit figure from the shared cost
 * engine). Unstated shipping counts at its allowance, so the ceiling errs low.
 * Null when there is no exit figure, the margin is unusable, or no bid works.
 */
export function bidCeilingCents(
  money: DealMoney | null | undefined,
  marginPercent: number
): number | null {
  if (!money?.exit || money.exit.proceedsCents <= 0) return null;
  if (!Number.isFinite(marginPercent) || marginPercent < 0 || marginPercent >= 100) return null;
  const budget = cost.applyRate(
    money.exit.proceedsCents,
    1_000_000 - cost.rateFromPercent(marginPercent),
    'floor'
  );
  const shipping = money.shippingCents ?? money.shippingAllowanceCents;
  const taxPpm = money.taxRatePpm ?? 0;
  const delivered = (bid: number) =>
    cost.cashCost({
      paidPriceCents: bid,
      buyerShippingCents: shipping,
      purchaseTaxPpm: money.taxRatePpm,
      taxShipping: true,
    }).totalCents as number;
  // Closed form first, then settle on the exact cent either side of the tax rounding.
  let bid = cost.divRound(budget * 1_000_000, 1_000_000 + taxPpm, 'floor') - shipping;
  while (bid > 0 && delivered(bid) > budget) bid -= 1;
  while (bid >= 0 && delivered(bid + 1) <= budget) bid += 1;
  return bid > 0 ? bid : null;
}

export interface UnderMarket {
  /** Market price less the delivered cost; negative when the listing costs more. */
  cents: number;
  /** That gap as a share of the market price, to one decimal. */
  percent: number;
  /** The delivered cost it was measured from (the current bid's, for an auction). */
  deliveredCents: number;
}

/**
 * How far the delivered cost sits under the market price. Measured from the
 * higher delivered figure (unstated shipping at its allowance) with tax when
 * the reader gave a rate, so it agrees with the delivered total shown beside
 * it; for an auction it is measured at the current bid. A deal saved by an
 * older build has no cents breakdown and keeps the server's figures.
 */
export function underMarket(
  deal: Pick<Deal, 'money' | 'marketValue' | 'discountAmount' | 'discountPercent' | 'allInCost'>
): UnderMarket {
  const marketCents = cost.toCentsOrNull(deal.marketValue);
  if (!deal.money || marketCents == null || marketCents <= 0) {
    return {
      cents: Math.round(deal.discountAmount * 100),
      percent: deal.discountPercent,
      deliveredCents: Math.round(deal.allInCost * 100),
    };
  }
  const deliveredCents = deal.money.deliveredHighCents;
  const cents = marketCents - deliveredCents;
  return {
    cents,
    percent: cost.divRound(cents * 1_000, marketCents, 'half-up') / 10,
    deliveredCents,
  };
}

export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, '0')}`;
}

function formatRate(ppm: number): string {
  const percent = ppm / 10_000;
  return `${Number.isInteger(percent) ? percent : Number(percent.toFixed(2))}%`;
}

export interface MoneyView {
  /** "Delivered", "Delivered, estimated" or "Current bid". */
  label: string;
  /** One amount, or a range when shipping is not stated. */
  amount: string;
  /** Price, shipping and tax, each stated or named as missing. */
  parts: string[];
  /** What the figure leaves out or cannot know. */
  caveats: string[];
  /** Selling at the market price after fees and postage. Null when there is no market price. */
  exit: { proceeds: string; detail: string; net: string | null; netCents: number | null } | null;
}

function fromMoney(money: DealMoney): MoneyView {
  const range = money.deliveredCents == null;
  const amount = !money.priceIsFinal
    ? formatCents(money.priceCents)
    : range
      ? `${formatCents(money.deliveredLowCents)} to ${formatCents(money.deliveredHighCents)}`
      : formatCents(money.deliveredCents as number);

  const parts = [
    `${formatCents(money.priceCents)} ${money.priceIsFinal ? 'price' : 'current bid'}`,
  ];
  if (money.shippingCents == null) {
    parts.push(
      `shipping not stated (up to ${formatCents(money.shippingAllowanceCents)} allowed for)`
    );
  } else {
    parts.push(
      money.shippingCents === 0 ? 'free shipping' : `${formatCents(money.shippingCents)} shipping`
    );
  }
  if (money.taxCents != null && money.taxRatePpm != null) {
    parts.push(`${formatCents(money.taxCents)} tax at ${formatRate(money.taxRatePpm)}`);
  }

  const caveats: string[] = [];
  if (!money.priceIsFinal) {
    caveats.push('A current bid is not a purchase price. It will rise before the auction ends.');
  }
  if (money.uncertainty.includes('tax_not_included')) {
    caveats.push('Sales tax is not included. Add your rate to include it.');
  }
  caveats.push('Priced in US dollars.');

  let exit: MoneyView['exit'] = null;
  if (money.exit) {
    const fee = `${formatRate(money.assumptions.marketplaceFeePpm)}${
      money.assumptions.fixedFeeCents > 0
        ? ` + ${formatCents(money.assumptions.fixedFeeCents)}`
        : ''
    }`;
    exit = {
      proceeds: formatCents(money.exit.proceedsCents),
      detail: `Sold at ${formatCents(money.exit.saleCents)}, less ${formatCents(
        money.exit.sellingFeesCents
      )} selling fees (${fee}) and ${formatCents(
        money.exit.outboundShippingCents
      )} postage. Fee figures: ${money.assumptions.source}, ${money.assumptions.status}, as of ${
        money.assumptions.asOf
      }.`,
      net:
        money.netAfterResaleCents == null
          ? null
          : `${formatCents(money.netAfterResaleCents)} after reselling${
              range ? ', at the higher delivered cost' : ''
            }`,
      netCents: money.netAfterResaleCents,
    };
  }

  return {
    label: !money.priceIsFinal ? 'Current bid' : range ? 'Delivered, estimated' : 'Delivered',
    amount,
    parts,
    caveats,
    exit,
  };
}

/** Deals saved by an older build carry no cents breakdown: say only what they state. */
function fromLegacy(deal: Deal): MoneyView {
  const live = isLiveAuction(deal);
  const shippingKnown = deal.shippingKnown !== false;
  const parts = [
    `${formatCents(Math.round(deal.listingPrice * 100))} ${live ? 'current bid' : 'price'}`,
    !shippingKnown
      ? 'shipping not stated'
      : deal.shipping > 0
        ? `${formatCents(Math.round(deal.shipping * 100))} shipping`
        : 'free shipping',
  ];
  const caveats = ['Sales tax is not included.'];
  if (live) caveats.unshift('A current bid is not a purchase price.');
  return {
    label: live ? 'Current bid' : shippingKnown ? 'Delivered' : 'Delivered, estimated',
    amount: formatCents(Math.round((live ? deal.listingPrice : deal.allInCost) * 100)),
    parts,
    caveats,
    exit: null,
  };
}

export function moneyView(deal: Deal): MoneyView {
  return deal.money ? fromMoney(deal.money) : fromLegacy(deal);
}
