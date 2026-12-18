import { buildApiUrl } from '../config/env';
import '../config/apiClient';
import axios from 'axios';
import type {
  Deal,
  DealGame,
  DealSort,
  DealsResult,
  IncorrectMatchReason,
  SavedEbayDeal,
} from '../features/deals/types';

export interface FetchDealsParams {
  game: DealGame;
  cardId?: string;
  type?: 'all' | 'raw' | 'graded';
  listingType?: 'all' | 'bin' | 'auction';
  minDiscount?: number;
  minSavings?: number;
  minMarketValue?: number;
  gradingCompany?: string;
  grade?: string;
  set?: string;
  minPrice?: number;
  maxPrice?: number;
  freeShipping?: boolean;
  language?: 'en' | 'ja';
  sort?: DealSort;
  desiredAuctionMargin?: number;
  /** 'full' walks every search again; true only checks listings new since the last scan. */
  refresh?: boolean | 'full';
  /** The reader's sales tax as a percentage. Left out of totals when absent. */
  taxRate?: number | null;
}

function toSearchParams(params: FetchDealsParams): URLSearchParams {
  const q = new URLSearchParams();
  q.set('game', params.game);
  if (params.cardId) q.set('cardId', params.cardId);
  if (params.type && params.type !== 'all') q.set('type', params.type);
  if (params.listingType && params.listingType !== 'all') q.set('listingType', params.listingType);
  if (params.minDiscount != null) q.set('minDiscount', String(params.minDiscount));
  if (params.minSavings != null) q.set('minSavings', String(params.minSavings));
  if (params.minMarketValue != null) q.set('minMarketValue', String(params.minMarketValue));
  if (params.gradingCompany) q.set('gradingCompany', params.gradingCompany);
  if (params.grade) q.set('grade', params.grade);
  if (params.set) q.set('set', params.set);
  if (params.minPrice != null) q.set('minPrice', String(params.minPrice));
  if (params.maxPrice != null) q.set('maxPrice', String(params.maxPrice));
  if (params.freeShipping) q.set('freeShipping', '1');
  if (params.language) q.set('language', params.language);
  if (params.sort) q.set('sort', params.sort);
  if (params.desiredAuctionMargin != null) {
    q.set('desiredAuctionMargin', String(params.desiredAuctionMargin));
  }
  if (params.taxRate != null && params.taxRate > 0) q.set('taxRate', String(params.taxRate));
  if (params.refresh) q.set('refresh', params.refresh === 'full' ? 'full' : '1');
  return q;
}

export async function fetchDeals(
  params: FetchDealsParams,
  signal?: AbortSignal
): Promise<DealsResult> {
  const path = params.cardId
    ? `/api/deals/card/${encodeURIComponent(params.cardId)}`
    : '/api/deals';
  const url = `${buildApiUrl(path)}?${toSearchParams({ ...params, cardId: undefined }).toString()}`;
  const res = await axios.get<{ success: boolean; data: DealsResult }>(url, {
    signal,
    withCredentials: true,
    timeout: 120000,
  });
  return res.data.data;
}

export async function fetchSavedDeals(
  game: DealGame,
  signal?: AbortSignal
): Promise<SavedEbayDeal[]> {
  const url = new URL(buildApiUrl('/api/deals/saved'));
  url.searchParams.set('game', game);
  const res = await axios.get<{ success: boolean; data: { deals: SavedEbayDeal[] } }>(
    url.toString(),
    { signal, withCredentials: true }
  );
  return res.data.data.deals;
}

export async function saveDeal(deal: Deal, game: DealGame): Promise<SavedEbayDeal> {
  const res = await axios.post<{ success: boolean; data: { deal: SavedEbayDeal } }>(
    buildApiUrl(`/api/deals/${encodeURIComponent(deal.listingId)}/save`),
    {
      game,
      cardId: deal.cardId,
      uniqueIdentifier: deal.uniqueIdentifier,
      listingUrl: deal.listingUrl,
      listingPrice: deal.listingPrice,
      shippingPrice: deal.shipping,
      marketPriceSnapshot: deal.marketValue,
      discountPercentSnapshot: deal.discountPercent,
      matchConfidence: deal.matchConfidence,
      listingEndTime: deal.endDate,
      // What it was compared with, so a saved slab is never set against the raw price later.
      basis: {
        condition: deal.dealCondition,
        grader: deal.grader,
        grade: deal.grade,
        variantKey: deal.variantKey,
        cardName: deal.cardName,
        listingTitle: deal.listingTitle,
        shippingKnown: deal.shippingKnown !== false,
      },
    },
    { withCredentials: true }
  );
  return res.data.data.deal;
}

export async function unsaveDeal(listingId: string): Promise<void> {
  await axios.delete(buildApiUrl(`/api/deals/${encodeURIComponent(listingId)}/save`), {
    withCredentials: true,
  });
}

export async function dismissDeal(listingId: string, game: DealGame): Promise<void> {
  await axios.post(
    buildApiUrl(`/api/deals/${encodeURIComponent(listingId)}/dismiss`),
    { game },
    { withCredentials: true }
  );
}

/**
 * Records the reader's verdict on a match. A rejected match needs a reason, and
 * the server also removes it from this reader's feed.
 */
export async function sendMatchFeedback(
  deal: Deal,
  game: DealGame,
  verdict: 'correct' | 'incorrect',
  reason: IncorrectMatchReason | null,
  feed: 'deal' | 'review'
): Promise<void> {
  await axios.post(
    buildApiUrl(`/api/deals/${encodeURIComponent(deal.listingId)}/feedback`),
    {
      game,
      verdict,
      reason,
      listingTitle: deal.listingTitle.slice(0, 400),
      itemCountry: deal.itemCountry ?? null,
      cardId: deal.cardId,
      uniqueIdentifier: deal.uniqueIdentifier,
      cardName: deal.cardName,
      setId: deal.setId,
      setName: deal.setName,
      cardNumber: deal.cardNumber,
      variantKey: deal.variantKey,
      grader: deal.grader,
      grade: deal.grade,
      matchConfidence: deal.matchConfidence,
      feed,
    },
    { withCredentials: true }
  );
}

export interface MatchClassMetrics {
  class: string;
  support: number;
  truePositives: number;
  predicted: number;
  precision: number | null;
  recall: number | null;
  review: number;
  wrongAccepts: number;
}

export interface MatchBenchmarkSummary {
  cases: number;
  accepted: number;
  acceptedCorrect: number;
  acceptPrecision: number | null;
  exactRecall: number | null;
  reviewRate: number;
  classes: MatchClassMetrics[];
}

export interface MatchPrecision {
  /** Hand-labelled synthetic listings, hard negatives included. */
  synthetic: MatchBenchmarkSummary;
  /** Matches people reviewed, replayed through today's matcher (signed-in only). */
  reviewed: MatchBenchmarkSummary | null;
  /** What people said, before replay (signed-in only). */
  tally: {
    confirmed: number;
    rejected: number;
    byReason: Partial<Record<IncorrectMatchReason, number>>;
    observedPrecision: number | null;
  } | null;
}

/** How often matching is right: the synthetic benchmark, plus reviewed matches when signed in. */
export async function fetchMatchPrecision(signal?: AbortSignal): Promise<MatchPrecision> {
  const response = await axios.get<{ data: MatchPrecision }>(
    buildApiUrl('/api/deals/match-precision'),
    { withCredentials: true, signal }
  );
  return response.data.data;
}
