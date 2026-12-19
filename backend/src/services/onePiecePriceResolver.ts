import { findTcgPlayerListing } from './providers/onePieceTcgPlayerProvider';
import { OPTCGCardResponse } from './providers/onePieceOptcgClient';

export type OnePiecePriceSource = 'tcgplayer' | 'optcg';

export type OnePieceFeedReason =
  /** Only one feed had a price. */
  | 'only_feed'
  /** The OPTCG relay was scraped more than a week ago; the TCGplayer listing is current. */
  | 'relay_stale'
  /** The feeds differ by more than half; the marketplace's own listing is taken. */
  | 'feeds_disagree'
  /** The feeds are within range of each other; the catalog's relay figure is kept. */
  | 'feeds_agree'
  /** Neither feed had a price. */
  | 'no_price';

export interface OnePiecePriceResolution {
  marketPrice: number | null;
  inventoryPrice: number | null;
  priceSource: OnePiecePriceSource;
  tcgplayerProductId?: number;
  /** Why `priceSource` was chosen. */
  reason: OnePieceFeedReason;
  /** The other feed's market price, kept so a disagreement stays visible. `null` when it had none. */
  alternate: { priceSource: OnePiecePriceSource; marketPrice: number } | null;
}

export interface OnePiecePriceableCard {
  set: { id: string; name: string };
  number: string;
  name: string;
  marketPrice?: number;
  inventoryPrice?: number;
  cardImageId?: string;
}

const STALE_SCRAPE_DAYS = 7;

export function isOptcgPriceStale(dateScraped: string | null | undefined, now: Date): boolean {
  if (!dateScraped) return false;
  const scrapedAt = Date.parse(dateScraped);
  if (Number.isNaN(scrapedAt)) return false;
  const ageMs = now.getTime() - scrapedAt;
  return ageMs > STALE_SCRAPE_DAYS * 24 * 60 * 60 * 1000;
}

const priced = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value) && value > 0;

/**
 * Chooses between the two feeds that can price a One Piece printing when it is
 * fetched: the OPTCG relay (the catalog's own figure) and the TCGplayer
 * listing. Pure. The choice is a named rule, never an average, and the feed
 * that lost is returned alongside it.
 */
export function pickOnePieceFeed(
  tcgMarketPrice: number | null,
  optcgMarketPrice: number | null,
  optcgStale: boolean
): Pick<OnePiecePriceResolution, 'priceSource' | 'reason' | 'alternate'> {
  const tcg = priced(tcgMarketPrice) ? tcgMarketPrice : null;
  const optcg = priced(optcgMarketPrice) ? optcgMarketPrice : null;
  if (tcg == null) {
    return {
      priceSource: 'optcg',
      reason: optcg == null ? 'no_price' : 'only_feed',
      alternate: null,
    };
  }
  if (optcg == null) return { priceSource: 'tcgplayer', reason: 'only_feed', alternate: null };
  if (optcgStale) {
    return {
      priceSource: 'tcgplayer',
      reason: 'relay_stale',
      alternate: { priceSource: 'optcg', marketPrice: optcg },
    };
  }
  const ratio = tcg / optcg;
  if (ratio >= 1.5 || ratio <= 0.67) {
    return {
      priceSource: 'tcgplayer',
      reason: 'feeds_disagree',
      alternate: { priceSource: 'optcg', marketPrice: optcg },
    };
  }
  return {
    priceSource: 'optcg',
    reason: 'feeds_agree',
    alternate: { priceSource: 'tcgplayer', marketPrice: tcg },
  };
}

export async function resolveOnePiecePrice(input: {
  setId: string;
  cardSetId: string;
  cardName: string;
  cardImageId: string;
  optcgMarketPrice: number | null;
  optcgInventoryPrice: number | null;
  dateScraped?: string | null;
  /** Current instant, for the scrape-age check. Defaults to the system clock, read once here. */
  now?: Date;
}): Promise<OnePiecePriceResolution> {
  const listing = await findTcgPlayerListing({
    setId: input.setId,
    cardSetId: input.cardSetId,
    cardName: input.cardName,
    cardImageId: input.cardImageId,
  });

  const optcgStale = isOptcgPriceStale(input.dateScraped, input.now ?? new Date());
  const tcgMarketPrice = listing?.marketPrice ?? null;

  const picked = pickOnePieceFeed(tcgMarketPrice, input.optcgMarketPrice, optcgStale);

  if (picked.priceSource === 'tcgplayer') {
    return {
      marketPrice: tcgMarketPrice,
      inventoryPrice: listing?.lowPrice ?? input.optcgInventoryPrice,
      tcgplayerProductId: listing?.productId,
      ...picked,
    };
  }

  return {
    marketPrice: input.optcgMarketPrice,
    inventoryPrice: input.optcgInventoryPrice,
    tcgplayerProductId: listing?.productId,
    ...picked,
  };
}

export async function resolveOnePiecePriceFromRaw(
  raw: OPTCGCardResponse
): Promise<OnePiecePriceResolution> {
  return resolveOnePiecePrice({
    setId: raw.set_id,
    cardSetId: raw.card_set_id,
    cardName: raw.card_name,
    cardImageId: raw.card_image_id,
    optcgMarketPrice: raw.market_price ?? null,
    optcgInventoryPrice: raw.inventory_price ?? null,
    dateScraped: raw.date_scraped,
  });
}

export async function enrichOnePieceApiCard<T extends OnePiecePriceableCard>(
  card: T
): Promise<T & { priceSource?: OnePiecePriceSource; tcgplayerProductId?: number }> {
  const resolved = await resolveOnePiecePrice({
    setId: card.set.id,
    cardSetId: card.number,
    cardName: card.name,
    cardImageId: card.cardImageId ?? card.number,
    optcgMarketPrice: card.marketPrice ?? null,
    optcgInventoryPrice: card.inventoryPrice ?? null,
  });

  return {
    ...card,
    marketPrice: resolved.marketPrice ?? undefined,
    inventoryPrice: resolved.inventoryPrice ?? undefined,
    priceSource: resolved.priceSource,
    tcgplayerProductId: resolved.tcgplayerProductId,
  };
}

export async function enrichOnePieceApiCards<T extends OnePiecePriceableCard>(
  cards: T[]
): Promise<Array<T & { priceSource?: OnePiecePriceSource; tcgplayerProductId?: number }>> {
  return Promise.all(cards.map((card) => enrichOnePieceApiCard(card)));
}
