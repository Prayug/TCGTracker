/**
 * One explicit state for the deal feed, derived from the crawl and the clock.
 *
 * The page used to infer its state from `scanning` plus an error string, which
 * could not tell an eBay quota window from a stalled crawl or from a scan that
 * simply found nothing. Every case a reader can be in has a name here.
 */
import { dealCrawlTimings, type CrawlStopReason } from './crawlPolicy';
import { rejectedTotal, type CrawlTally } from './crawlTally';

export type DealFeedState =
  /** No eBay credentials on this server. */
  | 'not_configured'
  /** A crawl is running and there is nothing older to show yet. */
  | 'first_scan'
  /** A crawl is running; the last results stay on screen while it does. */
  | 'revalidating'
  /** The last crawl finished cleanly and recently. */
  | 'fresh'
  /** The last good crawl is old, or the running crawl has stopped making progress. */
  | 'stale_crawl'
  /** eBay asked us to wait. `retryAt` says until when. */
  | 'upstream_quota'
  /** eBay could not be reached. */
  | 'upstream_unavailable';

export type DealEmptyReason =
  /** The crawl has not read a listing yet. */
  | 'not_scanned_yet'
  /** Listings were read; none matched a tracked card with a price we trust. */
  | 'zero_matches'
  /** Listings matched, but every one was rejected or sent to review. */
  | 'all_rejected'
  /** Cards matched and were priced; none is listed far enough under its market price. */
  | 'none_under_market'
  /** Deals exist; this request's filters hide all of them. */
  | 'filters_hide_all'
  /** Deals exist; every one has ended since it was seen. */
  | 'all_expired'
  /** Deals exist; this reader dismissed all of them. */
  | 'all_dismissed';

export interface FeedStateInput {
  configured: boolean;
  scanning: boolean;
  crawlDone: boolean;
  error: string | null;
  cooldownMs: number;
  /** Last time the crawl state changed (a page arrived, a listing was scored). */
  updatedAt: number;
  /** When a crawl last finished cleanly, from this process or the stored snapshot. */
  lastSuccessAt: number | null;
  /** Something from an earlier crawl is on screen. */
  hasEarlierResults: boolean;
  stopped: CrawlStopReason | null;
  now: number;
}

export interface FeedStateDetail {
  /** ISO time eBay can be asked again, when it told us. */
  retryAt: string | null;
  /** How long the running crawl has gone without progress. */
  stalledForMs: number | null;
  /** Why the feed is called stale. */
  staleReason: 'old_snapshot' | 'stalled_crawl' | 'crawl_incomplete' | null;
}

const QUOTA_NOTICE_FLOOR_MS = 5_000;

export function deriveFeedState(input: FeedStateInput): {
  state: DealFeedState;
  detail: FeedStateDetail;
} {
  const timings = dealCrawlTimings();
  const detail: FeedStateDetail = { retryAt: null, stalledForMs: null, staleReason: null };
  if (!input.configured) return { state: 'not_configured', detail };

  const lastSuccessAge = input.lastSuccessAt != null ? input.now - input.lastSuccessAt : null;
  const snapshotStale = lastSuccessAge == null || lastSuccessAge > timings.staleSnapshotAfterMs;
  const cleanAndFresh = input.crawlDone && !input.error && !snapshotStale;

  if (input.cooldownMs > QUOTA_NOTICE_FLOOR_MS && !cleanAndFresh) {
    detail.retryAt = new Date(input.now + input.cooldownMs).toISOString();
    return { state: 'upstream_quota', detail };
  }

  if (input.scanning) {
    const idle = Math.max(0, input.now - input.updatedAt);
    if (idle > timings.stalledAfterMs) {
      detail.stalledForMs = idle;
      detail.staleReason = 'stalled_crawl';
      return { state: 'stale_crawl', detail };
    }
    return { state: input.hasEarlierResults ? 'revalidating' : 'first_scan', detail };
  }

  if (input.error === 'unavailable' || input.stopped === 'unavailable') {
    return { state: 'upstream_unavailable', detail };
  }

  if (!input.crawlDone || input.error) {
    detail.staleReason = 'crawl_incomplete';
    return { state: 'stale_crawl', detail };
  }
  if (snapshotStale) {
    detail.staleReason = 'old_snapshot';
    return { state: 'stale_crawl', detail };
  }
  return { state: 'fresh', detail };
}

export interface FeedCounts {
  /** Listings eBay returned to the crawl. */
  fetched: number;
  /** Listings compared so far. */
  scanned: number;
  /** Listings no tracked card matched. */
  unmatched: number;
  /** Matched a card but had no trustworthy price for that copy. */
  noMarket: number;
  rejected: CrawlTally['rejected'];
  rejectedTotal: number;
  /** Matched and priced listings, whether or not they are priced under market. */
  poolDeals: number;
  poolReview: number;
  /** Listings that clear the default deal bar before this request's filters. */
  eligible: number;
  /** Shown in this response. */
  deals: number;
  review: number;
  /** Dropped as another listing of the same item, or a relist of it. */
  duplicates: number;
  /** Ended since they were last seen. */
  expired: number;
  /** Hidden by the filters on this request. */
  hiddenByFilters: number;
  /** Hidden because this reader dismissed them. */
  dismissed: number;
}

export function deriveEmptyReason(input: { counts: FeedCounts }): DealEmptyReason | null {
  const { counts } = input;
  if (counts.deals > 0) return null;
  if (counts.scanned === 0 && counts.poolDeals === 0 && counts.poolReview === 0) {
    return counts.expired > 0 ? 'all_expired' : 'not_scanned_yet';
  }
  if (counts.eligible > 0) {
    // Deals exist. Something about this request hides every one of them.
    if (counts.hiddenByFilters > 0) return 'filters_hide_all';
    if (counts.dismissed > 0) return 'all_dismissed';
    return 'filters_hide_all';
  }
  if (counts.poolDeals > 0) return 'none_under_market';
  if (counts.expired > 0) return 'all_expired';
  if (counts.poolReview > 0 || counts.rejectedTotal > 0 || counts.noMarket > 0) {
    return 'all_rejected';
  }
  return 'zero_matches';
}

export function countsFromTally(
  tally: CrawlTally
): Pick<FeedCounts, 'unmatched' | 'noMarket' | 'rejected' | 'rejectedTotal'> {
  return {
    unmatched: tally.unmatched,
    noMarket: tally.noMarket,
    rejected: { ...tally.rejected },
    rejectedTotal: rejectedTotal(tally),
  };
}

/** Filters a reader set on this request, by the query field that carries each one. */
export function activeServerFilters(query: {
  condition?: string;
  listingType?: string;
  minDiscount?: number;
  minSavings?: number;
  minMarketValue?: number;
  gradingCompany?: string;
  grade?: string;
  set?: string;
  rarity?: string;
  minPrice?: number;
  maxPrice?: number;
  freeShipping?: boolean;
  language?: string;
}): string[] {
  const active: string[] = [];
  if (query.condition && query.condition !== 'all') active.push('condition');
  if (query.listingType && query.listingType !== 'all') active.push('listingType');
  // Zero is "no bar", which is what the page sends when it filters on its own side.
  if (query.minDiscount != null && query.minDiscount > 0) active.push('minDiscount');
  if (query.minSavings != null && query.minSavings > 0) active.push('minSavings');
  if (query.minMarketValue != null && query.minMarketValue > 0) active.push('minMarketValue');
  if (query.gradingCompany) active.push('gradingCompany');
  if (query.grade) active.push('grade');
  if (query.set) active.push('set');
  if (query.rarity) active.push('rarity');
  if (query.minPrice != null && query.minPrice > 0) active.push('minPrice');
  if (query.maxPrice != null) active.push('maxPrice');
  if (query.freeShipping) active.push('freeShipping');
  if (query.language) active.push('language');
  return active;
}
