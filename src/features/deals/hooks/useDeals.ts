/* @refresh reset */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useGame } from '../../../contexts/GameContext';
import { fetchDeals } from '../../../services/dealsApi';
import { deriveEmptyView, deriveFeedView } from '../feedView';
import { listingTitleLooksNonEnglish } from '../listingLanguage';
import { bidCeilingCents } from '../moneyView';
import { createDealPoller, parseRetryAfter } from '../poller';
import type { DealPoller, LoadError, PollerState } from '../poller';
import { loadDeviceSnapshot, saveDeviceSnapshot } from '../snapshotCache';
import type { Deal, DealFeedTab, DealFiltersState, DealSort } from '../types';
import { DEFAULT_DEAL_FILTERS, isLiveAuction } from '../types';

const TAX_RATE_KEY = 'tcg.deals.taxRate.v1';

function isAbort(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (typeof err === 'object' && err !== null) {
    const e = err as { code?: string; name?: string; message?: string };
    if (e.code === 'ERR_CANCELED' || e.name === 'CanceledError' || e.name === 'AbortError')
      return true;
    if (e.code === 'ECONNABORTED') return false;
    if (typeof e.message === 'string' && /cancel|aborted/i.test(e.message)) return true;
  }
  return false;
}

/** A failed request as the poller needs it: status and Retry-After. Null for an abort. */
export function describeLoadError(err: unknown, now: number): LoadError | null {
  if (isAbort(err)) return null;
  const response =
    typeof err === 'object' && err !== null && 'response' in err
      ? (err as { response?: { status?: number; headers?: Record<string, unknown> } }).response
      : undefined;
  return {
    status: typeof response?.status === 'number' ? response.status : null,
    retryAfterMs: parseRetryAfter(response?.headers?.['retry-after'], now),
  };
}

function readTaxRate(): number | null {
  try {
    const value = Number(window.localStorage.getItem(TAX_RATE_KEY));
    return Number.isFinite(value) && value > 0 && value <= 25 ? value : null;
  } catch {
    return null;
  }
}

/** Language is not a filter the reader set: this feed is English listings only. */
function isShowable(deal: Deal): boolean {
  if ((deal.language || 'en') !== 'en') return false;
  if (deal.uniqueIdentifier?.startsWith('ja|')) return false;
  return !listingTitleLooksNonEnglish(deal.listingTitle);
}

function inTab(deal: Deal, tab: DealFeedTab): boolean {
  if (tab === 'raw') return deal.dealCondition === 'raw';
  if (tab === 'graded') return deal.dealCondition === 'graded';
  if (tab === 'auctions') return deal.listingType === 'auction';
  return true;
}

const FILTER_NAMES: Array<[keyof DealFiltersState, string]> = [
  ['minDiscount', 'minimum discount'],
  ['minSavings', 'minimum saving'],
  ['minMarketValue', 'minimum market price'],
  ['listingType', 'listing type'],
  ['gradingCompany', 'grading company'],
  ['grade', 'grade'],
  ['set', 'set'],
  ['freeShipping', 'free shipping only'],
  ['cardCondition', 'condition'],
];

/** The filters the reader moved off their defaults. Sort order hides nothing, so it is not one. */
export function changedFilterNames(filters: DealFiltersState, tab: DealFeedTab): string[] {
  return FILTER_NAMES.filter(([key]) => {
    // Review ignores the deal bar, so those three cannot hide anything there.
    if (tab === 'review' && key.startsWith('min')) return false;
    return filters[key] !== DEFAULT_DEAL_FILTERS[key];
  }).map(([, name]) => name);
}

function passesDealFilters(deal: Deal, filters: DealFiltersState): boolean {
  if (filters.listingType !== 'all' && deal.listingType !== filters.listingType) return false;
  if (filters.gradingCompany && (deal.grader || '') !== filters.gradingCompany) return false;
  if (filters.grade && (deal.grade || '').toLowerCase() !== filters.grade.toLowerCase())
    return false;
  if (filters.set) {
    const q = filters.set.toLowerCase();
    if (!deal.setName.toLowerCase().includes(q) && deal.setId !== filters.set) return false;
  }
  if (filters.freeShipping && deal.shipping > 0) return false;
  if (filters.cardCondition && deal.cardCondition !== filters.cardCondition) return false;
  if (deal.marketValue < filters.minMarketValue) return false;
  if (deal.discountPercent < filters.minDiscount) return false;
  if (deal.discountAmount < filters.minSavings) return false;
  return true;
}

/** Running auctions have no savings figure, so savings sorts put them last. */
const bySavings = (key: 'discountPercent' | 'discountAmount') => (a: Deal, b: Deal) =>
  Number(isLiveAuction(a)) - Number(isLiveAuction(b)) || b[key] - a[key];

function sortDeals(deals: Deal[], sort: DealSort): Deal[] {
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
        const ah = a.hoursRemaining ?? Number.POSITIVE_INFINITY;
        const bh = b.hoursRemaining ?? Number.POSITIVE_INFINITY;
        return ah - bh;
      });
    default:
      return copy.sort((a, b) => b.dealScore - a.dealScore);
  }
}

/** An auction's bid ceiling for the reader's margin, after resale fees (shared cost engine). */
function withAuctionMargin(deal: Deal, margin: number): Deal {
  if (deal.listingType !== 'auction') return deal;
  const cents = bidCeilingCents(deal.money, margin);
  return { ...deal, desiredAuctionMargin: margin, maxBid: cents == null ? null : cents / 100 };
}

export function useDeals() {
  const { game } = useGame();
  const [searchParams, setSearchParams] = useSearchParams();
  const cardId = searchParams.get('cardId') || undefined;

  const [tab, setActiveTab] = useState<DealFeedTab>('best');
  const [filters, setFilters] = useState<DealFiltersState>(DEFAULT_DEAL_FILTERS);
  // The poller's state, kept with the feed it belongs to: on a game or card switch the
  // previous feed's deals are never shown, even for the render before the new poller starts.
  const feedKey = `${game}:${cardId ?? '*'}`;
  const [polled, setPolled] = useState<{ key: string; state: PollerState } | null>(null);
  const poll = polled?.key === feedKey ? polled.state : null;
  const [now, setNow] = useState(() => Date.now());
  const [taxRate, setTaxRateState] = useState<number | null>(readTaxRate);
  const poller = useRef<DealPoller | null>(null);
  const restoredAt = useRef<number | null>(null);
  const taxRateRef = useRef(taxRate);

  useEffect(() => {
    const key = `${game}:${cardId ?? '*'}`;
    const initial = loadDeviceSnapshot(game, cardId, Date.now());
    restoredAt.current = initial?.receivedAt ?? null;
    const instance = createDealPoller({
      load: async (refresh, signal) => {
        const data = await fetchDeals(
          {
            game,
            cardId,
            type: 'all',
            listingType: 'all',
            minDiscount: 0,
            minSavings: 0,
            minMarketValue: 0,
            refresh,
            taxRate: taxRateRef.current,
          },
          signal
        );
        saveDeviceSnapshot(game, cardId, data, Date.now());
        return data;
      },
      describeError: (err) => describeLoadError(err, Date.now()),
      now: () => Date.now(),
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
      isHidden: () => document.hidden,
      isOnline: () => navigator.onLine !== false,
      onChange: (state) => {
        setPolled({ key, state });
        setNow(Date.now());
      },
      initial,
    });
    poller.current = instance;
    setPolled({ key, state: instance.getState() });
    instance.start();
    const onVisibility = () => instance.visibilityChanged();
    const onOnline = () => instance.onlineChanged();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOnline);
    return () => {
      instance.stop();
      poller.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOnline);
    };
  }, [game, cardId]);

  const result = poll?.result ?? null;
  const connection = poll?.connection ?? 'connecting';
  const loading = poll?.loading ?? true;
  const fromDevice =
    poll?.receivedAt != null && poll.receivedAt === restoredAt.current && connection !== 'online';

  const view = useMemo(
    () =>
      deriveFeedView({
        meta: result?.meta ?? null,
        connection,
        receivedAt: poll?.receivedAt ?? null,
        fromDevice,
        nextAttemptAt: poll?.nextAttemptAt ?? null,
        lastErrorStatus: poll?.lastErrorStatus ?? null,
        now,
      }),
    [
      result,
      connection,
      poll?.receivedAt,
      poll?.nextAttemptAt,
      poll?.lastErrorStatus,
      fromDevice,
      now,
    ]
  );

  // Countdowns and progress tick each second; a settled feed only needs its age kept current.
  const lively = view.scanning || view.state === 'upstream_quota' || connection !== 'online';
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), lively ? 1_000 : 30_000);
    return () => window.clearInterval(timer);
  }, [lively]);

  const setTaxRate = useCallback((percent: number | null) => {
    const next = percent != null && percent > 0 && percent <= 25 ? percent : null;
    taxRateRef.current = next;
    setTaxRateState(next);
    try {
      if (next == null) window.localStorage.removeItem(TAX_RATE_KEY);
      else window.localStorage.setItem(TAX_RATE_KEY, String(next));
    } catch {
      // Storage blocked: the rate still applies for this visit.
    }
    poller.current?.reload();
  }, []);

  const clearCardWatch = useCallback(() => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('cardId');
        return next;
      },
      { preventScrollReset: true }
    );
  }, [setSearchParams]);

  const prevGame = useRef(game);
  useEffect(() => {
    if (prevGame.current === game) return;
    prevGame.current = game;
    setActiveTab('best');
    if (cardId) clearCardWatch();
  }, [game, cardId, clearCardWatch]);

  const tabSource: Deal[] = useMemo(() => {
    if (!result) return [];
    const source = tab === 'review' ? result.review : result.deals;
    return source.filter((deal) => isShowable(deal) && inTab(deal, tab));
  }, [result, tab]);

  const deals: Deal[] = useMemo(() => {
    const filterState =
      tab === 'review' ? { ...filters, minDiscount: 0, minSavings: 0, minMarketValue: 0 } : filters;
    return sortDeals(
      tabSource
        .filter((deal) => passesDealFilters(deal, filterState))
        .map((deal) => withAuctionMargin(deal, filters.desiredAuctionMargin)),
      filters.sort
    );
  }, [tabSource, tab, filters]);

  const emptyView = useMemo(
    () =>
      deriveEmptyView({
        meta: result?.meta ?? null,
        tab,
        cardId,
        serverDeals: result?.deals.length ?? 0,
        tabDeals: tabSource.length,
        changedFilters: changedFilterNames(filters, tab),
        defaultBar: {
          minDiscount: DEFAULT_DEAL_FILTERS.minDiscount,
          minSavings: DEFAULT_DEAL_FILTERS.minSavings,
        },
      }),
    [result, tab, cardId, tabSource.length, filters]
  );

  const relaxFilters = useCallback(() => {
    setFilters((prev) => ({
      ...prev,
      minDiscount: 0,
      minSavings: 0,
      minMarketValue: 0,
    }));
  }, []);
  const resetFilters = useCallback(() => setFilters(DEFAULT_DEAL_FILTERS), []);

  return {
    game,
    cardId,
    clearCardWatch,
    tab,
    setActiveTab,
    filters,
    setFilters,
    result,
    deals,
    loading,
    view,
    emptyView,
    now,
    pausedHidden: poll?.pausedHidden ?? false,
    /** TCGTracker asked us to wait until then (429 with Retry-After); Refresh waits too. */
    holdUntil: poll?.holdUntil ?? null,
    taxRate,
    setTaxRate,
    refresh: () => poller.current?.refresh(true),
    fullRescan: () => poller.current?.refresh('full'),
    relaxFilters,
    resetFilters,
  };
}
