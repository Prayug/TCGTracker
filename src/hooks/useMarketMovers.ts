import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchMovers,
  moversCacheKey,
  peekMovers,
  type FetchMoversOptions,
  type MoversQuery,
  type MoversResult,
} from '../services/moversApi';

/** A request with no answer after this long is shown as slow, with ways to keep going. */
export const MOVERS_SLOW_AFTER_MS = 4_000;
/** Give up polling a summary that is still being built after this long. */
export const MOVERS_COMPUTING_LIMIT_MS = 180_000;

export interface MarketMoversState {
  /** The query this state answers. Never another game's or window's data. */
  key: string;
  result: MoversResult | null;
  /** Waiting on the first answer for this query. */
  loading: boolean;
  /** A newer copy is being fetched behind the one on screen. */
  revalidating: boolean;
  /** No answer yet after `MOVERS_SLOW_AFTER_MS`, or the server is still building the summary. */
  slow: boolean;
  /** The server answered that it is still building its first summary for this query. */
  computing: boolean;
  /** When the current wait started (ms), for "waiting N seconds". */
  waitingSince: number | null;
}

export interface UseMarketMoversOptions {
  /** Injected in tests. */
  fetcher?: (query: MoversQuery, options: FetchMoversOptions) => Promise<MoversResult>;
  now?: () => number;
  enabled?: boolean;
}

function initialState(query: MoversQuery, now: () => number): MarketMoversState {
  const cachedResult = peekMovers(query);
  return {
    key: moversCacheKey(query),
    result: cachedResult,
    loading: !cachedResult,
    revalidating: Boolean(cachedResult),
    slow: false,
    computing: false,
    waitingSince: now(),
  };
}

/**
 * Movers for one (game, basis, window). Switching any of them drops what was
 * on screen at once and ignores whatever the old request returns later.
 */
export function useMarketMovers(
  query: MoversQuery,
  options: UseMarketMoversOptions = {}
): MarketMoversState & { retry: () => void } {
  const { game, basis, days, limit, minPrice } = query;
  const fetcher = options.fetcher ?? fetchMovers;
  const now = options.now ?? Date.now;
  const enabled = options.enabled ?? true;
  const key = moversCacheKey(query);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<MarketMoversState>(() => initialState(query, now));
  const nowRef = useRef(now);
  nowRef.current = now;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (!enabled) return undefined;
    const current: MoversQuery = { game, basis, days, limit, minPrice };
    const controller = new AbortController();
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = nowRef.current();

    setState(initialState(current, nowRef.current));
    const slowTimer = setTimeout(() => {
      if (alive) setState((prev) => (prev.key === key ? { ...prev, slow: true } : prev));
    }, MOVERS_SLOW_AFTER_MS);

    const run = () => {
      fetcherRef
        .current(current, { signal: controller.signal })
        .then((result) => {
          // A response for a query the user has already left is discarded.
          if (!alive) return;
          const stillBuilding =
            result.computing && nowRef.current() - startedAt < MOVERS_COMPUTING_LIMIT_MS;
          if (stillBuilding) {
            setState((prev) => ({
              ...prev,
              result: result.data ? result : prev.result,
              loading: !result.data && !prev.result?.data,
              revalidating: true,
              slow: true,
              computing: true,
            }));
            retryTimer = setTimeout(
              run,
              Math.min(Math.max(result.retryAfterMs ?? 3000, 1000), 15_000)
            );
            return;
          }
          clearTimeout(slowTimer);
          setState({
            key,
            result: result.computing
              ? { ...result, failure: { kind: 'timeout', status: 202, retryAfterMs: null } }
              : result,
            loading: false,
            revalidating: false,
            slow: false,
            computing: false,
            waitingSince: null,
          });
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
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [game, basis, days, limit, minPrice, key, attempt, enabled]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // The render right after a switch still holds the old query's state: hide it.
  if (state.key !== key) {
    return { ...initialState(query, now), retry };
  }
  return { ...state, retry };
}
