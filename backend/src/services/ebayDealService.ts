import { getDb } from '../db/database';
import { dbAll, dbGet, dbRun } from '../db/promisified';
import { logger } from '../utils/logger';
import { getLatestCanonicalPrice } from './canonicalPriceService';
import { enrichGradedPrice, type GradedPrice } from './gradedPriceService';
import {
  gradedQuoteAgeDays,
  gradedQuoteLookupKeys,
  pickFreshestGradedQuote,
} from './gradedDealQuote';
import {
  CCG_INDIVIDUAL_CARDS_CATEGORY,
  EBAY_BROWSE_MAX_OFFSET,
  EBAY_BROWSE_PAGE_SIZE,
  getEbayCooldownInfo,
  getEbayCooldownRemainingMs,
  isEbayBrowseConfigured,
  searchEbayListings,
  type EbayCooldownReason,
  type EbayListingSummary,
  type EbaySearchError,
} from './ebayBrowseClient';
import { formatGradeLabel, listingIsNonEnglish, parseEbayListingTitle } from './ebayListingParser';
import {
  autoRevalidateDue,
  beginCrawlRun,
  crawlLimitsFor,
  crawlRun,
  markCrawlResumed,
  markCrawlStopped,
  markCrawlTruncated,
  noteBrowseCall,
  NO_REFRESH,
  pageOpenCrawlAllowed,
  rateLimitDecision,
  refreshDecision,
  resetCrawlPolicyForTests,
  resumeAllowed,
  setDealCrawlTimingsForTests,
  unavailableDecision,
  type CrawlStopReason,
  type CrawlTrigger,
  type RefreshOutcome,
} from './deals/crawlPolicy';
import {
  addOutcome,
  emptyTally,
  resetTalliesForTests,
  resetTally,
  restoreTally,
  tallyFor,
  type ListingOutcome,
} from './deals/crawlTally';
import { computeDealMoney, shippingAllowanceCents, type DealMoney } from './deals/dealMoney';
import {
  activeServerFilters,
  countsFromTally,
  deriveEmptyReason,
  deriveFeedState,
  type DealEmptyReason,
  type DealFeedState,
  type FeedCounts,
  type FeedStateDetail,
} from './deals/feedState';
import {
  judgeListing,
  lookupNumberFor,
  type MatchCheck,
  type ReviewReason,
} from './deals/judgeListing';
import { dedupeListings, type RelistEvidence } from './deals/listingIdentity';
import { listVerdictsForUser, type MatchVerdict } from './deals/matchFeedback';
import { recordSighting, resetSightingsForTests } from './deals/sightingStore';
import {
  loadFeedSnapshot,
  resetFeedSnapshotsForTests,
  saveFeedSnapshot,
} from './deals/snapshotStore';
import {
  applyConditionToNmMarket,
  formatRawGradeLabel,
  parseRawCardCondition,
} from '../utils/cardCondition';
import {
  isEnglishCatalogCard,
  type CatalogCardRef,
  type MatchEvidenceCode,
} from './ebayDealMatcher';
import { scoreLiquidity } from './liquidityScore';
import {
  calculateDealEconomics,
  calculateMaxBid,
  computeDealScore,
  defaultAuctionMargin,
  hasSeriousRisk,
  isEligibleDeal,
  isLiveAuction,
  isReliableMarketQuote,
  isUnusuallyLowPrice,
  pickBestDealPerCard,
  DEAL_THRESHOLDS,
  DEFAULT_MIN_MATCH_CONFIDENCE,
  type DealCondition,
  type DealRiskFlag,
  type DealThresholds,
  type MatchConfidenceTier,
} from '../utils/dealScoring';
import {
  expectedPcFinishFamily,
  normalizeCardNumber,
  pcFinishSearchTerms,
} from './priceChartingClient';
import {
  getUsdRawPriceForCard,
  isCardmarketVariant,
  isSelfConsistentQuote,
  MIN_RAW_TO_PC_UNGRADED_RATIO,
} from './usdRawPrice';

export type DealGame = 'pokemon' | 'onepiece';
export type DealSort = 'best' | 'discount_pct' | 'savings' | 'price' | 'market' | 'ending';
export type DealListingTypeFilter = 'all' | 'bin' | 'auction';
export type DealConditionFilter = 'all' | 'raw' | 'graded';

const POOL_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_PRICE_AGE_DAYS = 45;
const WARN_PRICE_AGE_DAYS = 14;
const CANDIDATE_POOL_PER_BAND = 30;
const SCAN_CACHE_PERSIST_MS = 30_000;
const SCAN_CACHE_MAX_DEALS = 2500;
/**
 * A quick scan only pages until it reaches listings the last scan already
 * covered, so the deals from the last full scan must still be inside the pool
 * TTL for the feed to stay complete. Older than this, Refresh does a full scan.
 */
const QUICK_SCAN_MAX_FULL_AGE_MS = 5 * 60 * 60 * 1000;
/** Quick scans re-check auctions ending this soon, since their bids move. */
const QUICK_SCAN_AUCTION_HOURS = 24;
/** The last finished crawl is browsable for this long; past it the feed says it has nothing current. */
const SNAPSHOT_SERVE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A Browse cooldown longer than this is not waited out in-process. */
const MAX_START_DELAY_MS = 30_000;

export interface DealQuery {
  game: DealGame;
  cardId?: string;
  condition?: DealConditionFilter;
  listingType?: DealListingTypeFilter;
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
  language?: 'en' | 'ja';
  sort?: DealSort;
  includeReview?: boolean;
  desiredAuctionMargin?: number;
  refresh?: boolean;
  /** With refresh: walk every search instead of only listings new since the last scan. */
  fullRescan?: boolean;
  /** The reader's sales tax rate in parts per million. Left out of every total when absent. */
  taxRatePpm?: number | null;
}

export interface DealCardPayload {
  listingId: string;
  listingUrl: string;
  listingTitle: string;
  listingImage: string | null;
  listingType: 'bin' | 'auction';
  condition: string | null;
  sellerUsername: string | null;
  sellerFeedbackPct: number | null;
  sellerFeedbackScore: number | null;
  listingPrice: number;
  shipping: number;
  allInCost: number;
  currency: string;
  endDate: string | null;
  hoursRemaining: number | null;
  /** Auction with more than AUCTION_SETTLED_HOURS left: current bid only, no savings. */
  liveAuction: boolean;
  cardId: string;
  uniqueIdentifier: string;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string | null;
  rarity: string | null;
  language: string;
  variantKey: string | null;
  cardImage: string | null;
  dealCondition: DealCondition;
  gradeLabel: string;
  grader: string | null;
  grade: string | null;
  cardCondition: 'nm' | 'lp' | 'mp' | 'hp' | 'damaged' | 'unknown';
  cardConditionLabel: string;
  nmMarketValue: number | null;
  conditionFactor: number;
  marketValue: number;
  marketSource: string;
  marketUpdatedAt: string | null;
  marketStale: boolean;
  discountAmount: number;
  discountPercent: number;
  dealScore: number;
  scoreBreakdown: ReturnType<typeof computeDealScore>;
  matchConfidence: number;
  matchConfidenceTier: MatchConfidenceTier;
  matchEvidence: MatchEvidenceCode[];
  riskFlags: DealRiskFlag[];
  liquidityScore: number | null;
  liquidityLabel: string | null;
  maxBid: number | null;
  desiredAuctionMargin: number | null;
  feed: 'deal' | 'review';
  saved?: boolean;
  /** False when eBay did not state shipping; `shipping` then holds the allowance assumed. */
  shippingKnown?: boolean;
  /** When eBay says the listing was created. */
  listingCreatedAt?: string | null;
  /** When a crawl last saw this listing. */
  lastSeenAt?: string | null;
  /** Copies the listing says it sells. Anything above one is excluded, so this is 1 or null. */
  quantity?: number | null;
  /** Why this match needs a person before it counts as a deal. Empty for the deal feed. */
  reviewReasons?: ReviewReason[];
  /** What the listing states about each thing that makes a card this exact card. */
  matchChecks?: MatchCheck[];
  /** This item was listed before under another listing id. */
  relist?: RelistEvidence;
  /** Delivered cost and exit proceeds in cents. Computed per request, never stored. */
  money?: DealMoney | null;
  /** Carried over from the last finished crawl; the crawl running now has not seen it yet. */
  fromSnapshot?: boolean;
  /** What this reader said about the match, if they reviewed it. */
  yourVerdict?: MatchVerdict;
  /** Where the item ships from, as eBay gave it. */
  itemCountry?: string | null;
}

export interface DealCrawlMeta {
  trigger: CrawlTrigger;
  /** Every crawl has a call and a page budget. */
  bounded: true;
  /** The budget ran out before every page of every search was read. */
  truncated: boolean;
  browseCalls: number;
  maxBrowseCalls: number;
  maxPagesPerQuery: number;
  stopped: CrawlStopReason | null;
}

export interface DealSnapshotMeta {
  /** When the last crawl to finish cleanly finished. */
  completedAt: string;
  ageMs: number;
  /** Listings in this response that come from that crawl and not the one running. */
  servedDeals: number;
}

export interface DealSummary {
  bestDeal: DealCardPayload | null;
  dealsFound: number;
  medianDiscount: number | null;
  potentialSavings: number;
}

export interface DealsResult {
  deals: DealCardPayload[];
  review: DealCardPayload[];
  summary: DealSummary;
  meta: {
    ebayConfigured: boolean;
    cached: boolean;
    fetchedAt: string;
    cacheExpiresAt: string | null;
    error: EbaySearchError | null;
    candidateStrategy: string;
    listingsScanned: number;
    listingsFetched: number;
    ebayTotal: number | null;
    scanning: boolean;
    retryInMs?: number;
    queriesDone: number;
    queriesTotal: number;
    queryLabel: string | null;
    queryOffset: number;
    queryReachable: number | null;
    /** 'quick' checks only listings new since the last scan; 'full' walks every search. */
    scanMode: ScanMode;
    /** The one state the feed is in. Never inferred from `scanning` and `error` together. */
    state: DealFeedState;
    stateDetail: FeedStateDetail;
    /** Why eBay asked us to wait, when it did. */
    cooldownReason: EbayCooldownReason | null;
    /** Why `deals` is empty. Null when it is not. */
    emptyReason: DealEmptyReason | null;
    counts: FeedCounts;
    /** Query fields that carry a filter on this request. Empty: no active filters. */
    activeFilters: string[];
    /** What happened to the refresh this request asked for. */
    refresh: RefreshOutcome;
    crawl: DealCrawlMeta | null;
    snapshot: DealSnapshotMeta | null;
    serverTime: string;
  };
}

export interface SavedEbayDeal {
  id: number;
  userId: number;
  game: DealGame;
  ebayListingId: string;
  cardId: string;
  uniqueIdentifier: string;
  listingUrl: string;
  listingPrice: number;
  shippingPrice: number;
  marketPriceSnapshot: number;
  discountPercentSnapshot: number;
  matchConfidence: number;
  listingEndTime: string | null;
  status: 'active' | 'ended' | 'sold' | 'dismissed';
  createdAt: string;
  updatedAt: string;
  currentMarketValue: number | null;
}

interface EvaluatedListing {
  deal: DealCardPayload;
}

export interface CandidateCard extends CatalogCardRef {
  marketHint?: number;
  gradedSearch?: boolean;
}

const recentDealPool = new Map<string, { deal: DealCardPayload; seenAt: number }>();

export async function ensureSavedDealsTable(): Promise<void> {
  await dbRun(`
    CREATE TABLE IF NOT EXISTS saved_ebay_deals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      game TEXT NOT NULL,
      ebay_listing_id TEXT NOT NULL,
      card_id TEXT NOT NULL,
      unique_identifier TEXT NOT NULL,
      listing_url TEXT NOT NULL,
      listing_price REAL NOT NULL,
      shipping_price REAL NOT NULL DEFAULT 0,
      market_price_snapshot REAL NOT NULL,
      discount_percent_snapshot REAL NOT NULL,
      match_confidence REAL NOT NULL,
      listing_end_time TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, ebay_listing_id)
    )
  `);
  await dbRun(
    'CREATE INDEX IF NOT EXISTS idx_saved_ebay_deals_user ON saved_ebay_deals(user_id, status, updated_at DESC)'
  );
  await ensureDealScanCacheTable();
}

async function ensureDealScanCacheTable(): Promise<void> {
  await dbRun(`
    CREATE TABLE IF NOT EXISTS ebay_deal_scan_cache (
      cache_key TEXT PRIMARY KEY,
      game TEXT NOT NULL,
      card_id TEXT,
      listing_type TEXT NOT NULL,
      deals_json TEXT NOT NULL,
      listings_scanned INTEGER NOT NULL DEFAULT 0,
      listings_fetched INTEGER NOT NULL DEFAULT 0,
      ebay_total INTEGER,
      error TEXT,
      updated_at INTEGER NOT NULL
    )
  `);
  if (scanCacheColumnsReady) return;
  for (const column of ['started_at INTEGER', 'full_started_at INTEGER']) {
    try {
      await dbRun(`ALTER TABLE ebay_deal_scan_cache ADD COLUMN ${column}`);
    } catch {
      /* column already exists */
    }
  }
  scanCacheColumnsReady = true;
}

let scanCacheColumnsReady = false;

const daysBetween = (dateIso: string): number | null => {
  const day = dateIso.length >= 10 ? dateIso.slice(0, 10) : dateIso;
  const ms = new Date(`${day}T00:00:00Z`).getTime();
  if (!Number.isFinite(ms)) return null;
  return (Date.now() - ms) / 86400000;
};

const hoursUntil = (iso: string | null): number | null => {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return null;
  return ms / 3600000;
};

const hoursSince = (iso: string | null): number | null => {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms / 3600000;
};

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 100) / 100;
  }
  return sorted[mid];
};

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  };
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

/**
 * One crawl per game (or per watched card). The listing-type filter is applied
 * when the feed is read, so Buy It Now and auction readers share the same crawl.
 */
function cacheKey(game: DealGame, cardId?: string): string {
  return `${game}|${cardId || '*'}|all`;
}

function marketPoolKey(game: DealGame, listingId: string): string {
  return `m:${game}:${listingId}`;
}

function cardPoolKey(game: DealGame, cardId: string, listingId: string): string {
  return `c:${game}:${cardId}:${listingId}`;
}

function mergeDealPool(game: DealGame, evaluated: EvaluatedListing[]): EvaluatedListing[] {
  const now = Date.now();
  const prefix = `m:${game}:`;
  for (const row of evaluated) {
    recentDealPool.set(marketPoolKey(game, row.deal.listingId), { deal: row.deal, seenAt: now });
  }
  for (const [key, value] of recentDealPool) {
    if (!key.startsWith(prefix)) continue;
    const ended = value.deal.hoursRemaining != null && value.deal.hoursRemaining < 0;
    if (ended || now - value.seenAt > POOL_TTL_MS) {
      recentDealPool.delete(key);
    }
  }
  const combined = new Map<string, EvaluatedListing>();
  for (const [key, value] of recentDealPool) {
    if (!key.startsWith(prefix)) continue;
    combined.set(value.deal.listingId, { deal: value.deal });
  }
  for (const row of evaluated) {
    combined.set(row.deal.listingId, row);
  }
  return [...combined.values()].sort((a, b) => b.deal.dealScore - a.deal.dealScore);
}

/** The background deal watcher scores listings too; keep them in the Deals feed. */
export function rememberWatcherDeals(game: DealGame, deals: DealCardPayload[]): void {
  if (deals.length)
    mergeDealPool(
      game,
      deals.map((deal) => ({ deal }))
    );
}

function poolEntriesForState(state: CrawlState): Array<{ deal: DealCardPayload; seenAt: number }> {
  const prefix = state.cardId ? `c:${state.game}:${state.cardId}:` : `m:${state.game}:`;
  const items: Array<{ deal: DealCardPayload; seenAt: number }> = [];
  for (const [key, value] of recentDealPool) {
    if (!key.startsWith(prefix)) continue;
    items.push(value);
  }
  items.sort((a, b) => b.deal.dealScore - a.deal.dealScore);
  return items.slice(0, SCAN_CACHE_MAX_DEALS);
}

async function persistScanCache(state: CrawlState, force = false): Promise<void> {
  if (crawlStates.get(state.key) !== state) return;
  const entries = poolEntriesForState(state);
  if (reportedScanned(state) === 0 && entries.length === 0) return;
  const now = Date.now();
  const last = lastScanPersistAt.get(state.key) ?? 0;
  if (!force && now - last < SCAN_CACHE_PERSIST_MS) return;
  lastScanPersistAt.set(state.key, now);
  try {
    await ensureDealScanCacheTable();
    await dbRun(
      `INSERT INTO ebay_deal_scan_cache (
         cache_key, game, card_id, listing_type, deals_json,
         listings_scanned, listings_fetched, ebay_total, error, updated_at,
         started_at, full_started_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         deals_json = excluded.deals_json,
         listings_scanned = excluded.listings_scanned,
         listings_fetched = excluded.listings_fetched,
         ebay_total = excluded.ebay_total,
         error = excluded.error,
         updated_at = excluded.updated_at,
         started_at = excluded.started_at,
         full_started_at = excluded.full_started_at`,
      [
        state.key,
        state.game,
        state.cardId || null,
        state.listingType,
        JSON.stringify(entries),
        reportedScanned(state),
        reportedFetched(state),
        state.ebayTotal,
        state.error,
        now,
        state.startedAt,
        state.fullStartedAt,
      ]
    );
  } catch (error) {
    logger.warn('Failed to persist eBay deal scan cache', { error: (error as Error).message });
  }
}

interface ScanCacheRow {
  cache_key: string;
  game: DealGame;
  card_id: string | null;
  listing_type: DealListingTypeFilter;
  deals_json: string;
  listings_scanned: number;
  listings_fetched: number;
  ebay_total: number | null;
  error: EbaySearchError | null;
  updated_at: number;
  started_at: number | null;
  full_started_at: number | null;
}

async function hydrateScanCache(key: string): Promise<CrawlState | null> {
  await ensureDealScanCacheTable();
  const row = await dbGet<ScanCacheRow>('SELECT * FROM ebay_deal_scan_cache WHERE cache_key = ?', [
    key,
  ]);
  if (!row || Date.now() - row.updated_at > POOL_TTL_MS) return null;
  let items: Array<{ deal: DealCardPayload; seenAt: number }> = [];
  try {
    const parsed = JSON.parse(row.deals_json) as Array<{ deal: DealCardPayload; seenAt: number }>;
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    return null;
  }
  if (items.length === 0 && (row.listings_scanned || 0) === 0) return null;
  const cardId = row.card_id || undefined;
  for (const item of items) {
    if (!item?.deal?.listingId) continue;
    const poolKey = cardId
      ? cardPoolKey(row.game, cardId, item.deal.listingId)
      : marketPoolKey(row.game, item.deal.listingId);
    recentDealPool.set(poolKey, {
      deal: item.deal,
      seenAt: item.seenAt || row.updated_at,
    });
  }
  const startedAt = row.started_at ?? row.updated_at;
  const state: CrawlState = {
    key,
    mode: 'full',
    newSinceMs: null,
    // Rows written before full_started_at existed: treat as too old for a quick scan.
    fullStartedAt: row.full_started_at ?? 0,
    browseCalls: 0,
    baseScanned: 0,
    baseFetched: 0,
    newListings: 0,
    game: row.game,
    cardId,
    listingType: 'all',
    generation: 0,
    running: false,
    done: true,
    error: row.error,
    listingsSeen: new Set(),
    listingsFetched: row.listings_fetched,
    listingsScanned: row.listings_scanned,
    ebayTotal: row.ebay_total,
    queriesDone: 0,
    queriesTotal: 0,
    queryLabel: null,
    queryOffset: 0,
    queryReachable: null,
    queryPageStart: 0,
    scannedAtPageStart: 0,
    startedAt,
    updatedAt: row.updated_at,
  };
  crawlStates.set(key, state);
  logger.info('Hydrated eBay deal scan cache', {
    key,
    deals: items.length,
    scanned: row.listings_scanned,
  });
  return state;
}

function mappingRowToCard(row: {
  cardId: string;
  cardName: string;
  matchName?: string | null;
  setId: string;
  setName: string;
  cardNumber?: string | null;
  rarity?: string | null;
  variantKey?: string | null;
  uniqueIdentifier: string;
  language?: string | null;
  imageSmall?: string | null;
  imageLarge?: string | null;
}): CatalogCardRef {
  return {
    cardId: row.cardId,
    cardName: row.cardName,
    matchName: row.matchName,
    setId: row.setId,
    setName: row.setName,
    cardNumber: row.cardNumber,
    rarity: row.rarity,
    variantKey: row.variantKey || 'normal',
    uniqueIdentifier: row.uniqueIdentifier,
    language: row.language || 'en',
    imageSmall: row.imageSmall,
    imageLarge: row.imageLarge,
  };
}

const CANDIDATE_CACHE_MS = 10 * 60 * 1000;
let pokemonRawCandidateCache: { at: number; cards: CandidateCard[] } | null = null;
let pokemonGradedCandidateCache: { at: number; cards: CandidateCard[] } | null = null;

async function loadPokemonRawCandidates(limit: number): Promise<CandidateCard[]> {
  if (pokemonRawCandidateCache && Date.now() - pokemonRawCandidateCache.at < CANDIDATE_CACHE_MS) {
    return pokemonRawCandidateCache.cards;
  }
  const sql = `
    SELECT cardId, cardName, matchName, setId, setName, cardNumber, rarity,
           variantKey, uniqueIdentifier, language, imageSmall, imageLarge, marketHint
    FROM (
      SELECT cm.cardId, cm.cardName, cm.matchName, cm.setId, cm.setName, cm.cardNumber,
             cm.rarity, cm.variantKey, cm.uniqueIdentifier, cm.language,
             cm.imageSmall, cm.imageLarge, c.price AS marketHint, c.volume,
             ROW_NUMBER() OVER (
               PARTITION BY cm.cardId
               ORDER BY CASE
                 WHEN LOWER(COALESCE(cm.variantKey, 'normal')) IN ('normal', 'holofoil', 'holo') THEN 0
                 ELSE 1
               END, c.price DESC
             ) AS rn
      FROM card_mappings cm
      INNER JOIN (
        SELECT uniqueIdentifier, price, volume, source,
               ROW_NUMBER() OVER (PARTITION BY uniqueIdentifier ORDER BY date DESC) AS prn
        FROM canonical_price_history
      ) c ON c.uniqueIdentifier = cm.uniqueIdentifier AND c.prn = 1
      WHERE c.price >= ? AND c.price <= ?
        AND COALESCE(cm.language, 'en') = 'en'
        AND COALESCE(cm.cardNumber, '') != ''
        AND c.source != 'catalog_fallback'
        AND NOT (
          COALESCE(c.volume, 0) <= 0
          AND c.price IN (25, 50, 75, 100, 150, 200, 250, 500, 1000)
        )
    )
    AS ranked
    WHERE rn = 1
    ORDER BY COALESCE(volume, 0) DESC, marketHint DESC
    LIMIT ?`;

  const bands = await Promise.all([
    dbAll<CandidateCard>(sql, [15, 50, CANDIDATE_POOL_PER_BAND]),
    dbAll<CandidateCard>(sql, [50, 150, CANDIDATE_POOL_PER_BAND]),
    dbAll<CandidateCard>(sql, [150, 600, CANDIDATE_POOL_PER_BAND]),
  ]);
  const seen = new Set<string>();
  const pooled: CandidateCard[] = [];
  for (const row of bands.flat()) {
    const card = mappingRowToCard(row);
    if (seen.has(card.cardId)) continue;
    seen.add(card.cardId);
    pooled.push(card);
  }
  if (pooled.length < limit) {
    const fallback = await dbAll<CandidateCard>(sql, [
      DEAL_THRESHOLDS.raw.minMarketValue,
      2000,
      limit,
    ]);
    for (const row of fallback) {
      const card = mappingRowToCard(row);
      if (seen.has(card.cardId)) continue;
      seen.add(card.cardId);
      pooled.push(card);
    }
  }
  pokemonRawCandidateCache = { at: Date.now(), cards: pooled };
  return pooled;
}

async function loadPokemonGradedCandidates(limit: number): Promise<CandidateCard[]> {
  if (
    pokemonGradedCandidateCache &&
    Date.now() - pokemonGradedCandidateCache.at < CANDIDATE_CACHE_MS
  ) {
    return pokemonGradedCandidateCache.cards;
  }
  const rows = await dbAll<CandidateCard>(
    `SELECT cardId, cardName, matchName, setId, setName, cardNumber, rarity,
            variantKey, uniqueIdentifier, language, imageSmall, imageLarge, marketHint
     FROM (
       SELECT cm.cardId, cm.cardName, cm.matchName, cm.setId, cm.setName, cm.cardNumber,
              cm.rarity, cm.variantKey, cm.uniqueIdentifier, cm.language,
              cm.imageSmall, cm.imageLarge, gp.price AS marketHint,
              ROW_NUMBER() OVER (
                PARTITION BY cm.cardId
                ORDER BY CASE
                  WHEN LOWER(COALESCE(cm.variantKey, 'normal')) IN ('normal', 'holofoil', 'holo') THEN 0
                  ELSE 1
                END
              ) AS rn
       FROM card_mappings cm
       INNER JOIN (
         SELECT cardId, MAX(price) AS price
         FROM graded_prices
         WHERE COALESCE(verified, 0) = 1
           AND LOWER(grader) = 'psa'
           AND LOWER(grade) = '10'
           AND price >= 40 AND price <= 2500
         GROUP BY cardId
       ) gp ON gp.cardId = cm.cardId
       WHERE COALESCE(cm.language, 'en') = 'en'
         AND COALESCE(cm.cardNumber, '') != ''
     )
     AS ranked
     WHERE rn = 1
     ORDER BY marketHint DESC
     LIMIT ?`,
    [limit]
  );
  const cards = rows.map((row) => ({ ...mappingRowToCard(row), gradedSearch: true }));
  pokemonGradedCandidateCache = { at: Date.now(), cards };
  return cards;
}

async function loadPokemonCandidates(): Promise<CandidateCard[]> {
  const rawPool = await loadPokemonRawCandidates(40);
  const gradedPool = await loadPokemonGradedCandidates(20);
  const seen = new Set<string>();
  const out: CandidateCard[] = [];
  for (const card of [...rawPool, ...gradedPool]) {
    if (seen.has(card.cardId)) continue;
    seen.add(card.cardId);
    out.push(card);
  }
  return out;
}

async function loadPokemonCardTargets(cardId: string): Promise<CandidateCard[]> {
  const rows = await dbAll<CandidateCard>(
    `SELECT cardId, cardName, matchName, setId, setName, cardNumber, rarity,
            variantKey, uniqueIdentifier, language, imageSmall, imageLarge
     FROM card_mappings
     WHERE cardId = ?
     ORDER BY updatedAt DESC
     LIMIT 12`,
    [cardId]
  );
  return rows.map(mappingRowToCard);
}

const pokemonLookupMemo = new Map<string, Promise<CatalogCardRef[]>>();

async function lookupPokemonByNumber(
  collectorNumber: string,
  language?: string | null
): Promise<CatalogCardRef[]> {
  const normalized = normalizeCardNumber(collectorNumber);
  if (!normalized) return [];
  const lang = language && language !== 'unknown' ? language : null;
  const memoKey = `${normalized}::${lang || ''}`;
  const cached = pokemonLookupMemo.get(memoKey);
  if (cached) return cached;
  const pending = lookupPokemonByNumberUncached(normalized, collectorNumber, lang);
  pokemonLookupMemo.set(memoKey, pending);
  return pending;
}

async function lookupPokemonByNumberUncached(
  normalized: string,
  collectorNumber: string,
  lang: string | null
): Promise<CatalogCardRef[]> {
  const rows = await dbAll<CatalogCardRef>(
    `SELECT cardId, cardName, matchName, setId, setName, cardNumber, rarity,
            variantKey, uniqueIdentifier, language, imageSmall, imageLarge
     FROM card_mappings
     WHERE (
       REPLACE(LOWER(COALESCE(cardNumber, '')), '-', '') = ?
       OR LOWER(COALESCE(cardNumber, '')) LIKE ?
       OR LOWER(COALESCE(cardNumber, '')) = ?
     )
       AND (? IS NULL OR COALESCE(language, 'en') = ?)
     LIMIT 400`,
    [normalized, `${normalized}/%`, collectorNumber.toLowerCase(), lang, lang]
  );
  return rows
    .filter((row) => normalizeCardNumber(row.cardNumber || '') === normalized)
    .map(mappingRowToCard);
}

let setSizeMemo: { at: number; sizes: Promise<Map<string, number>> } | null = null;

/**
 * Highest collector number per set, for sets the catalog holds nearly whole.
 * Promo and subset "sets" are sparse, so their highest number says nothing
 * about a printed total and they are left out.
 */
async function pokemonSetSizes(): Promise<Map<string, number>> {
  const now = Date.now();
  if (!setSizeMemo || now - setSizeMemo.at > CANDIDATE_CACHE_MS) {
    const sizes = dbAll<{ setId: string; maxNumber: number | null; numbers: number }>(
      `SELECT setId,
              MAX(CAST(cardNumber AS INTEGER)) AS maxNumber,
              COUNT(DISTINCT CAST(cardNumber AS INTEGER)) AS numbers
       FROM card_mappings
       GROUP BY setId`
    )
      .then((rows) => {
        const map = new Map<string, number>();
        for (const row of rows) {
          const max = Number(row.maxNumber);
          if (!Number.isFinite(max) || max < 20 || max > 1_000) continue;
          if (row.numbers / max < 0.8) continue;
          map.set(row.setId, max);
        }
        return map;
      })
      .catch(() => new Map<string, number>());
    setSizeMemo = { at: now, sizes };
  }
  return setSizeMemo.sizes;
}

async function withSetSizes<T extends CatalogCardRef>(cards: T[]): Promise<T[]> {
  if (cards.length === 0) return cards;
  const sizes = await pokemonSetSizes();
  return cards.map((card) => ({ ...card, setMaxNumber: sizes.get(card.setId) ?? null }));
}

async function loadOnePieceCandidates(limit: number): Promise<CandidateCard[]> {
  const rows = await dbAll<{
    catalogId: string;
    cardName: string;
    setId: string;
    setName: string;
    cardSetId: string;
    rarity: string | null;
    imageUrl: string | null;
    marketPrice: number | null;
  }>(
    `SELECT catalogId, cardName, setId, setName, cardSetId, rarity, imageUrl, marketPrice
     FROM onepiece_catalog
     WHERE marketPrice >= ? AND marketPrice <= ?
       AND COALESCE(cardSetId, '') != ''
     ORDER BY marketPrice DESC
     LIMIT ?`,
    [15, 400, Math.max(limit, 40)]
  );
  return rows.map((row) => ({
    cardId: row.catalogId,
    cardName: row.cardName,
    setId: row.setId,
    setName: row.setName,
    cardNumber: row.cardSetId,
    rarity: row.rarity,
    variantKey: 'normal',
    uniqueIdentifier: row.catalogId,
    language: 'en',
    imageSmall: row.imageUrl,
    imageLarge: row.imageUrl,
    marketHint: row.marketPrice ?? undefined,
  }));
}

async function loadOnePieceCardTargets(cardId: string): Promise<CandidateCard[]> {
  const row = await dbGet<{
    catalogId: string;
    cardName: string;
    setId: string;
    setName: string;
    cardSetId: string;
    rarity: string | null;
    imageUrl: string | null;
    marketPrice: number | null;
  }>(
    `SELECT catalogId, cardName, setId, setName, cardSetId, rarity, imageUrl, marketPrice
     FROM onepiece_catalog WHERE catalogId = ?`,
    [cardId]
  );
  if (!row) return [];
  return [
    {
      cardId: row.catalogId,
      cardName: row.cardName,
      setId: row.setId,
      setName: row.setName,
      cardNumber: row.cardSetId,
      rarity: row.rarity,
      variantKey: 'normal',
      uniqueIdentifier: row.catalogId,
      language: 'en',
      imageSmall: row.imageUrl,
      imageLarge: row.imageUrl,
      marketHint: row.marketPrice ?? undefined,
    },
  ];
}

const onePieceLookupMemo = new Map<string, Promise<CatalogCardRef[]>>();

async function lookupOnePieceByNumber(cardSetId: string): Promise<CatalogCardRef[]> {
  const memoKey = cardSetId.toUpperCase();
  const cached = onePieceLookupMemo.get(memoKey);
  if (cached) return cached;
  const pending = lookupOnePieceByNumberUncached(memoKey);
  onePieceLookupMemo.set(memoKey, pending);
  return pending;
}

async function lookupOnePieceByNumberUncached(cardSetId: string): Promise<CatalogCardRef[]> {
  const rows = await dbAll<{
    catalogId: string;
    cardName: string;
    setId: string;
    setName: string;
    cardSetId: string;
    rarity: string | null;
    imageUrl: string | null;
  }>(
    `SELECT catalogId, cardName, setId, setName, cardSetId, rarity, imageUrl
     FROM onepiece_catalog
     WHERE UPPER(cardSetId) = ?
     LIMIT 60`,
    [cardSetId.toUpperCase()]
  );
  return rows.map((row) => ({
    cardId: row.catalogId,
    cardName: row.cardName,
    setId: row.setId,
    setName: row.setName,
    cardNumber: row.cardSetId,
    rarity: row.rarity,
    variantKey: 'normal',
    uniqueIdentifier: row.catalogId,
    language: 'en',
    imageSmall: row.imageUrl,
    imageLarge: row.imageUrl,
  }));
}

function buildSearchQuery(card: CandidateCard, game: DealGame): string {
  const name = card.matchName || card.cardName;
  const finish = game === 'pokemon' ? pcFinishSearchTerms(card.variantKey) : '';
  const gameWord = game === 'onepiece' ? 'One Piece' : 'Pokemon';
  return [
    gameWord,
    name,
    card.setName,
    card.cardNumber ? `#${card.cardNumber}` : '',
    finish,
    card.gradedSearch ? 'PSA 10' : '',
  ]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const POKEMON_DISCOVERY_POOL = [
  'Pokemon TCG',
  'Pokemon VMAX',
  'Pokemon VSTAR',
  'Pokemon illustration rare',
  'Pokemon special illustration rare',
  'Pokemon alt art',
  'Pokemon gold star',
  'Pokemon full art',
  'Pokemon secret rare',
  'Pokemon rainbow rare',
  'Pokemon 1st edition holo',
  'Pokemon trainer gallery',
  'Pokemon promo holo',
  'Pokemon shining',
  'Pokemon radiant rare',
  'Pokemon character rare',
];

const ONEPIECE_DISCOVERY_POOL = [
  'One Piece TCG',
  'One Piece alternate art',
  'One Piece manga rare',
  'One Piece SEC',
  'One Piece SP card',
  'One Piece parallel',
  'One Piece treasure rare',
  'One Piece super rare',
  'One Piece leader alternate',
  'One Piece promo foil',
];

interface CrawlQuery {
  query: string;
  sort: 'newlyListed' | 'price' | 'endingSoonest';
  buyingOptions: 'FIXED_PRICE' | 'AUCTION' | 'ALL';
  priceMin?: number;
  priceMax?: number;
  targets?: CandidateCard[] | null;
}

type ScanMode = 'full' | 'quick';

interface CrawlState {
  key: string;
  mode: ScanMode;
  /** Quick scans stop paging newest-first searches once listings are older than this. */
  newSinceMs: number | null;
  /** When the full scan behind this pool started; quick scans carry it forward. */
  fullStartedAt: number;
  browseCalls: number;
  /** Quick scans report the previous scan's counts plus the listings that are new. */
  baseScanned: number;
  baseFetched: number;
  newListings: number;
  game: DealGame;
  cardId?: string;
  listingType: DealListingTypeFilter;
  generation: number;
  running: boolean;
  done: boolean;
  error: EbaySearchError | null;
  listingsSeen: Set<string>;
  listingsFetched: number;
  listingsScanned: number;
  ebayTotal: number | null;
  queriesDone: number;
  queriesTotal: number;
  queryLabel: string | null;
  queryOffset: number;
  queryReachable: number | null;
  queryPageStart: number;
  scannedAtPageStart: number;
  startedAt: number;
  updatedAt: number;
  /** Searches whose eBay total is already in `ebayTotal`, so a resume does not add it twice. */
  totalsCounted?: number;
}

const PRICE_BANDS: Array<{ min: number; max?: number }> = [
  { min: 10, max: 25 },
  { min: 25, max: 50 },
  { min: 50, max: 100 },
  { min: 100, max: 250 },
  { min: 250, max: 500 },
  { min: 500, max: 2000 },
  { min: 2000 },
  { min: 0, max: 10 },
];

const crawlStates = new Map<string, CrawlState>();
const crawlRuns = new Map<string, Promise<void>>();
const lastScanPersistAt = new Map<string, number>();
const scheduledStarts = new Map<string, ReturnType<typeof setTimeout>>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rate-limit waits must notice a refresh that replaced this crawl. */
async function sleepWhileCurrent(state: CrawlState, ms: number): Promise<void> {
  let left = Math.max(0, ms);
  while (left > 0 && state.running && crawlStates.get(state.key) === state) {
    const slice = Math.min(1000, left);
    await sleep(slice);
    left -= slice;
  }
}

function marketplaceQueryPlan(game: DealGame, listingType: DealListingTypeFilter): CrawlQuery[] {
  const gameWord = game === 'onepiece' ? 'One Piece' : 'Pokemon';
  const plan: CrawlQuery[] = [];
  const includeBin = listingType !== 'auction';
  const includeAuction = listingType !== 'bin';

  // BIN first: those listings can actually clear the deal bar. Auctions and
  // discovery queries come after so a rate limit doesn't burn the budget on
  // $0–$10 junk and keyword extras.
  if (includeBin) {
    for (const band of PRICE_BANDS) {
      plan.push({
        query: gameWord,
        sort: 'newlyListed',
        buyingOptions: 'FIXED_PRICE',
        priceMin: band.min,
        priceMax: band.max,
      });
    }
  }
  if (includeAuction) {
    for (const band of PRICE_BANDS) {
      plan.push({
        query: gameWord,
        sort: 'endingSoonest',
        buyingOptions: 'AUCTION',
        priceMin: band.min,
        priceMax: band.max,
      });
    }
  }

  const extras = game === 'onepiece' ? ONEPIECE_DISCOVERY_POOL : POKEMON_DISCOVERY_POOL;
  for (const query of extras) {
    plan.push({
      query,
      sort: 'newlyListed',
      buyingOptions:
        listingType === 'bin' ? 'FIXED_PRICE' : listingType === 'auction' ? 'AUCTION' : 'ALL',
    });
  }

  if (game === 'pokemon') {
    for (const query of ['Pokemon PSA', 'Pokemon BGS', 'Pokemon CGC']) {
      plan.push({ query, sort: 'newlyListed', buyingOptions: 'ALL' });
    }
  }

  return plan;
}

async function cardWatchQueryPlan(game: DealGame, cardId: string): Promise<CrawlQuery[]> {
  const targets =
    game === 'onepiece'
      ? await loadOnePieceCardTargets(cardId)
      : await loadPokemonCardTargets(cardId);
  const englishTargets = targets.filter(isEnglishCatalogCard);
  if (englishTargets.length === 0) return [];
  return englishTargets.map((card) => ({
    query: buildSearchQuery(card, game),
    sort: 'newlyListed' as const,
    buyingOptions: 'ALL' as const,
    targets: englishTargets,
  }));
}

function emptyCrawlState(
  key: string,
  game: DealGame,
  cardId: string | undefined,
  listingType: DealListingTypeFilter,
  previous?: CrawlState
): CrawlState {
  const now = Date.now();
  const quick = Boolean(previous && quickScanEligible(previous, now));
  return {
    key,
    mode: quick ? 'quick' : 'full',
    newSinceMs: quick && previous ? previous.startedAt : null,
    fullStartedAt: quick && previous ? previous.fullStartedAt : now,
    browseCalls: 0,
    baseScanned: quick && previous ? reportedScanned(previous) : 0,
    baseFetched: quick && previous ? reportedFetched(previous) : 0,
    newListings: 0,
    game,
    cardId,
    listingType,
    generation: (crawlStates.get(key)?.generation ?? 0) + 1,
    running: true,
    done: false,
    error: null,
    listingsSeen: new Set(),
    listingsFetched: 0,
    listingsScanned: 0,
    ebayTotal: quick && previous ? previous.ebayTotal : null,
    queriesDone: 0,
    queriesTotal: cardId ? 0 : marketplaceQueryPlan(game, listingType).length,
    queryLabel: null,
    queryOffset: 0,
    queryReachable: null,
    queryPageStart: 0,
    scannedAtPageStart: 0,
    startedAt: now,
    updatedAt: now,
  };
}

/** Listings the pool now reflects, which for a quick scan includes the scan before it. */
function reportedScanned(state: CrawlState): number {
  return state.mode === 'quick' ? state.baseScanned + state.newListings : state.listingsScanned;
}

function reportedFetched(state: CrawlState): number {
  return state.mode === 'quick' ? state.baseFetched + state.newListings : state.listingsFetched;
}

/**
 * The marketplace pool can be topped up with only new listings when the last
 * scan finished cleanly and the full scan behind it is still inside the pool TTL.
 * Card watches are a handful of calls, so they always run in full.
 */
function quickScanEligible(previous: CrawlState, now: number): boolean {
  if (previous.cardId) return false;
  if (!previous.done || previous.running || previous.error) return false;
  if (reportedScanned(previous) === 0) return false;
  return now - previous.fullStartedAt < QUICK_SCAN_MAX_FULL_AGE_MS;
}

/**
 * In a quick scan, stop paging a search once this page reaches listings the
 * previous scan already covered. Newest-first searches stop at listings created
 * before that scan started; ending-soonest auctions stop past the bid horizon.
 */
function quickScanReachedKnownListings(
  state: CrawlState,
  query: CrawlQuery,
  listings: EbayListingSummary[]
): boolean {
  if (state.mode !== 'quick' || state.newSinceMs == null) return false;
  const last = listings[listings.length - 1];
  if (!last) return true;
  if (query.sort === 'endingSoonest') {
    const end = last.endDate ? Date.parse(last.endDate) : NaN;
    return Number.isFinite(end) && end - Date.now() > QUICK_SCAN_AUCTION_HOURS * 3_600_000;
  }
  const created = last.createdDate ? Date.parse(last.createdDate) : NaN;
  return Number.isFinite(created) && created < state.newSinceMs;
}

function describeCrawlQuery(query: CrawlQuery): string {
  const band =
    query.priceMin == null && query.priceMax == null
      ? null
      : query.priceMax == null
        ? `$${query.priceMin ?? 0}+`
        : `$${query.priceMin ?? 0}–$${query.priceMax}`;
  const kind =
    query.buyingOptions === 'FIXED_PRICE'
      ? 'Buy It Now'
      : query.buyingOptions === 'AUCTION'
        ? 'Auctions'
        : null;
  if (band && kind) return `${kind} · ${band}`;
  if (band) return band;
  return query.query;
}

function emptyScanProgress() {
  return {
    queriesDone: 0,
    queriesTotal: 0,
    queryLabel: null as string | null,
    queryOffset: 0,
    queryReachable: null as number | null,
    scanMode: 'full' as ScanMode,
  };
}

function scanProgressFromState(state: CrawlState) {
  return {
    queriesDone: state.queriesDone,
    queriesTotal: state.queriesTotal,
    queryLabel: state.queryLabel,
    queryOffset: state.queryOffset,
    queryReachable: state.queryReachable,
    scanMode: state.mode,
  };
}

async function evaluatePage(
  state: CrawlState,
  listings: EbayListingSummary[],
  targets: CandidateCard[] | null
): Promise<void> {
  const fresh = listings.filter((listing) => !state.listingsSeen.has(listing.listingId));
  for (const listing of fresh) state.listingsSeen.add(listing.listingId);
  state.listingsFetched += fresh.length;
  if (state.mode === 'quick' && state.newSinceMs != null) {
    const since = state.newSinceMs;
    state.newListings += fresh.filter((listing) => {
      const created = listing.createdDate ? Date.parse(listing.createdDate) : NaN;
      return Number.isFinite(created) && created >= since;
    }).length;
  }
  state.updatedAt = Date.now();

  await mapPool(fresh, 6, async (listing) => {
    if (!state.running) return null;
    try {
      const tally = tallyFor(state.key);
      const deal = await evaluateListing(listing, state.game, targets, undefined, (outcome) =>
        addOutcome(tally, outcome)
      );
      if (deal) {
        const sighting = await recordSighting({
          game: state.game,
          listingId: deal.listingId,
          sellerUsername: deal.sellerUsername,
          listingTitle: deal.listingTitle,
          cardId: deal.cardId,
          gradeLabel: deal.gradeLabel,
          seenAt: Date.now(),
        });
        if (sighting && sighting.relistCount > 0) {
          deal.relist = { previousListingIds: [sighting.firstListingId], basis: 'seen_before' };
        }
        if (state.cardId) {
          recentDealPool.set(cardPoolKey(state.game, state.cardId, deal.listingId), {
            deal,
            seenAt: Date.now(),
          });
        } else {
          mergeDealPool(state.game, [{ deal }]);
        }
      }
      return deal;
    } catch (err) {
      logger.warn('Deal evaluation failed', {
        listingId: listing.listingId,
        error: (err as Error).message,
      });
      return null;
    } finally {
      state.listingsScanned += 1;
      state.queryOffset = state.queryPageStart + (state.listingsScanned - state.scannedAtPageStart);
      state.updatedAt = Date.now();
    }
  });
  await persistScanCache(state);
}

async function fetchBrowsePage(
  query: CrawlQuery,
  offset: number,
  state: CrawlState
): Promise<{ listings: EbayListingSummary[]; total: number | null; error?: EbaySearchError }> {
  if (!state.running) return { listings: [], total: null };
  state.browseCalls += 1;
  noteBrowseCall(state.key, Date.now());
  const result = await searchEbayListings({
    query: query.query,
    limit: EBAY_BROWSE_PAGE_SIZE,
    offset,
    categoryId: CCG_INDIVIDUAL_CARDS_CATEGORY,
    buyingOptions: query.buyingOptions,
    sort: query.sort,
    priceMin: query.priceMin,
    priceMax: query.priceMax,
  });
  if (result.error) {
    state.error = result.error;
    state.updatedAt = Date.now();
  } else {
    state.error = null;
  }
  return result;
}

async function runMarketplaceCrawl(state: CrawlState): Promise<void> {
  rawMarketMemo.clear();
  pokemonLookupMemo.clear();
  onePieceLookupMemo.clear();

  const plan = state.cardId
    ? await cardWatchQueryPlan(state.game, state.cardId)
    : marketplaceQueryPlan(state.game, state.listingType);

  if (state.cardId && plan.length === 0) {
    state.error = null;
    state.done = true;
    state.running = false;
    state.updatedAt = Date.now();
    return;
  }

  // A crawl that was stopped by a quota or an outage picks up at the search it
  // stopped on. Starting over would spend the same Browse calls again.
  const resumeAt = Math.min(state.queriesDone, plan.length);
  const limits = crawlLimitsFor(state.key);
  state.queriesTotal = plan.length;
  state.queryLabel = null;
  state.queryOffset = 0;
  state.queryReachable = null;
  state.updatedAt = Date.now();

  logger.info('eBay marketplace crawl started', {
    game: state.game,
    cardId: state.cardId,
    mode: state.mode,
    queries: plan.length,
    resumeAt,
    trigger: crawlRun(state.key)?.trigger ?? 'page_open',
    generation: state.generation,
  });

  let rateLimitWaits = 0;
  let unavailableFailures = 0;
  let stopReason: CrawlStopReason | null = null;
  let budgetSpent = false;
  for (let index = resumeAt; index < plan.length; index += 1) {
    if (!state.running) break;
    if (state.browseCalls >= limits.maxBrowseCalls) {
      budgetSpent = true;
      break;
    }
    const query = plan[index];
    state.queryLabel = describeCrawlQuery(query);
    state.queryOffset = 0;
    state.queryReachable = null;
    state.updatedAt = Date.now();

    let offset = 0;
    let aborted = false;
    // The next page is requested while this one is evaluated, so the Browse
    // round trip and the catalog matching overlap instead of taking turns.
    let pending: ReturnType<typeof fetchBrowsePage> | null = fetchBrowsePage(query, offset, state);
    while (state.running && offset <= EBAY_BROWSE_MAX_OFFSET) {
      if (!pending && state.browseCalls >= limits.maxBrowseCalls) {
        budgetSpent = true;
        break;
      }
      const page: Awaited<ReturnType<typeof fetchBrowsePage>> = await (pending ??
        fetchBrowsePage(query, offset, state));
      pending = null;
      if (!state.running) {
        aborted = true;
        break;
      }
      if (page.error === 'rate_limited') {
        const cooldownMs = (await getEbayCooldownInfo()).remainingMs;
        const decision = rateLimitDecision({ cooldownMs, waitsSoFar: rateLimitWaits, limits });
        if (decision.action === 'stop') {
          stopReason = 'quota';
          break;
        }
        rateLimitWaits += 1;
        logger.warn('eBay marketplace crawl backing off', {
          game: state.game,
          waitMs: decision.waitMs,
          scanned: state.listingsScanned,
        });
        await sleepWhileCurrent(state, decision.waitMs);
        continue;
      }
      if (page.error === 'unavailable') {
        unavailableFailures += 1;
        const decision = unavailableDecision({ failures: unavailableFailures, limits });
        if (decision.action === 'stop') {
          stopReason = 'unavailable';
          break;
        }
        await sleepWhileCurrent(state, decision.waitMs);
        continue;
      }
      rateLimitWaits = 0;
      unavailableFailures = 0;
      if (page.error && page.listings.length === 0) break;
      if (page.total != null && offset === 0 && index >= (state.totalsCounted ?? 0)) {
        const reachable = Math.min(page.total, EBAY_BROWSE_MAX_OFFSET);
        state.queryReachable = reachable;
        if (state.mode === 'full') state.ebayTotal = (state.ebayTotal ?? 0) + reachable;
        state.totalsCounted = index + 1;
      }
      if (page.listings.length === 0) break;
      state.queryPageStart = offset;
      state.scannedAtPageStart = state.listingsScanned;
      state.queryOffset = offset;
      const nextOffset = offset + page.listings.length;
      const wantsMore =
        page.listings.length >= EBAY_BROWSE_PAGE_SIZE &&
        nextOffset < EBAY_BROWSE_MAX_OFFSET &&
        !quickScanReachedKnownListings(state, query, page.listings);
      const pagesRead = Math.floor(offset / EBAY_BROWSE_PAGE_SIZE) + 1;
      const withinBudget =
        pagesRead < limits.maxPagesPerQuery && state.browseCalls < limits.maxBrowseCalls;
      // Deeper pages exist and were left unread: the feed says so.
      if (wantsMore && !withinBudget) markCrawlTruncated(state.key);
      const more = wantsMore && withinBudget;
      if (more) {
        pending = fetchBrowsePage(query, nextOffset, state);
        // Awaited on the next pass; this only keeps an abort from leaving it unhandled.
        pending.catch(() => undefined);
      }
      await evaluatePage(state, page.listings, query.targets ?? null);
      if (state.running) {
        state.queryOffset = Math.min(state.queryReachable ?? nextOffset, nextOffset);
      }
      if (!more) break;
      offset = nextOffset;
    }

    if (aborted || !state.running || stopReason || budgetSpent) break;
    state.queriesDone = index + 1;
    state.updatedAt = Date.now();
  }

  if (budgetSpent) markCrawlTruncated(state.key);
  if (stopReason && crawlStates.get(state.key) === state) {
    // Stop, do not wait: a quota window can be an hour long. The next reader
    // after it closes resumes from `queriesDone`.
    state.running = false;
    state.error = stopReason === 'quota' ? 'rate_limited' : 'unavailable';
    markCrawlStopped(state.key, stopReason, Date.now());
  }

  if (crawlStates.get(state.key) !== state) {
    logger.info('eBay marketplace crawl superseded', {
      game: state.game,
      generation: state.generation,
    });
    return;
  }
  if (!state.running) {
    state.updatedAt = Date.now();
    await persistScanCache(state, true);
    logger.info('eBay marketplace crawl paused', {
      game: state.game,
      cardId: state.cardId,
      scanned: state.listingsScanned,
      generation: state.generation,
    });
    return;
  }

  state.running = false;
  state.done = true;
  state.error = null;
  state.updatedAt = Date.now();
  // Started before the first await, so a reader arriving now already sees this crawl as the snapshot.
  const savingSnapshot = saveFeedSnapshot<DealCardPayload>({
    key: state.key,
    game: state.game,
    cardId: state.cardId ?? null,
    startedAt: state.startedAt,
    completedAt: state.updatedAt,
    scanMode: state.mode,
    trigger: crawlRun(state.key)?.trigger ?? 'page_open',
    truncated: crawlRun(state.key)?.truncated ?? false,
    listingsScanned: reportedScanned(state),
    listingsFetched: reportedFetched(state),
    tally: tallyFor(state.key),
    entries: poolEntriesForState(state),
  });
  await persistScanCache(state, true);
  await savingSnapshot;
  logger.info('eBay marketplace crawl finished', {
    game: state.game,
    cardId: state.cardId,
    mode: state.mode,
    minutes: Math.round((state.updatedAt - state.startedAt) / 6_000) / 10,
    browseCalls: state.browseCalls,
    fetched: state.listingsFetched,
    scanned: state.listingsScanned,
    newListings: state.newListings,
    generation: state.generation,
  });
}

function startCrawl(state: CrawlState): void {
  const run = runMarketplaceCrawl(state)
    .catch((err) => {
      logger.error('eBay marketplace crawl crashed', { error: (err as Error).message });
      if (crawlStates.get(state.key) !== state) return;
      state.error = 'unavailable';
      state.running = false;
      state.done = true;
      void persistScanCache(state, true);
    })
    .finally(() => {
      if (crawlRuns.get(state.key) === run) crawlRuns.delete(state.key);
    });
  crawlRuns.set(state.key, run);
}

function maybeStartCrawl(state: CrawlState): void {
  if (crawlRuns.has(state.key)) return;
  const existing = scheduledStarts.get(state.key);
  if (existing) {
    clearTimeout(existing);
    scheduledStarts.delete(state.key);
  }
  const cooldown = Promise.race([
    getEbayCooldownRemainingMs(),
    // A stuck database read must not leave the crawl "scanning" with a frozen clock.
    new Promise<number>((resolve) => {
      const timer = setTimeout(() => resolve(0), 5_000);
      timer.unref?.();
    }),
  ]);
  void cooldown
    .then((wait) => {
      if (!state.running || state.done || crawlRuns.has(state.key)) return;
      if (wait <= 0) {
        startCrawl(state);
        return;
      }
      if (wait > MAX_START_DELAY_MS) {
        // A quota window opened between the reader's request and this start.
        state.running = false;
        state.error = 'rate_limited';
        state.updatedAt = Date.now();
        markCrawlStopped(state.key, 'quota', Date.now());
        return;
      }
      if (wait > 5_000) state.error = 'rate_limited';
      state.updatedAt = Date.now();
      logger.info('Delaying eBay crawl until Browse cooldown ends', {
        key: state.key,
        waitMs: wait,
      });
      const timer = setTimeout(() => {
        scheduledStarts.delete(state.key);
        if (!state.running || state.done || crawlRuns.has(state.key)) return;
        startCrawl(state);
      }, wait + 3_000);
      scheduledStarts.set(state.key, timer);
    })
    .catch((err) => {
      logger.warn('eBay crawl could not read Browse cooldown', {
        error: (err as Error).message,
      });
      if (!state.running || state.done || crawlRuns.has(state.key)) return;
      startCrawl(state);
    });
}

/**
 * Start this state, or start it when the crawl it replaced finishes.
 * maybeStartCrawl no-ops while crawlRuns still holds the previous promise, and a
 * later poll only restarts when running is false — so a refresh during an
 * in-flight scan used to leave the new state "scanning" forever.
 */
function queueCrawl(state: CrawlState): void {
  const inFlight = crawlRuns.get(state.key);
  if (!inFlight) {
    maybeStartCrawl(state);
    return;
  }
  const released = inFlight.then(
    () => undefined,
    () => undefined
  );
  // A Browse call that never settles used to leave the replacement scan waiting
  // forever, still marked running, with the progress clock stuck.
  const giveUp = new Promise<void>((resolve) => setTimeout(resolve, 35_000));
  void Promise.race([released, giveUp]).then(() => {
    if (crawlStates.get(state.key) !== state || !state.running || state.done) return;
    if (crawlRuns.get(state.key) === inFlight) crawlRuns.delete(state.key);
    if (crawlRuns.has(state.key) || scheduledStarts.has(state.key)) return;
    maybeStartCrawl(state);
  });
}

interface EnsuredCrawl {
  state: CrawlState;
  refresh: RefreshOutcome;
}

const ensureChains = new Map<string, Promise<unknown>>();

/**
 * Readers of one feed are handled one at a time. Twenty people opening the
 * page in the same instant used to each see "no crawl yet" and each start one.
 */
function ensureMarketplaceCrawl(query: DealQuery): Promise<EnsuredCrawl> {
  const key = cacheKey(query.game, query.cardId);
  const previous = ensureChains.get(key) ?? Promise.resolve();
  const run = previous.then(
    () => ensureMarketplaceCrawlLocked(query, key),
    () => ensureMarketplaceCrawlLocked(query, key)
  );
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  ensureChains.set(key, tail);
  void tail.then(() => {
    if (ensureChains.get(key) === tail) ensureChains.delete(key);
  });
  return run;
}

function launchCrawl(
  key: string,
  query: DealQuery,
  trigger: CrawlTrigger,
  previous: CrawlState | undefined,
  now: number
): CrawlState {
  const state = emptyCrawlState(key, query.game, query.cardId, 'all', previous);
  beginCrawlRun(key, trigger, now);
  // A quick scan adds to the full scan it tops up; a full scan counts from zero.
  if (state.mode === 'full') resetTally(key);
  crawlStates.set(key, state);
  queueCrawl(state);
  return state;
}

async function ensureMarketplaceCrawlLocked(query: DealQuery, key: string): Promise<EnsuredCrawl> {
  const cooldownMs = (await getEbayCooldownInfo()).remainingMs;
  let state = crawlStates.get(key) ?? (await hydrateScanCache(key)) ?? undefined;
  const now = Date.now();
  let refresh: RefreshOutcome = NO_REFRESH;

  if (query.refresh) {
    const active = Boolean(
      state && ((state.running && !state.done) || crawlRuns.has(key) || scheduledStarts.has(key))
    );
    refresh = refreshDecision({
      active,
      cooldownMs,
      lastFinishedAt: state?.done ? state.updatedAt : null,
      now,
      full: Boolean(query.fullRescan),
    });
    if (refresh.accepted) {
      const trigger: CrawlTrigger = query.fullRescan ? 'user_full' : 'user_refresh';
      return {
        state: launchCrawl(key, query, trigger, query.fullRescan ? undefined : state, now),
        refresh,
      };
    }
    // Not accepted: the request is served like any other reader's, joining the
    // crawl that is running or waiting out the cooldown with everyone else.
  }

  if (!state) {
    if (pageOpenCrawlAllowed({ cooldownMs, now })) {
      return { state: launchCrawl(key, query, 'page_open', undefined, now), refresh };
    }
    // eBay asked us to wait, or page opens have spent their Browse calls for
    // the day. Nothing is started; the reader is told why and until when.
    state = emptyCrawlState(key, query.game, query.cardId, 'all');
    state.running = false;
    state.error = cooldownMs > 0 ? 'rate_limited' : null;
    beginCrawlRun(key, 'page_open', now);
    markCrawlStopped(key, 'quota', now);
    resetTally(key);
    crawlStates.set(key, state);
    return { state, refresh };
  }

  if (state.done && !state.running) {
    // Coming back to Deals tops the feed up with listings posted since the last crawl.
    if (
      !crawlRuns.has(key) &&
      !scheduledStarts.has(key) &&
      autoRevalidateDue({ finishedAt: state.updatedAt, cooldownMs, now })
    ) {
      return { state: launchCrawl(key, query, 'page_open', state, now), refresh };
    }
    return { state, refresh };
  }

  if (!state.running && !state.done) {
    const stoppedAt = crawlRun(key)?.stoppedAt ?? state.updatedAt;
    if (
      resumeAllowed({ error: state.error, stoppedAt, cooldownMs, now }) &&
      !crawlRuns.has(key) &&
      !scheduledStarts.has(key)
    ) {
      if (!crawlRun(key)) beginCrawlRun(key, 'page_open', now);
      markCrawlResumed(key);
      state.running = true;
      state.error = null;
      state.updatedAt = now;
      queueCrawl(state);
    }
  } else if (state.running && !state.done && !crawlRuns.has(key) && !scheduledStarts.has(key)) {
    queueCrawl(state);
  }

  return { state, refresh };
}

function dealsFromPool(game: DealGame, cardId?: string): EvaluatedListing[] {
  const now = Date.now();
  const prefix = cardId ? `c:${game}:${cardId}:` : `m:${game}:`;
  const out: EvaluatedListing[] = [];
  for (const [key, value] of recentDealPool) {
    if (!key.startsWith(prefix)) continue;
    const ended = value.deal.hoursRemaining != null && value.deal.hoursRemaining < 0;
    if (ended || now - value.seenAt > POOL_TTL_MS) {
      recentDealPool.delete(key);
      continue;
    }
    out.push({ deal: { ...value.deal, lastSeenAt: new Date(value.seenAt).toISOString() } });
  }
  return out.sort((a, b) => b.deal.dealScore - a.deal.dealScore);
}

const rawMarketMemo = new Map<
  string,
  Promise<{
    value: number;
    source: string;
    updatedAt: string | null;
    volume: number | null;
  } | null>
>();

async function resolveRawMarket(card: CatalogCardRef): Promise<{
  value: number;
  source: string;
  updatedAt: string | null;
  volume: number | null;
} | null> {
  const memoKey = card.uniqueIdentifier;
  const cached = rawMarketMemo.get(memoKey);
  if (cached) return cached;
  const pending = resolveRawMarketUncached(card);
  rawMarketMemo.set(memoKey, pending);
  return pending;
}

async function resolveRawMarketUncached(card: CatalogCardRef): Promise<{
  value: number;
  source: string;
  updatedAt: string | null;
  volume: number | null;
} | null> {
  if (card.uniqueIdentifier.includes('::')) {
    const row = await dbGet<{
      marketPrice: number | null;
      date: string | null;
      source: string | null;
    }>(
      `SELECT marketPrice, date, source FROM onepiece_price_history
       WHERE catalogId = ? AND marketPrice > 0
       ORDER BY date DESC LIMIT 1`,
      [card.cardId]
    );
    if (row?.marketPrice && row.marketPrice > 0) {
      return {
        value: row.marketPrice,
        source: `TCGTracker canonical raw price (${row.source || 'optcg'})`,
        updatedAt: row.date,
        volume: null,
      };
    }
    const catalog = await dbGet<{ marketPrice: number | null }>(
      `SELECT marketPrice FROM onepiece_catalog WHERE catalogId = ?`,
      [card.cardId]
    );
    if (catalog?.marketPrice && catalog.marketPrice > 0) {
      return {
        value: catalog.marketPrice,
        source: 'TCGTracker canonical raw price (optcg)',
        updatedAt: null,
        volume: null,
      };
    }
    return null;
  }

  const family = expectedPcFinishFamily(card.variantKey || 'normal');
  const checked = await getUsdRawPriceForCard(card.cardId, { family });
  const canonical = await getLatestCanonicalPrice(card.uniqueIdentifier);
  const canonicalUsable =
    canonical &&
    canonical.price > 0 &&
    canonical.source !== 'cardmarket' &&
    !isCardmarketVariant(card.variantKey, card.uniqueIdentifier) &&
    isSelfConsistentQuote(canonical.price, canonical.lowPrice);

  // The matched finish's own quote is wrong (Cardmarket euros, a market far
  // under its own low, or a quarter of PriceCharting's ungraded price): use
  // the card-level USD price that passed those checks instead.
  if (
    checked &&
    (!canonicalUsable ||
      checked.replacedByPriceCharting ||
      (canonical && canonical.price < checked.price * MIN_RAW_TO_PC_UNGRADED_RATIO))
  ) {
    return {
      value: checked.price,
      source: checked.replacedByPriceCharting
        ? 'TCGTracker raw price (PriceCharting ungraded; TCGplayer quote failed checks)'
        : `TCGTracker canonical raw price (${checked.source})`,
      updatedAt: checked.date,
      volume: null,
    };
  }
  if (!canonical || !canonicalUsable) return null;

  const plateau = await rawPricePlateau(card.uniqueIdentifier, canonical.price);
  const quoteAgeDays = canonical.date ? daysBetween(canonical.date) : null;
  if (
    !isReliableMarketQuote({
      source: canonical.source,
      volume: canonical.volume,
      quoteAgeDays,
      plateauDays: plateau.days,
      price: canonical.price,
    })
  ) {
    return null;
  }

  return {
    value: canonical.price,
    source: `TCGTracker canonical raw price (${canonical.source})`,
    updatedAt: plateau.startedAt || canonical.date,
    volume: canonical.volume,
  };
}

async function rawPricePlateau(
  uniqueIdentifier: string,
  price: number
): Promise<{ startedAt: string | null; days: number | null }> {
  const lastDifferent = await dbGet<{ date: string | null }>(
    `SELECT MAX(date) AS date FROM canonical_price_history
     WHERE uniqueIdentifier = ? AND ABS(price - ?) > 0.005`,
    [uniqueIdentifier, price]
  );
  const start = await dbGet<{ date: string | null }>(
    `SELECT MIN(date) AS date FROM canonical_price_history
     WHERE uniqueIdentifier = ?
       AND ABS(price - ?) <= 0.005
       AND date > ?`,
    [uniqueIdentifier, price, lastDifferent?.date || '0000-01-01']
  );
  const startedAt = start?.date || null;
  return { startedAt, days: startedAt ? daysBetween(startedAt) : null };
}

export async function resolveGradedMarket(
  card: CatalogCardRef,
  grader: string,
  grade: string
): Promise<{
  value: number;
  source: string;
  updatedAt: string | null;
  soldListings: number;
  verified: boolean;
  matchScore: number | null;
  stale: boolean;
} | null> {
  const keys = gradedQuoteLookupKeys(card.variantKey);
  const rows = await dbAll<{
    variantKey: string;
    price: number | null;
    soldListings: number | null;
    fetchedAt: string;
    verified: number | null;
    matchScore: number | null;
    lastSoldDate: string | null;
    lastSoldPrice: number | null;
    listedLow: number | null;
    listedAvg: number | null;
    listedCount: number | null;
  }>(
    `SELECT variantKey, price, soldListings, fetchedAt, verified, matchScore,
            lastSoldDate, lastSoldPrice, listedLow, listedAvg, listedCount
     FROM graded_prices
     WHERE cardId = ? AND LOWER(grader) = ? AND LOWER(grade) = ?
       AND variantKey IN (${keys.map(() => '?').join(', ')})
       AND COALESCE(verified, 0) = 1`,
    [card.cardId, grader.toLowerCase(), grade.toLowerCase(), ...keys]
  );
  const row = pickFreshestGradedQuote(rows, card.variantKey);
  if (!row || row.price == null || !(row.price > 0)) return null;
  const quoteAgeDays = gradedQuoteAgeDays(row.fetchedAt);
  if (quoteAgeDays != null && quoteAgeDays > MAX_PRICE_AGE_DAYS) return null;

  const enriched: GradedPrice = enrichGradedPrice({
    grader,
    grade,
    price: row.price,
    soldListings: row.soldListings || 0,
    lastSoldDate: row.lastSoldDate,
    lastSoldPrice: row.lastSoldPrice,
    listedLow: row.listedLow,
    listedAvg: row.listedAvg,
    listedCount: row.listedCount,
  });

  const ageHours = hoursSince(row.fetchedAt.includes('T') ? row.fetchedAt : `${row.fetchedAt}Z`);
  return {
    value: enriched.price as number,
    source:
      enriched.marketMarkReason === 'guide_above_last_sale'
        ? `${grader.toUpperCase()} ${grade} last sale (PriceCharting guide ran far above it)`
        : `${grader.toUpperCase()} ${grade} reference`,
    updatedAt: row.fetchedAt,
    soldListings: row.soldListings || 0,
    verified: row.verified === 1,
    matchScore: row.matchScore,
    stale: ageHours != null && ageHours > 24,
  };
}

/** The catalog prints a listing could be: the watched card's, or every print with its number. */
async function candidatesForListing(
  listing: EbayListingSummary,
  description: string,
  game: DealGame,
  targets: CandidateCard[] | null
): Promise<CatalogCardRef[]> {
  if (targets && targets.length > 0) {
    return game === 'pokemon' ? withSetSizes(targets) : targets;
  }
  const parsed = parseEbayListingTitle(listing.title, description, {
    itemCountry: listing.itemCountry,
  });
  const number = lookupNumberFor(parsed, game);
  if (!number) return [];
  if (game === 'onepiece') return lookupOnePieceByNumber(number);
  return withSetSizes(await lookupPokemonByNumber(number, 'en'));
}

/**
 * Score one listing. Returns the deal, or null when the listing is not one we
 * can price; `onOutcome` is told which of those it was, so a crawl can say why
 * a feed is empty.
 */
export async function evaluateListing(
  listing: EbayListingSummary,
  game: DealGame,
  targets: CandidateCard[] | null,
  desiredAuctionMargin: number | undefined,
  onOutcome?: (outcome: ListingOutcome) => void
): Promise<DealCardPayload | null> {
  const none = (outcome: ListingOutcome): null => {
    onOutcome?.(outcome);
    return null;
  };
  // Nothing here converts currency, and a pound is not a dollar.
  if ((listing.currency || 'USD').toUpperCase() !== 'USD') {
    return none({ kind: 'rejected', reason: 'non_usd_currency' });
  }
  const description = `${listing.shortDescription || ''} ${listing.conditionDescription || ''}`;
  const candidates = await candidatesForListing(listing, description, game, targets);
  const verdict = judgeListing(
    { title: listing.title, description, itemCountry: listing.itemCountry, game },
    candidates
  );
  if (verdict.decision === 'reject') {
    return none(
      verdict.reason === 'unmatched'
        ? { kind: 'unmatched' }
        : { kind: 'rejected', reason: verdict.reason }
    );
  }

  const { card, match, parsed } = verdict;
  const riskFlags: DealRiskFlag[] = [...parsed.riskFlags];

  if (match.languageMismatch) riskFlags.push('possible_japanese_english_mismatch');
  if (match.finishMismatch) riskFlags.push('possible_wrong_card');
  if (match.reprintRisk) riskFlags.push('possible_reprint');
  if (match.confidenceTier === 'low' || match.confidenceTier === 'unresolved') {
    riskFlags.push('low_match_confidence');
  }

  if (
    listing.sellerFeedbackScore != null &&
    (listing.sellerFeedbackScore < 5 ||
      (listing.sellerFeedbackPct != null && listing.sellerFeedbackPct < 90))
  ) {
    riskFlags.push('low_seller_feedback');
  }

  const dealCondition: DealCondition = parsed.isGraded ? 'graded' : 'raw';
  const rawCondition = parsed.isGraded
    ? null
    : parseRawCardCondition({
        title: listing.title,
        description: listing.shortDescription || listing.conditionDescription,
        ebayCondition: listing.condition,
        ebayConditionId: listing.conditionId,
        conditionDescriptors: listing.conditionDescriptors,
      });
  if (rawCondition?.condition === 'damaged' && !riskFlags.includes('possible_damaged')) {
    riskFlags.push('possible_damaged');
  }

  let marketValue: number | null = null;
  let marketSource = '';
  let marketUpdatedAt: string | null = null;
  let marketStale = false;
  let liquidityScore: number | null = null;
  let liquidityLabel: string | null = null;
  let nmMarketValue: number | null = null;
  let conditionFactor = 1;

  if (parsed.isGraded) {
    if (!parsed.grade) return none({ kind: 'rejected', reason: 'grade_unclear' });
    const graded = await resolveGradedMarket(card, parsed.grade.grader, parsed.grade.grade);
    // No price for this company and grade: another grade's price is not evidence for it.
    if (!graded) return none({ kind: 'rejected', reason: 'unpriced_grade' });
    marketValue = graded.value;
    marketSource = `TCGTracker ${graded.source}`;
    marketUpdatedAt = graded.updatedAt;
    marketStale = graded.stale;
    const liq = scoreLiquidity({
      soldListings: graded.soldListings,
      verified: graded.verified,
      stale: graded.stale,
      matchScore: graded.matchScore,
    });
    liquidityScore = liq.score;
    liquidityLabel = liq.label;
  } else {
    const raw = await resolveRawMarket(card);
    if (!raw) return none({ kind: 'no_market' });
    const ageDays = raw.updatedAt ? daysBetween(raw.updatedAt) : null;
    if (ageDays != null && ageDays > MAX_PRICE_AGE_DAYS) return none({ kind: 'no_market' });
    const adjusted = applyConditionToNmMarket(raw.value, rawCondition!);
    marketValue = adjusted.marketValue;
    nmMarketValue = adjusted.nmMarketValue;
    conditionFactor = adjusted.factor;
    marketSource =
      adjusted.factor < 1
        ? `${raw.source} · ${rawCondition!.label} (${Math.round(adjusted.factor * 100)}% of NM)`
        : raw.source;
    marketUpdatedAt = raw.updatedAt;
    marketStale = ageDays != null && ageDays > WARN_PRICE_AGE_DAYS;
    const liq = scoreLiquidity({
      soldListings: raw.volume,
      stale: marketStale,
      ageHours: ageDays != null ? ageDays * 24 : null,
    });
    liquidityScore = liq.score;
    liquidityLabel = liq.label;
  }

  // Shipping eBay did not state is not free. The comparison uses the standard
  // allowance so an unstated cost can never make a listing look cheaper.
  const shippingKnown = listing.shippingKnown !== false;
  const shippingForMath = shippingKnown
    ? listing.shipping
    : shippingAllowanceCents(parsed.isGraded) / 100;
  const economics = calculateDealEconomics(listing.listingPrice, shippingForMath, marketValue);
  if (!economics) return none({ kind: 'no_market' });

  const hoursRemaining = hoursUntil(listing.endDate);
  const liveAuction = isLiveAuction(listing.listingType, hoursRemaining);

  // A running auction's bid is supposed to sit far below market; that is not a red flag.
  if (!liveAuction && isUnusuallyLowPrice(economics.discountPercent, dealCondition)) {
    riskFlags.push('unusually_low_price');
  }

  const listingAgeHours = hoursSince(listing.createdDate);
  const breakdown = computeDealScore({
    discountPercent: economics.discountPercent,
    discountAmount: economics.discountAmount,
    marketValue: economics.marketValue,
    matchConfidence: match.confidence,
    liquidityScore,
    listingAgeHours,
    listingType: listing.listingType,
    hoursRemaining,
  });

  const margin =
    listing.listingType === 'auction'
      ? (desiredAuctionMargin ?? defaultAuctionMargin(dealCondition))
      : null;
  const maxBid =
    listing.listingType === 'auction' && margin != null
      ? calculateMaxBid(economics.marketValue, economics.shipping, margin)
      : null;

  const uniqueFlags = [...new Set(riskFlags)];
  const needsReview =
    verdict.reviewReasons.length > 0 ||
    hasSeriousRisk(uniqueFlags) ||
    uniqueFlags.includes('unusually_low_price') ||
    uniqueFlags.includes('possible_damaged') ||
    uniqueFlags.includes('possible_reprint') ||
    uniqueFlags.includes('possible_japanese_english_mismatch') ||
    match.confidence < DEFAULT_MIN_MATCH_CONFIDENCE;

  const feed = needsReview ? 'review' : 'deal';
  onOutcome?.({ kind: feed });
  return {
    listingId: listing.listingId,
    listingUrl: listing.url,
    listingTitle: listing.title,
    listingImage: listing.imageUrl || card.imageLarge || card.imageSmall || null,
    listingType: listing.listingType,
    condition: listing.condition,
    sellerUsername: listing.sellerUsername,
    sellerFeedbackPct: listing.sellerFeedbackPct,
    sellerFeedbackScore: listing.sellerFeedbackScore,
    listingPrice: economics.listingPrice,
    shipping: economics.shipping,
    allInCost: economics.allInCost,
    currency: listing.currency,
    endDate: listing.endDate,
    hoursRemaining,
    liveAuction,
    cardId: card.cardId,
    uniqueIdentifier: card.uniqueIdentifier,
    cardName: card.cardName,
    setId: card.setId,
    setName: card.setName,
    cardNumber: card.cardNumber || null,
    rarity: card.rarity || null,
    language: parsed.language === 'en' || parsed.language === 'unknown' ? 'en' : parsed.language,
    variantKey: card.variantKey || null,
    cardImage: card.imageSmall || card.imageLarge || null,
    dealCondition,
    gradeLabel: parsed.isGraded
      ? formatGradeLabel(parsed.grade, parsed.isGraded)
      : formatRawGradeLabel(rawCondition!),
    grader: parsed.grade?.grader || null,
    grade: parsed.grade?.grade || null,
    cardCondition: rawCondition?.condition || 'unknown',
    cardConditionLabel: parsed.isGraded
      ? formatGradeLabel(parsed.grade, parsed.isGraded)
      : rawCondition!.label,
    nmMarketValue,
    conditionFactor,
    marketValue: economics.marketValue,
    marketSource,
    marketUpdatedAt,
    marketStale,
    discountAmount: economics.discountAmount,
    discountPercent: economics.discountPercent,
    dealScore: breakdown.dealScore,
    scoreBreakdown: breakdown,
    matchConfidence: match.confidence,
    matchConfidenceTier: match.confidenceTier,
    matchEvidence: match.evidence,
    riskFlags: uniqueFlags,
    liquidityScore,
    liquidityLabel,
    maxBid,
    desiredAuctionMargin: margin,
    feed,
    shippingKnown,
    itemCountry: listing.itemCountry,
    listingCreatedAt: listing.createdDate,
    quantity: verdict.kind.quantity,
    reviewReasons: verdict.reviewReasons,
    matchChecks: [
      ...verdict.checks,
      ...(rawCondition
        ? [
            {
              field: 'condition' as const,
              // No stated condition: the card was priced as near mint.
              status:
                rawCondition.condition === 'unknown'
                  ? ('assumed' as const)
                  : ('confirmed' as const),
            },
          ]
        : []),
    ],
  };
}

/**
 * Pool entries keep the clock from when they were scanned. Re-read it so an auction
 * that has since entered its last hours is scored, flagged and shown as a deal.
 */
function withAuctionClock(deal: DealCardPayload): DealCardPayload {
  if (deal.listingType !== 'auction') return { ...deal, liveAuction: false };
  const hoursRemaining = hoursUntil(deal.endDate);
  const liveAuction = isLiveAuction('auction', hoursRemaining);
  if (liveAuction === deal.liveAuction && hoursRemaining === deal.hoursRemaining) return deal;
  const scoreBreakdown = computeDealScore({
    discountPercent: deal.discountPercent,
    discountAmount: deal.discountAmount,
    marketValue: deal.marketValue,
    matchConfidence: deal.matchConfidence,
    liquidityScore: deal.liquidityScore,
    listingAgeHours: null,
    listingType: 'auction',
    hoursRemaining,
  });
  let { riskFlags, feed } = deal;
  if (
    !liveAuction &&
    !riskFlags.includes('unusually_low_price') &&
    isUnusuallyLowPrice(deal.discountPercent, deal.dealCondition)
  ) {
    riskFlags = [...riskFlags, 'unusually_low_price'];
    feed = 'review';
  }
  return {
    ...deal,
    hoursRemaining,
    liveAuction,
    dealScore: scoreBreakdown.dealScore,
    scoreBreakdown,
    riskFlags,
    feed,
  };
}

/** Running auctions have no savings figure, so savings sorts put them last. */
const bySavings =
  (key: 'discountPercent' | 'discountAmount') => (a: DealCardPayload, b: DealCardPayload) =>
    Number(a.liveAuction) - Number(b.liveAuction) || b[key] - a[key];

function sortDeals(deals: DealCardPayload[], sort: DealSort): DealCardPayload[] {
  const copy = [...deals];
  switch (sort) {
    case 'discount_pct':
      return copy.sort(bySavings('discountPercent'));
    case 'savings':
      return copy.sort(bySavings('discountAmount'));
    case 'price':
      return copy.sort((a, b) => a.allInCost - b.allInCost);
    case 'market':
      return copy.sort((a, b) => b.marketValue - a.marketValue);
    case 'ending':
      return copy.sort((a, b) => {
        const ah = a.hoursRemaining;
        const bh = b.hoursRemaining;
        if (ah == null && bh == null) return b.dealScore - a.dealScore;
        if (ah == null) return 1;
        if (bh == null) return -1;
        return ah - bh;
      });
    default:
      return copy.sort((a, b) => b.dealScore - a.dealScore);
  }
}

function applyFilters(deals: DealCardPayload[], query: DealQuery): DealCardPayload[] {
  return deals.filter((deal) => {
    if (query.condition === 'raw' && deal.dealCondition !== 'raw') return false;
    if (query.condition === 'graded' && deal.dealCondition !== 'graded') return false;
    if (query.listingType === 'bin' && deal.listingType !== 'bin') return false;
    if (query.listingType === 'auction' && deal.listingType !== 'auction') return false;
    if (query.gradingCompany && deal.grader !== query.gradingCompany.toLowerCase()) return false;
    if (query.grade && (deal.grade || '').toLowerCase() !== query.grade.toLowerCase()) return false;
    if (
      query.set &&
      !deal.setName.toLowerCase().includes(query.set.toLowerCase()) &&
      deal.setId !== query.set
    ) {
      return false;
    }
    if (query.rarity && (deal.rarity || '').toLowerCase() !== query.rarity.toLowerCase())
      return false;
    if (listingIsNonEnglish(deal.listingTitle)) return false;
    if ((deal.language || 'en') !== 'en') return false;
    if (query.language && deal.language !== query.language) return false;
    if (query.freeShipping && (deal.shipping > 0 || deal.shippingKnown === false)) return false;
    if (query.minPrice != null && deal.allInCost < query.minPrice) return false;
    if (query.maxPrice != null && deal.allInCost > query.maxPrice) return false;

    const overrides: Partial<DealThresholds> = {};
    if (query.minDiscount != null) overrides.minDiscountPercent = query.minDiscount;
    if (query.minSavings != null) overrides.minSavings = query.minSavings;
    if (query.minMarketValue != null) overrides.minMarketValue = query.minMarketValue;
    if (query.cardId) {
      overrides.minDiscountPercent = query.minDiscount ?? 0;
      overrides.minSavings = query.minSavings ?? 0;
      overrides.minMarketValue = query.minMarketValue ?? 0;
    }

    return isEligibleDeal(
      {
        listingPrice: deal.listingPrice,
        shipping: deal.shipping,
        allInCost: deal.allInCost,
        marketValue: deal.marketValue,
        discountAmount: deal.discountAmount,
        discountPercent: deal.discountPercent,
      },
      deal.dealCondition,
      overrides
    );
  });
}

function summarize(deals: DealCardPayload[]): DealSummary {
  const priced = deals.filter((d) => !d.liveAuction);
  const best = priced[0] ?? null;
  const discounts = priced.map((d) => d.discountPercent);
  const savings = priced.reduce((sum, d) => sum + Math.max(0, d.discountAmount), 0);
  return {
    bestDeal: best,
    dealsFound: deals.length,
    medianDiscount: median(discounts),
    potentialSavings: Math.round(savings * 100) / 100,
  };
}

function dealPoolKey(game: DealGame, listingId: string, cardWatchId?: string): string {
  return cardWatchId ? cardPoolKey(game, cardWatchId, listingId) : marketPoolKey(game, listingId);
}

/**
 * Cached deals keep the market from whenever they were scanned. Graded quotes
 * move to a newer variant row without the listing being seen again, so re-read
 * the freshest quote before the feed is shown.
 */
async function repriceGradedDeals(
  deals: DealCardPayload[],
  game: DealGame,
  cardWatchId?: string
): Promise<DealCardPayload[]> {
  const englishDeals = deals.filter((deal) => {
    if (!listingIsNonEnglish(deal.listingTitle)) return true;
    recentDealPool.delete(dealPoolKey(game, deal.listingId, cardWatchId));
    return false;
  });
  const graded = englishDeals.filter(
    (deal) => deal.dealCondition === 'graded' && deal.grader && deal.grade
  );
  if (graded.length === 0) return englishDeals;

  const cardIds = [...new Set(graded.map((deal) => deal.cardId))];
  const rows: Array<{
    cardId: string;
    variantKey: string;
    grader: string;
    grade: string;
    price: number | null;
    fetchedAt: string;
  }> = [];
  for (let i = 0; i < cardIds.length; i += 400) {
    const slice = cardIds.slice(i, i + 400);
    const batch = await dbAll<{
      cardId: string;
      variantKey: string;
      grader: string;
      grade: string;
      price: number | null;
      fetchedAt: string;
    }>(
      `SELECT cardId, variantKey, grader, grade, price, fetchedAt
       FROM graded_prices
       WHERE COALESCE(verified, 0) = 1
         AND cardId IN (${slice.map(() => '?').join(', ')})`,
      slice
    );
    rows.push(...batch);
  }

  const byCard = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.cardId}|${row.grader.toLowerCase()}|${row.grade.toLowerCase()}`;
    const list = byCard.get(key);
    if (list) list.push(row);
    else byCard.set(key, [row]);
  }

  const out: DealCardPayload[] = [];
  for (const deal of englishDeals) {
    const poolKey = dealPoolKey(game, deal.listingId, cardWatchId);
    if (deal.dealCondition !== 'graded' || !deal.grader || !deal.grade) {
      out.push(deal);
      continue;
    }
    const candidates =
      byCard.get(`${deal.cardId}|${deal.grader.toLowerCase()}|${deal.grade.toLowerCase()}`) || [];
    const row = pickFreshestGradedQuote(candidates, deal.variantKey);
    const ageDays = row ? gradedQuoteAgeDays(row.fetchedAt) : null;
    if (!row || row.price == null || (ageDays != null && ageDays > MAX_PRICE_AGE_DAYS)) {
      recentDealPool.delete(poolKey);
      continue;
    }
    if (deal.marketUpdatedAt === row.fetchedAt && deal.marketValue === row.price) {
      out.push(deal);
      continue;
    }
    const economics = calculateDealEconomics(deal.listingPrice, deal.shipping, row.price);
    if (!economics) {
      recentDealPool.delete(poolKey);
      continue;
    }
    const breakdown = computeDealScore({
      discountPercent: economics.discountPercent,
      discountAmount: economics.discountAmount,
      marketValue: economics.marketValue,
      matchConfidence: deal.matchConfidence,
      liquidityScore: deal.liquidityScore,
      listingAgeHours: null,
      listingType: deal.listingType,
      hoursRemaining: deal.hoursRemaining,
    });
    const updated: DealCardPayload = {
      ...deal,
      listingPrice: economics.listingPrice,
      shipping: economics.shipping,
      allInCost: economics.allInCost,
      marketValue: economics.marketValue,
      marketUpdatedAt: row.fetchedAt,
      marketStale: ageDays != null && ageDays > 1,
      discountAmount: economics.discountAmount,
      discountPercent: economics.discountPercent,
      dealScore: breakdown.dealScore,
      scoreBreakdown: breakdown,
      maxBid:
        deal.listingType === 'auction' && deal.desiredAuctionMargin != null
          ? calculateMaxBid(economics.marketValue, economics.shipping, deal.desiredAuctionMargin)
          : deal.maxBid,
    };
    const existing = recentDealPool.get(poolKey);
    if (existing) recentDealPool.set(poolKey, { ...existing, deal: updated });
    out.push(updated);
  }
  return out;
}

const emptyCounts = (): FeedCounts => ({
  fetched: 0,
  scanned: 0,
  ...countsFromTally(emptyTally()),
  poolDeals: 0,
  poolReview: 0,
  eligible: 0,
  deals: 0,
  review: 0,
  duplicates: 0,
  expired: 0,
  hiddenByFilters: 0,
  dismissed: 0,
});

/** A response with nothing in it: eBay is not set up, the card is unknown, or the read failed. */
function idleResult(
  query: DealQuery,
  state: DealFeedState,
  meta: Pick<DealsResult['meta'], 'ebayConfigured' | 'error' | 'candidateStrategy'>
): DealsResult {
  const now = new Date().toISOString();
  return {
    deals: [],
    review: [],
    summary: summarize([]),
    meta: {
      ...meta,
      cached: false,
      fetchedAt: now,
      cacheExpiresAt: null,
      listingsScanned: 0,
      listingsFetched: 0,
      ebayTotal: null,
      scanning: false,
      ...emptyScanProgress(),
      state,
      stateDetail: { retryAt: null, stalledForMs: null, staleReason: null },
      cooldownReason: null,
      emptyReason: 'not_scanned_yet',
      counts: emptyCounts(),
      activeFilters: activeServerFilters(query),
      refresh: NO_REFRESH,
      crawl: null,
      snapshot: null,
      serverTime: now,
    },
  };
}

export async function getDeals(query: DealQuery, userId?: number): Promise<DealsResult> {
  // A fault here is not eBay being down, and an empty answer would replace the
  // deals a reader has on screen with zero listings. The route answers 500 and
  // the page keeps what it has, saying it could not load.
  return getDealsUnsafe(query, userId);
}

async function getDealsUnsafe(query: DealQuery, userId?: number): Promise<DealsResult> {
  await ensureSavedDealsTable();

  if (!isEbayBrowseConfigured()) {
    return idleResult(query, 'not_configured', {
      ebayConfigured: false,
      error: 'not_configured',
      candidateStrategy: 'ebay_not_configured',
    });
  }

  if (query.cardId) {
    const targets =
      query.game === 'onepiece'
        ? await loadOnePieceCardTargets(query.cardId)
        : await loadPokemonCardTargets(query.cardId);
    if (targets.length === 0) {
      return idleResult(query, 'fresh', {
        ebayConfigured: true,
        error: null,
        candidateStrategy: 'card_not_found',
      });
    }
  }

  const key = cacheKey(query.game, query.cardId);
  const { state: crawl, refresh } = await ensureMarketplaceCrawl(query);
  const cooldown = await getEbayCooldownInfo();
  const retryInMs = cooldown.remainingMs;
  const waitingOnEbay = retryInMs > 5_000 && crawl.running && crawl.listingsScanned === 0;
  const now = Date.now();
  // The crawl keeps working through this request's awaits. Its flags are read once, before
  // the snapshot, so the answer describes one moment: a crawl that finishes meanwhile reads
  // as still scanning (the reader asks again), never as done beside a snapshot read before
  // it finished, which would call a fresh feed stale.
  const flags = {
    running: crawl.running,
    done: crawl.done,
    error: crawl.error,
    updatedAt: crawl.updatedAt,
  };

  const snapshot = await loadFeedSnapshot<DealCardPayload>(key);
  // After a restart the running counts are gone; the last finished crawl's still describe the feed.
  if (snapshot && flags.done) restoreTally(key, snapshot.tally);
  const snapshotAgeMs = snapshot ? Math.max(0, now - snapshot.completedAt) : null;

  const pooled = dealsFromPool(query.game, query.cardId).map((e) => e.deal);
  // While a crawl works through the marketplace, or after the pool has aged
  // out, the last finished crawl stays browsable. Its listings are marked.
  const serveSnapshot =
    snapshot != null &&
    snapshotAgeMs != null &&
    snapshotAgeMs <= SNAPSHOT_SERVE_MAX_AGE_MS &&
    (!flags.done || pooled.length === 0);
  const pooledIds = new Set(pooled.map((deal) => deal.listingId));
  const carried: DealCardPayload[] = serveSnapshot
    ? snapshot.entries
        .filter((entry) => !pooledIds.has(entry.deal.listingId))
        .map((entry) => ({
          ...entry.deal,
          lastSeenAt: new Date(entry.seenAt).toISOString(),
          fromSnapshot: true,
        }))
    : [];

  const repriced = await repriceGradedDeals([...pooled, ...carried], query.game, query.cardId);
  const clocked = repriced.map((deal) => withAuctionClock(deal));
  const live = clocked.filter((d) => d.hoursRemaining == null || d.hoursRemaining >= 0);
  const expired = clocked.length - live.length;
  const deduped = dedupeListings(live, now);
  const all: DealCardPayload[] = deduped.kept;

  const dealRows = all.filter((d) => d.feed === 'deal');
  const reviewRows = all.filter((d) => d.feed === 'review');
  const dealFeed = applyFilters(dealRows, query);
  // What the default deal bar lets through, with none of this reader's filters.
  const eligible = applyFilters(dealRows, { game: query.game, cardId: query.cardId }).length;
  const reviewFeed = applyFilters(reviewRows, {
    ...query,
    minDiscount: query.minDiscount ?? 0,
    minSavings: query.minSavings ?? 0,
    minMarketValue: query.minMarketValue ?? 0,
  });
  const uniqueDeals = query.cardId ? dealFeed : pickBestDealPerCard(dealFeed);
  const uniqueReview = query.cardId ? reviewFeed : pickBestDealPerCard(reviewFeed);

  let savedIds = new Set<string>();
  let dismissedIds = new Set<string>();
  let verdicts = new Map<string, MatchVerdict>();
  if (userId) {
    savedIds = new Set(await listSavedListingIds(userId, query.game));
    dismissedIds = new Set(await listDismissedListingIds(userId, query.game));
    verdicts = await listVerdictsForUser(userId, query.game);
  }

  const decorate = (rows: DealCardPayload[]): DealCardPayload[] =>
    rows
      .filter((d) => !dismissedIds.has(d.listingId))
      .map((d) => ({
        ...d,
        saved: savedIds.has(d.listingId),
        yourVerdict: verdicts.get(d.listingId),
        money: computeDealMoney({
          listingPriceUsd: d.listingPrice,
          currency: d.currency,
          shippingUsd: d.shipping,
          shippingKnown: d.shippingKnown !== false,
          listingType: d.listingType,
          graded: d.dealCondition === 'graded',
          marketValueUsd: d.marketValue,
          taxRatePpm: query.taxRatePpm ?? null,
        }),
      }));

  const sort = query.sort || 'best';
  const deals = decorate(sortDeals(uniqueDeals, sort));
  const review = decorate(sortDeals(uniqueReview, sort));
  const strategy = query.cardId
    ? flags.done
      ? `card_watch:${query.cardId}`
      : `card_watch:${query.cardId}:running`
    : flags.done
      ? 'full_marketplace_crawl'
      : 'full_marketplace_crawl:running';

  const run = crawlRun(key);
  const servedDeals = [...deals, ...review].filter((d) => d.fromSnapshot).length;
  const { state, detail } = deriveFeedState({
    configured: true,
    scanning: flags.running,
    crawlDone: flags.done,
    error: flags.error,
    cooldownMs: retryInMs,
    updatedAt: flags.updatedAt,
    lastSuccessAt: snapshot?.completedAt ?? null,
    hasEarlierResults: serveSnapshot || crawl.mode === 'quick',
    stopped: run?.stopped ?? null,
    now,
  });
  const counts: FeedCounts = {
    fetched: reportedFetched(crawl),
    scanned: reportedScanned(crawl),
    ...countsFromTally(tallyFor(key)),
    poolDeals: dealRows.length,
    poolReview: reviewRows.length,
    eligible,
    deals: deals.length,
    review: review.length,
    duplicates: deduped.dropped.length,
    expired,
    hiddenByFilters: Math.max(0, eligible - dealFeed.length),
    dismissed: uniqueDeals.length - deals.length,
  };
  const limits = crawlLimitsFor(key);

  return {
    deals,
    review,
    summary: summarize(deals),
    meta: {
      ebayConfigured: true,
      cached: !flags.running && flags.done,
      fetchedAt: new Date(flags.updatedAt).toISOString(),
      cacheExpiresAt: null,
      error: waitingOnEbay ? 'rate_limited' : flags.error,
      candidateStrategy: strategy,
      listingsScanned: reportedScanned(crawl),
      listingsFetched: reportedFetched(crawl),
      ebayTotal: crawl.ebayTotal,
      scanning: flags.running,
      retryInMs: retryInMs > 5_000 ? retryInMs : undefined,
      ...scanProgressFromState(crawl),
      state,
      stateDetail: detail,
      cooldownReason: cooldown.reason,
      emptyReason: deriveEmptyReason({ counts }),
      counts,
      activeFilters: activeServerFilters(query),
      refresh,
      crawl: run
        ? {
            trigger: run.trigger,
            bounded: true,
            truncated: run.truncated,
            browseCalls: crawl.browseCalls,
            maxBrowseCalls: limits.maxBrowseCalls,
            maxPagesPerQuery: limits.maxPagesPerQuery,
            stopped: run.stopped,
          }
        : null,
      snapshot:
        snapshot && snapshotAgeMs != null
          ? {
              completedAt: new Date(snapshot.completedAt).toISOString(),
              ageMs: snapshotAgeMs,
              servedDeals,
            }
          : null,
      serverTime: new Date(now).toISOString(),
    },
  };
}

export async function getDealsForCard(
  cardId: string,
  query: Omit<DealQuery, 'cardId'>
): Promise<DealsResult> {
  return getDeals({ ...query, cardId });
}

interface SavedRow {
  id: number;
  user_id: number;
  game: DealGame;
  ebay_listing_id: string;
  card_id: string;
  unique_identifier: string;
  listing_url: string;
  listing_price: number;
  shipping_price: number;
  market_price_snapshot: number;
  discount_percent_snapshot: number;
  match_confidence: number;
  listing_end_time: string | null;
  status: SavedEbayDeal['status'];
  created_at: string;
  updated_at: string;
}

function mapSaved(row: SavedRow, currentMarketValue: number | null): SavedEbayDeal {
  return {
    id: row.id,
    userId: row.user_id,
    game: row.game,
    ebayListingId: row.ebay_listing_id,
    cardId: row.card_id,
    uniqueIdentifier: row.unique_identifier,
    listingUrl: row.listing_url,
    listingPrice: row.listing_price,
    shippingPrice: row.shipping_price,
    marketPriceSnapshot: row.market_price_snapshot,
    discountPercentSnapshot: row.discount_percent_snapshot,
    matchConfidence: row.match_confidence,
    listingEndTime: row.listing_end_time,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    currentMarketValue,
  };
}

async function listSavedListingIds(userId: number, game: DealGame): Promise<string[]> {
  const rows = await dbAll<{ ebay_listing_id: string }>(
    `SELECT ebay_listing_id FROM saved_ebay_deals
     WHERE user_id = ? AND game = ? AND status = 'active'`,
    [userId, game]
  );
  return rows.map((r) => r.ebay_listing_id);
}

async function listDismissedListingIds(userId: number, game: DealGame): Promise<string[]> {
  const rows = await dbAll<{ ebay_listing_id: string }>(
    `SELECT ebay_listing_id FROM saved_ebay_deals
     WHERE user_id = ? AND game = ? AND status = 'dismissed'`,
    [userId, game]
  );
  return rows.map((r) => r.ebay_listing_id);
}

export async function saveDeal(
  userId: number,
  listingId: string,
  snapshot: {
    game: DealGame;
    cardId: string;
    uniqueIdentifier: string;
    listingUrl: string;
    listingPrice: number;
    shippingPrice: number;
    marketPriceSnapshot: number;
    discountPercentSnapshot: number;
    matchConfidence: number;
    listingEndTime?: string | null;
  }
): Promise<SavedEbayDeal> {
  await ensureSavedDealsTable();
  await dbRun(
    `INSERT INTO saved_ebay_deals (
       user_id, game, ebay_listing_id, card_id, unique_identifier, listing_url,
       listing_price, shipping_price, market_price_snapshot, discount_percent_snapshot,
       match_confidence, listing_end_time, status, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', datetime('now'), datetime('now'))
     ON CONFLICT(user_id, ebay_listing_id) DO UPDATE SET
       card_id = excluded.card_id,
       unique_identifier = excluded.unique_identifier,
       listing_url = excluded.listing_url,
       listing_price = excluded.listing_price,
       shipping_price = excluded.shipping_price,
       market_price_snapshot = excluded.market_price_snapshot,
       discount_percent_snapshot = excluded.discount_percent_snapshot,
       match_confidence = excluded.match_confidence,
       listing_end_time = excluded.listing_end_time,
       status = 'active',
       updated_at = datetime('now')`,
    [
      userId,
      snapshot.game,
      listingId,
      snapshot.cardId,
      snapshot.uniqueIdentifier,
      snapshot.listingUrl,
      snapshot.listingPrice,
      snapshot.shippingPrice,
      snapshot.marketPriceSnapshot,
      snapshot.discountPercentSnapshot,
      snapshot.matchConfidence,
      snapshot.listingEndTime || null,
    ]
  );
  const row = await dbGet<SavedRow>(
    `SELECT * FROM saved_ebay_deals WHERE user_id = ? AND ebay_listing_id = ?`,
    [userId, listingId]
  );
  if (!row) throw new Error('Failed to save deal');
  return mapSaved(row, snapshot.marketPriceSnapshot);
}

export async function unsaveDeal(userId: number, listingId: string): Promise<boolean> {
  await ensureSavedDealsTable();
  const result = await dbRun(
    `DELETE FROM saved_ebay_deals WHERE user_id = ? AND ebay_listing_id = ?`,
    [userId, listingId]
  );
  return result.changes > 0;
}

export async function dismissDeal(
  userId: number,
  listingId: string,
  game: DealGame
): Promise<void> {
  await ensureSavedDealsTable();
  await dbRun(
    `INSERT INTO saved_ebay_deals (
       user_id, game, ebay_listing_id, card_id, unique_identifier, listing_url,
       listing_price, shipping_price, market_price_snapshot, discount_percent_snapshot,
       match_confidence, status, created_at, updated_at
     ) VALUES (?, ?, ?, '', '', '', 0, 0, 0, 0, 0, 'dismissed', datetime('now'), datetime('now'))
     ON CONFLICT(user_id, ebay_listing_id) DO UPDATE SET
       status = 'dismissed',
       updated_at = datetime('now')`,
    [userId, game, listingId]
  );
}

export async function listSavedDeals(userId: number, game?: DealGame): Promise<SavedEbayDeal[]> {
  await ensureSavedDealsTable();
  const rows = await dbAll<SavedRow>(
    game
      ? `SELECT * FROM saved_ebay_deals WHERE user_id = ? AND game = ? AND status != 'dismissed'
         ORDER BY updated_at DESC`
      : `SELECT * FROM saved_ebay_deals WHERE user_id = ? AND status != 'dismissed'
         ORDER BY updated_at DESC`,
    game ? [userId, game] : [userId]
  );

  const result: SavedEbayDeal[] = [];
  for (const row of rows) {
    let current: number | null = null;
    try {
      if (row.unique_identifier.includes('::')) {
        const live = await resolveRawMarket({
          cardId: row.card_id,
          cardName: '',
          setId: '',
          setName: '',
          uniqueIdentifier: row.unique_identifier,
        });
        current = live?.value ?? null;
      } else {
        const live = await getLatestCanonicalPrice(row.unique_identifier);
        current = live?.price ?? null;
      }
    } catch {
      current = null;
    }
    const endMs = row.listing_end_time ? new Date(row.listing_end_time).getTime() : null;
    let status = row.status;
    if (status === 'active' && endMs != null && Number.isFinite(endMs) && endMs < Date.now()) {
      status = 'ended';
    }
    result.push(mapSaved({ ...row, status }, current));
  }
  return result;
}

/** Test hook: wait for every crawl in flight, including the writes it finishes with. */
export async function __settleDealCrawlsForTests(): Promise<void> {
  await Promise.all([...crawlRuns.values()]);
}

/** Test hook: forget every crawl, pooled deal and pending timer. */
export function __resetDealCrawlsForTests(): void {
  for (const timer of scheduledStarts.values()) clearTimeout(timer);
  for (const state of crawlStates.values()) state.running = false;
  scheduledStarts.clear();
  crawlStates.clear();
  crawlRuns.clear();
  ensureChains.clear();
  lastScanPersistAt.clear();
  recentDealPool.clear();
  rawMarketMemo.clear();
  pokemonLookupMemo.clear();
  onePieceLookupMemo.clear();
  setSizeMemo = null;
  resetCrawlPolicyForTests();
  setDealCrawlTimingsForTests(null);
  resetTalliesForTests();
  resetFeedSnapshotsForTests();
  resetSightingsForTests();
}

export { DEAL_THRESHOLDS, DEFAULT_MIN_MATCH_CONFIDENCE };
