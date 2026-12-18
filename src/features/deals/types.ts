export type DealGame = 'pokemon' | 'onepiece';
export type RawCardCondition = 'nm' | 'lp' | 'mp' | 'hp' | 'damaged' | 'unknown';
export type DealListingType = 'bin' | 'auction';
export type DealCondition = 'raw' | 'graded';
export type DealSort = 'best' | 'discount_pct' | 'savings' | 'price' | 'market' | 'ending';
export type DealFeedTab = 'best' | 'raw' | 'graded' | 'auctions' | 'saved' | 'review';
export type MatchConfidenceTier = 'high' | 'medium' | 'low' | 'unresolved';

export type DealRiskFlag =
  | 'possible_wrong_card'
  | 'possible_wrong_grade'
  | 'possible_reprint'
  | 'possible_japanese_english_mismatch'
  | 'possible_proxy_card'
  | 'possible_custom_card'
  | 'possible_empty_box'
  | 'possible_digital_item'
  | 'possible_lot'
  | 'possible_pack'
  | 'possible_case_only'
  | 'possible_damaged'
  | 'possible_authenticity_issue'
  | 'low_match_confidence'
  | 'unusually_low_price'
  | 'low_seller_feedback';

export type MatchEvidenceCode =
  | 'exact_card_number'
  | 'set_match'
  | 'name_match'
  | 'language_match'
  | 'grade_match'
  | 'grading_company_match'
  | 'variant_finish_match';

export interface DealScoreBreakdown {
  dealScore: number;
  discountComponent: number;
  savingsComponent: number;
  marketValueComponent: number;
  matchComponent: number;
  liquidityComponent: number;
  freshnessComponent: number;
}

export interface Deal {
  listingId: string;
  listingUrl: string;
  listingTitle: string;
  listingImage: string | null;
  listingType: DealListingType;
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
  /** Set by the API; older saved deals may lack it, so read it through isLiveAuction. */
  liveAuction?: boolean;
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
  cardCondition?: RawCardCondition;
  cardConditionLabel?: string;
  nmMarketValue?: number | null;
  conditionFactor?: number;
  marketValue: number;
  marketSource: string;
  marketUpdatedAt: string | null;
  marketStale: boolean;
  discountAmount: number;
  discountPercent: number;
  dealScore: number;
  scoreBreakdown: DealScoreBreakdown;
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
  listingCreatedAt?: string | null;
  /** When a crawl last saw this listing. */
  lastSeenAt?: string | null;
  reviewReasons?: ReviewReason[];
  matchChecks?: MatchCheck[];
  relist?: { previousListingIds: string[]; basis: string };
  money?: DealMoney | null;
  /** Carried over from the last finished crawl; the crawl running now has not seen it yet. */
  fromSnapshot?: boolean;
  yourVerdict?: 'correct' | 'incorrect';
  itemCountry?: string | null;
}

/** Why a matched listing needs a person to look before it counts as a deal. */
export type ReviewReason =
  | 'low_confidence'
  | 'ambiguous_print'
  | 'set_not_named'
  | 'set_conflict'
  | 'grade_hype'
  | 'altered_or_error'
  | 'description_flag';

export const REVIEW_REASON_LABELS: Record<ReviewReason, string> = {
  low_confidence: 'Too little in the title to be sure of the card',
  ambiguous_print: 'Title fits more than one print of this card',
  set_not_named: 'Title does not name the set',
  set_conflict: 'Title also names a different set',
  grade_hype: 'Sold raw with a grade named as a hope',
  altered_or_error: 'Signed, misprinted or miscut copy',
  description_flag: 'Description mentions a lot, proxy or damage',
};

export type MatchCheckField =
  | 'single_card'
  | 'language'
  | 'name'
  | 'number'
  | 'set'
  | 'print'
  | 'grade'
  | 'condition';

/** `confirmed` is stated in the listing; `assumed` is the default we fell back to. */
export type MatchCheckStatus = 'confirmed' | 'assumed' | 'not_stated';

export interface MatchCheck {
  field: MatchCheckField;
  status: MatchCheckStatus;
}

export const MATCH_CHECK_LABELS: Record<MatchCheckField, string> = {
  single_card: 'One card, not a lot',
  language: 'Language',
  name: 'Card name',
  number: 'Card number',
  set: 'Set',
  print: 'Print and finish',
  grade: 'Grading company and grade',
  condition: 'Condition',
};

/** The one-tap reasons offered when a match is wrong. Mirrors backend services/deals/matchFeedback. */
export const INCORRECT_MATCH_REASONS = [
  'wrong_print',
  'wrong_language',
  'wrong_finish',
  'wrong_grade',
  'not_single',
  'proxy_custom',
  'sealed_or_accessory',
  'damaged',
  'wrong_card',
  'wrong_set',
  'other',
] as const;

export type IncorrectMatchReason = (typeof INCORRECT_MATCH_REASONS)[number];

export const INCORRECT_MATCH_LABELS: Record<IncorrectMatchReason, string> = {
  wrong_print: 'Different print',
  wrong_language: 'Different language',
  wrong_finish: 'Different finish',
  wrong_grade: 'Different grade or label',
  not_single: 'Lot or multiple cards',
  proxy_custom: 'Proxy or custom',
  sealed_or_accessory: 'Sealed or accessory',
  damaged: 'Damaged copy',
  wrong_card: 'Different card',
  wrong_set: 'Different set',
  other: 'Something else',
};

export type MoneyUncertainty = 'shipping_unknown' | 'tax_not_included' | 'auction_not_final';

/** Delivered cost and exit proceeds in whole cents. Null means not known, never zero. */
export interface DealMoney {
  currency: 'USD';
  priceCents: number;
  priceIsFinal: boolean;
  shippingCents: number | null;
  shippingAllowanceCents: number;
  taxRatePpm: number | null;
  taxCents: number | null;
  deliveredCents: number | null;
  deliveredLowCents: number;
  deliveredHighCents: number;
  uncertainty: MoneyUncertainty[];
  exit: {
    saleCents: number;
    sellingFeesCents: number;
    outboundShippingCents: number;
    proceedsCents: number;
  } | null;
  netAfterResaleCents: number | null;
  assumptions: {
    status: string;
    marketplaceFeePpm: number;
    fixedFeeCents: number;
    source: string;
    asOf: string;
  };
}

/** Auctions only count as deals in their last 2 hours (mirrors backend dealScoring). */
export const AUCTION_SETTLED_HOURS = 2;

/** A running auction shows its current bid and a max bid, with no savings figure. */
export function isLiveAuction(deal: Pick<Deal, 'listingType' | 'endDate' | 'hoursRemaining'>) {
  if (deal.listingType !== 'auction') return false;
  const endMs = deal.endDate ? new Date(deal.endDate).getTime() : NaN;
  const hours = Number.isFinite(endMs) ? (endMs - Date.now()) / 3600000 : deal.hoursRemaining;
  return hours == null || hours > AUCTION_SETTLED_HOURS;
}

export interface DealSummary {
  bestDeal: Deal | null;
  dealsFound: number;
  medianDiscount: number | null;
  potentialSavings: number;
}

export interface DealsMeta {
  ebayConfigured: boolean;
  cached: boolean;
  fetchedAt: string;
  cacheExpiresAt: string | null;
  error: 'not_configured' | 'unavailable' | 'rate_limited' | null;
  candidateStrategy: string;
  listingsScanned: number;
  listingsFetched: number;
  ebayTotal: number | null;
  scanning: boolean;
  retryInMs?: number;
  /** Finished eBay searches in this crawl. */
  queriesDone?: number;
  /** Planned eBay searches. The crawl walks these one at a time. */
  queriesTotal?: number;
  /** Human label for the search currently running. */
  queryLabel?: string | null;
  /** Listings already paged through in the current search. */
  queryOffset?: number;
  /** Listings eBay can return for the current search. */
  queryReachable?: number | null;
  /** 'quick' only checks listings new since the last scan. */
  scanMode?: 'full' | 'quick';
  /** The one state the feed is in. Absent only on results saved by an older build. */
  state?: DealFeedState;
  stateDetail?: {
    retryAt: string | null;
    stalledForMs: number | null;
    staleReason: 'old_snapshot' | 'stalled_crawl' | 'crawl_incomplete' | null;
  };
  cooldownReason?: 'quota' | 'throttle' | null;
  emptyReason?: DealEmptyReason | null;
  counts?: FeedCounts;
  activeFilters?: string[];
  refresh?: {
    requested: boolean;
    accepted: boolean;
    reason: 'already_running' | 'cooldown' | 'too_soon' | null;
    nextAllowedAt: number | null;
  };
  crawl?: {
    trigger: 'page_open' | 'user_refresh' | 'user_full';
    bounded: true;
    truncated: boolean;
    browseCalls: number;
    maxBrowseCalls: number;
    maxPagesPerQuery: number;
    stopped: 'quota' | 'unavailable' | null;
  } | null;
  snapshot?: { completedAt: string; ageMs: number; servedDeals: number } | null;
  serverTime?: string;
}

export type DealFeedState =
  | 'not_configured'
  | 'first_scan'
  | 'revalidating'
  | 'fresh'
  | 'stale_crawl'
  | 'upstream_quota'
  | 'upstream_unavailable';

export type DealEmptyReason =
  | 'not_scanned_yet'
  | 'zero_matches'
  | 'all_rejected'
  | 'none_under_market'
  | 'filters_hide_all'
  | 'all_expired'
  | 'all_dismissed';

export type RejectReason =
  | 'wrong_language'
  | 'proxy_custom'
  | 'lot'
  | 'sealed'
  | 'accessory'
  | 'non_usd_currency'
  | 'wrong_print'
  | 'wrong_set'
  | 'unpriced_grade'
  | 'grade_unclear';

export const REJECT_REASON_LABELS: Record<RejectReason, [one: string, many: string]> = {
  wrong_language: ['in another language', 'in another language'],
  proxy_custom: ['proxy or custom card', 'proxies or custom cards'],
  lot: ['lot or multi-card listing', 'lots or multi-card listings'],
  sealed: ['sealed product', 'sealed products'],
  accessory: ['accessory or empty case', 'accessories or empty cases'],
  non_usd_currency: ['not priced in US dollars', 'not priced in US dollars'],
  wrong_print: ['print we do not track', 'prints we do not track'],
  wrong_set: ['from a different set', 'from a different set'],
  unpriced_grade: ['slab with no price for its grade', 'slabs with no price for their grade'],
  grade_unclear: ['slab whose grade could not be read', 'slabs whose grade could not be read'],
};

export interface FeedCounts {
  fetched: number;
  scanned: number;
  unmatched: number;
  noMarket: number;
  rejected: Record<RejectReason, number>;
  rejectedTotal: number;
  poolDeals: number;
  poolReview: number;
  eligible: number;
  deals: number;
  review: number;
  duplicates: number;
  expired: number;
  hiddenByFilters: number;
  dismissed: number;
}

export function ebayRetryRemainingMs(meta: DealsMeta | null | undefined, now = Date.now()): number {
  if (!meta?.retryInMs) return 0;
  const fetched = Date.parse(meta.fetchedAt);
  const start = Number.isFinite(fetched) ? fetched : now;
  return Math.max(0, start + meta.retryInMs - now);
}

export function isWaitingOnEbay(meta: DealsMeta | null | undefined, now = Date.now()): boolean {
  if (!meta?.scanning || meta.listingsScanned > 0) return false;
  return ebayRetryRemainingMs(meta, now) > 2_000;
}

export function formatEbayWait(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  if (sec >= 3600) {
    const hours = Math.ceil(sec / 3600);
    return hours === 1 ? 'about 1 hour' : `about ${hours} hours`;
  }
  if (sec >= 60) return `about ${Math.ceil(sec / 60)} min`;
  if (sec <= 0) return 'soon';
  return `${sec}s`;
}

export interface DealsResult {
  deals: Deal[];
  review: Deal[];
  summary: DealSummary;
  meta: DealsMeta;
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
  /**
   * Today's market on the saved row's own basis: the raw price for a raw copy,
   * the same company and grade for a slab. Null when there is none, or when the
   * row was saved before its basis was recorded.
   */
  currentMarketValue: number | null;
  /** What the listing was compared with when saved; null for rows saved before it was recorded. */
  basis?: SavedDealBasis | null;
}

export interface SavedDealBasis {
  condition: DealCondition;
  grader: string | null;
  grade: string | null;
  variantKey: string | null;
  cardName: string | null;
  listingTitle: string | null;
  /** False when eBay did not state shipping and the saved shipping is an allowance. */
  shippingKnown: boolean | null;
}

export interface DealFiltersState {
  minDiscount: number;
  minSavings: number;
  minMarketValue: number;
  listingType: DealListingType | 'all';
  gradingCompany: string;
  grade: string;
  set: string;
  freeShipping: boolean;
  sort: DealSort;
  desiredAuctionMargin: number;
  cardCondition: RawCardCondition | '';
}

export const DEFAULT_DEAL_FILTERS: DealFiltersState = {
  minDiscount: 12,
  minSavings: 5,
  minMarketValue: 10,
  listingType: 'all',
  gradingCompany: '',
  grade: '',
  set: '',
  freeShipping: false,
  sort: 'best',
  desiredAuctionMargin: 15,
  cardCondition: '',
};

export const RISK_FLAG_LABELS: Record<DealRiskFlag, string> = {
  possible_wrong_card: 'Possible wrong card',
  possible_wrong_grade: 'Possible wrong grade',
  possible_reprint: 'Possible reprint',
  possible_japanese_english_mismatch: 'Language mismatch',
  possible_proxy_card: 'Possible proxy',
  possible_custom_card: 'Possible custom card',
  possible_empty_box: 'Possible empty box',
  possible_digital_item: 'Digital item',
  possible_lot: 'Lot / bundle',
  possible_pack: 'Pack / sealed',
  possible_case_only: 'Case only',
  possible_damaged: 'Possible damage',
  possible_authenticity_issue: 'Authenticity warning',
  low_match_confidence: 'Low match confidence',
  unusually_low_price: 'Unusually low price',
  low_seller_feedback: 'Low seller feedback',
};

export const EVIDENCE_LABELS: Record<MatchEvidenceCode, string> = {
  exact_card_number: 'Exact card number',
  set_match: 'Matching set',
  name_match: 'Matching card name',
  language_match: 'Matching language',
  grade_match: 'Matching grade',
  grading_company_match: 'Matching grading company',
  variant_finish_match: 'Matching finish',
};
