import { useCallback, useEffect, useRef, useState } from 'react';
import type { MoneyFlowWindowDays } from '@tcgtracker/shared';
import {
  deviceMoneyFlowCache,
  fetchMoneyFlow,
  moneyFlowKey,
  type FetchMoneyFlowOptions,
  type MoneyFlowCache,
  type MoneyFlowMarket,
  type MoneyFlowPayload,
  type MoneyFlowQuery,
  type MoneyFlowResult,
  type SavedMoneyFlow,
} from '../../../services/moneyFlowApi';
import type { MoversFailure } from '../../../services/moversApi';

/** Give up polling an overview that is still being built after this long. */
export const MONEY_FLOW_COMPUTING_LIMIT_MS = 180_000;

/** After this long without an answer the page offers its fallback instead of a bare skeleton. */
export const MONEY_FLOW_SLOW_MS = 5_000;

/** While the server rebuilds behind the overview on screen, ask again this often, this many times. */
export const MONEY_FLOW_REFRESH_POLL_MS = 5_000;
export const MONEY_FLOW_REFRESH_POLLS = 12;

/**
 * A page left open (overnight, in a background tab) asks again when it is
 * looked at after this long, so a new market day replaces the old one. The
 * figures on screen stay, dated, until the new answer arrives.
 */
export const MONEY_FLOW_RECHECK_MS = 15 * 60_000;

export interface MoneyFlowState {
  /** The game and window this state answers. Never another query's data. */
  key: string;
  data: MoneyFlowPayload | null;
  market: MoneyFlowMarket | null;
  loading: boolean;
  /** The request has run past MONEY_FLOW_SLOW_MS without an answer. */
  slow: boolean;
  /**
   * The last good overview this device kept for the same query, for a dated
   * fallback while `data` is still empty. Never mixed into `data`.
   */
  saved: SavedMoneyFlow | null;
  /** A newer copy is being fetched behind the one on screen. */
  refreshing: boolean;
  /** The server is still building its first overview for this window. */
  computing: boolean;
  /** The overview does not cover this game. */
  unsupported: boolean;
  /** Why the last request gave nothing new. Data on screen, if any, is from before it. */
  failure: MoversFailure | null;
  /** Plain words for `failure`, kept for callers that only show a line. */
  error: string | null;
}

export interface UseMoneyFlowOptions {
  /** Injected in tests. */
  fetcher?: (query: MoneyFlowQuery, options: FetchMoneyFlowOptions) => Promise<MoneyFlowResult>;
  now?: () => number;
  /** Where the last good overview is kept; null keeps nothing. Defaults to this device. */
  cache?: MoneyFlowCache | null;
}

export function moneyFlowFailureCopy(failure: MoversFailure): string {
  switch (failure.kind) {
    case 'offline':
      return 'The price service could not be reached.';
    case 'rate_limited': {
      const waitS =
        failure.retryAfterMs != null && failure.retryAfterMs > 0
          ? Math.ceil(failure.retryAfterMs / 1000)
          : null;
      return waitS
        ? `The price service is limiting requests; try again in about ${waitS} seconds.`
        : 'The price service is limiting requests right now.';
    }
    case 'timeout':
      return 'The price service took too long to answer.';
    default:
      return 'The price service returned an error.';
  }
}

const blank = (key: string): MoneyFlowState => ({
  key,
  data: null,
  market: null,
  loading: true,
  slow: false,
  saved: null,
  refreshing: false,
  computing: false,
  unsupported: false,
  failure: null,
  error: null,
});

/**
 * Market overview for one game and window. Switching either drops what was on
 * screen and ignores whatever the old request returns later; a failed refresh
 * of the same query keeps the last good overview and says why.
 */
export function useMoneyFlow(
  days: MoneyFlowWindowDays,
  game: string = 'pokemon',
  options: UseMoneyFlowOptions = {}
): MoneyFlowState & { retry: () => void } {
  const key = moneyFlowKey({ days, game });
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<MoneyFlowState>(() => blank(key));
  const fetcherRef = useRef(options.fetcher ?? fetchMoneyFlow);
  fetcherRef.current = options.fetcher ?? fetchMoneyFlow;
  const nowRef = useRef(options.now ?? Date.now);
  nowRef.current = options.now ?? Date.now;
  const cacheRef = useRef(options.cache === undefined ? deviceMoneyFlowCache : options.cache);
  cacheRef.current = options.cache === undefined ? deviceMoneyFlowCache : options.cache;
  /** When the current query last got an answer; null while none has arrived. */
  const answeredAtRef = useRef<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshPolls = 0;
    const startedAt = nowRef.current();
    const saved = cacheRef.current?.read(key) ?? null;
    answeredAtRef.current = null;

    setState((prev) =>
      prev.key === key && prev.data
        ? { ...prev, refreshing: true, slow: false, failure: null, error: null }
        : { ...blank(key), saved }
    );
    const slowTimer = setTimeout(() => {
      if (!alive) return;
      setState((prev) =>
        prev.key === key && (prev.loading || prev.refreshing || prev.computing)
          ? { ...prev, slow: true }
          : prev
      );
    }, MONEY_FLOW_SLOW_MS);

    const run = () => {
      fetcherRef
        .current({ days, game }, { signal: controller.signal })
        .then((result) => {
          // An answer for a query the user has already left is discarded.
          if (!alive) return;
          if (result.computing && nowRef.current() - startedAt < MONEY_FLOW_COMPUTING_LIMIT_MS) {
            setState((prev) => ({
              ...prev,
              market: result.market ?? prev.market,
              loading: !prev.data,
              computing: true,
            }));
            pollTimer = setTimeout(
              run,
              Math.min(Math.max(result.retryAfterMs ?? 3000, 1000), 15_000)
            );
            return;
          }
          const failure: MoversFailure | null = result.computing
            ? { kind: 'timeout', status: 202, retryAfterMs: null }
            : result.failure;
          clearTimeout(slowTimer);
          answeredAtRef.current = nowRef.current();
          if (result.data) {
            cacheRef.current?.write(key, {
              data: result.data,
              market: result.market,
              savedAt: new Date(nowRef.current()).toISOString(),
            });
          }
          setState((prev) => ({
            key,
            slow: false,
            saved: result.data ? null : prev.saved,
            // A failed refresh keeps the overview already on screen for this same query.
            data: result.data ?? (failure ? prev.data : null),
            market: result.market ?? (failure ? prev.market : null),
            loading: false,
            refreshing: false,
            computing: false,
            unsupported: result.unsupported,
            failure,
            error: failure ? moneyFlowFailureCopy(failure) : null,
          }));
          // The server is building a newer read behind this one: pick it up when it lands.
          if (result.data && result.market?.refresh.inProgress) {
            if (refreshPolls < MONEY_FLOW_REFRESH_POLLS) {
              refreshPolls += 1;
              pollTimer = setTimeout(run, MONEY_FLOW_REFRESH_POLL_MS);
            }
          }
        })
        .catch(() => {
          // Only an abort rejects, and an aborted request has nothing to report.
        });
    };
    run();

    return () => {
      alive = false;
      controller.abort();
      clearTimeout(slowTimer);
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [days, game, key, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // Coming back to a page that answered long ago asks again (a new day, a repaired one).
  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      const answeredAt = answeredAtRef.current;
      if (answeredAt != null && nowRef.current() - answeredAt >= MONEY_FLOW_RECHECK_MS) {
        answeredAtRef.current = null;
        setAttempt((n) => n + 1);
      }
    };
    document.addEventListener('visibilitychange', recheck);
    window.addEventListener('focus', recheck);
    return () => {
      document.removeEventListener('visibilitychange', recheck);
      window.removeEventListener('focus', recheck);
    };
  }, []);

  // The render right after a switch still holds the old query's state: hide it.
  if (state.key !== key) return { ...blank(key), retry };
  return { ...state, retry };
}
