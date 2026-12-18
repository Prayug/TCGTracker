import { useCallback, useEffect, useRef, useState } from 'react';
import type { MoneyFlowWindowDays } from '@tcgtracker/shared';
import {
  fetchMoneyFlow,
  moneyFlowKey,
  type FetchMoneyFlowOptions,
  type MoneyFlowMarket,
  type MoneyFlowQuery,
  type MoneyFlowResponse,
  type MoneyFlowResult,
} from '../../../services/moneyFlowApi';
import type { MoversFailure } from '../../../services/moversApi';

/** Give up polling an overview that is still being built after this long. */
export const MONEY_FLOW_COMPUTING_LIMIT_MS = 180_000;

export interface MoneyFlowState {
  /** The game and window this state answers. Never another query's data. */
  key: string;
  data: MoneyFlowResponse | null;
  market: MoneyFlowMarket | null;
  loading: boolean;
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
}

export function moneyFlowFailureCopy(failure: MoversFailure): string {
  switch (failure.kind) {
    case 'offline':
      return 'The price service could not be reached.';
    case 'rate_limited':
      return 'The price service is limiting requests right now.';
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

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = nowRef.current();

    setState((prev) =>
      prev.key === key && prev.data
        ? { ...prev, refreshing: true, failure: null, error: null }
        : blank(key)
    );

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
          setState((prev) => ({
            key,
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
        })
        .catch(() => {
          // Only an abort rejects, and an aborted request has nothing to report.
        });
    };
    run();

    return () => {
      alive = false;
      controller.abort();
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [days, game, key, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  // The render right after a switch still holds the old query's state: hide it.
  if (state.key !== key) return { ...blank(key), retry };
  return { ...state, retry };
}
