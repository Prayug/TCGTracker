import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoneyFlowWindowDays } from '@tcgtracker/shared';
import {
  MONEY_FLOW_RECHECK_MS,
  MONEY_FLOW_REFRESH_POLL_MS,
  MONEY_FLOW_SLOW_MS,
  useMoneyFlow,
} from '../useMoneyFlow';
import type {
  MoneyFlowCache,
  MoneyFlowQuery,
  MoneyFlowResponse,
  MoneyFlowResult,
  SavedMoneyFlow,
} from '../../../../services/moneyFlowApi';

interface Pending {
  query: MoneyFlowQuery;
  resolve: (result: MoneyFlowResult) => void;
  signal?: AbortSignal;
}

function deferredFetcher() {
  const calls: Pending[] = [];
  const fetcher = (query: MoneyFlowQuery, options: { signal?: AbortSignal }) =>
    new Promise<MoneyFlowResult>((resolve) => {
      calls.push({ query, resolve, signal: options.signal });
    });
  return { calls, fetcher };
}

const overview = (days: number, date: string) => ({ days, date }) as unknown as MoneyFlowResponse;

const ready = (days: number, date: string): MoneyFlowResult => ({
  data: overview(days, date),
  market: null,
  computing: false,
  unsupported: false,
  failure: null,
  retryAfterMs: null,
});

const building: MoneyFlowResult = {
  data: null,
  market: null,
  computing: true,
  unsupported: false,
  failure: null,
  retryAfterMs: 3000,
};

const flush = () => act(async () => undefined);

describe('useMoneyFlow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the game with the window', () => {
    const { calls, fetcher } = deferredFetcher();
    renderHook(() => useMoneyFlow(30, 'onepiece', { fetcher }));
    expect(calls[0].query).toEqual({ days: 30, game: 'onepiece' });
  });

  it('polls while the overview is being built and never treats that answer as an overview', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() => useMoneyFlow(7, 'pokemon', { fetcher }));
    calls[0].resolve(building);
    await flush();
    expect(result.current.computing).toBe(true);
    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(calls).toHaveLength(2);
    calls[1].resolve(ready(7, '2026-03-20'));
    await flush();
    expect(result.current.computing).toBe(false);
    expect(result.current.data?.date).toBe('2026-03-20');
  });

  it('stops polling after the limit and reports a timeout', async () => {
    const { calls, fetcher } = deferredFetcher();
    let clock = 0;
    const { result } = renderHook(() => useMoneyFlow(7, 'pokemon', { fetcher, now: () => clock }));
    clock = 181_000;
    calls[0].resolve(building);
    await flush();
    expect(result.current.computing).toBe(false);
    expect(result.current.failure?.kind).toBe('timeout');
    expect(result.current.error).toMatch(/too long/);
  });

  it('drops the old window at once and ignores its late answer', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result, rerender } = renderHook(
      ({ days }: { days: MoneyFlowWindowDays }) => useMoneyFlow(days, 'pokemon', { fetcher }),
      { initialProps: { days: 7 as MoneyFlowWindowDays } }
    );
    calls[0].resolve(ready(7, '2026-03-20'));
    await flush();
    expect(result.current.data?.days).toBe(7);

    rerender({ days: 30 });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    rerender({ days: 90 });
    expect(calls).toHaveLength(3);
    expect(calls[1].signal?.aborted).toBe(true);

    calls[2].resolve(ready(90, '2026-03-20'));
    await flush();
    calls[1].resolve(ready(30, '2026-03-20'));
    await flush();
    expect(result.current.data?.days).toBe(90);
  });

  it('switches game mid-flight without showing the old game, its late answer or its saved copy', async () => {
    const store = new Map<string, SavedMoneyFlow>([
      [
        'pokemon:7',
        {
          data: overview(7, '2026-12-17') as SavedMoneyFlow['data'],
          market: null,
          savedAt: '2026-12-17T21:00:00.000Z',
        },
      ],
    ]);
    const cache: MoneyFlowCache = {
      read: (key) => store.get(key) ?? null,
      write: (key, value) => store.set(key, value),
    };
    const { calls, fetcher } = deferredFetcher();
    const { result, rerender } = renderHook(
      ({ game }: { game: string }) => useMoneyFlow(7, game, { fetcher, cache }),
      { initialProps: { game: 'pokemon' } }
    );
    await flush();
    expect(result.current.saved?.data.date).toBe('2026-12-17');

    rerender({ game: 'onepiece' });
    // The very render after the switch already belongs to the new game.
    expect(result.current.key).toBe('onepiece:7');
    expect(result.current.saved).toBeNull();
    expect(result.current.data).toBeNull();
    expect(calls[0].signal?.aborted).toBe(true);
    expect(calls[1].query).toEqual({ days: 7, game: 'onepiece' });

    // The Pokémon answer arrives late, after One Piece answered: it is ignored and not saved.
    await act(async () =>
      calls[1].resolve({ ...building, computing: false, unsupported: true, retryAfterMs: null })
    );
    vi.setSystemTime(new Date('2026-12-18T17:00:00.000Z'));
    await act(async () => calls[0].resolve(ready(7, '2026-12-18')));
    expect(result.current.unsupported).toBe(true);
    expect(result.current.data).toBeNull();
    expect(store.get('pokemon:7')?.savedAt).toBe('2026-12-17T21:00:00.000Z');
  });

  it('asks again when a page left open is looked at on a later day, keeping the old read dated meanwhile', async () => {
    vi.setSystemTime(new Date('2026-12-17T23:50:00.000Z'));
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() =>
      useMoneyFlow(7, 'pokemon', { fetcher, cache: null, now: () => Date.now() })
    );
    await act(async () => calls[0].resolve(ready(7, '2026-12-17')));
    expect(result.current.data?.date).toBe('2026-12-17');

    // A glance soon after does not refetch.
    vi.setSystemTime(new Date('2026-12-17T23:55:00.000Z'));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(calls).toHaveLength(1);

    // Back the next morning: the old day stays on screen while the new one loads.
    vi.setSystemTime(new Date('2026-12-18T08:00:00.000Z'));
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(calls).toHaveLength(2);
    expect(result.current.data?.date).toBe('2026-12-17');
    expect(result.current.refreshing).toBe(true);
    await act(async () => calls[1].resolve(ready(7, '2026-12-18')));
    expect(result.current.data?.date).toBe('2026-12-18');
    expect(result.current.refreshing).toBe(false);
    expect(MONEY_FLOW_RECHECK_MS).toBeLessThan(9 * 60 * 60_000);
  });

  it('keeps the last overview and says why when a refresh of the same window fails', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() => useMoneyFlow(7, 'pokemon', { fetcher }));
    calls[0].resolve(ready(7, '2026-03-19'));
    await flush();

    act(() => result.current.retry());
    expect(result.current.refreshing).toBe(true);
    expect(result.current.data?.date).toBe('2026-03-19');
    calls[1].resolve({
      ...building,
      computing: false,
      failure: { kind: 'rate_limited', status: 429, retryAfterMs: 30_000 },
    });
    await flush();
    expect(result.current.data?.date).toBe('2026-03-19');
    expect(result.current.failure?.kind).toBe('rate_limited');
    expect(result.current.error).toBe(
      'The price service is limiting requests; try again in about 30 seconds.'
    );
    expect(result.current.refreshing).toBe(false);

    // The same date refetched after a repair replaces what was on screen.
    act(() => result.current.retry());
    calls[2].resolve({
      ...ready(7, '2026-03-19'),
      data: { ...overview(7, '2026-03-19'), generatedAt: 'repaired' },
    });
    await flush();
    expect(result.current.data?.generatedAt).toBe('repaired');
    expect(result.current.error).toBeNull();
  });

  it('reports an unsupported game without an error', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() => useMoneyFlow(7, 'onepiece', { fetcher }));
    calls[0].resolve({ ...building, computing: false, unsupported: true });
    await flush();
    expect(result.current.unsupported).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('offers the dated copy this device saved while a slow request runs, apart from live data', async () => {
    const store = new Map<string, SavedMoneyFlow>([
      [
        'pokemon:30',
        {
          data: overview(30, '2026-12-17') as SavedMoneyFlow['data'],
          market: null,
          savedAt: '2026-12-17T21:00:00.000Z',
        },
      ],
    ]);
    const cache: MoneyFlowCache = {
      read: (key) => store.get(key) ?? null,
      write: (key, value) => store.set(key, value),
    };
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() => useMoneyFlow(30, 'pokemon', { fetcher, cache }));
    await flush();
    expect(result.current.data).toBeNull();
    expect(result.current.saved?.savedAt).toBe('2026-12-17T21:00:00.000Z');
    expect(result.current.slow).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(MONEY_FLOW_SLOW_MS);
    });
    expect(result.current.slow).toBe(true);
    expect(result.current.loading).toBe(true);

    vi.setSystemTime(new Date('2026-12-18T17:00:00.000Z'));
    await act(async () => calls[0].resolve(ready(30, '2026-12-18')));
    expect(result.current.slow).toBe(false);
    expect(result.current.saved).toBeNull();
    expect(result.current.data?.date).toBe('2026-12-18');
    expect(store.get('pokemon:30')?.savedAt).toBe('2026-12-18T17:00:00.000Z');
  });

  it('keeps the saved copy and says why when the request fails', async () => {
    const store = new Map<string, SavedMoneyFlow>([
      [
        'pokemon:7',
        {
          data: overview(7, '2026-12-17') as SavedMoneyFlow['data'],
          market: null,
          savedAt: '2026-12-17T21:00:00.000Z',
        },
      ],
    ]);
    const cache: MoneyFlowCache = {
      read: (key) => store.get(key) ?? null,
      write: (key, value) => store.set(key, value),
    };
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() => useMoneyFlow(7, 'pokemon', { fetcher, cache }));
    await act(async () =>
      calls[0].resolve({
        data: null,
        market: null,
        computing: false,
        unsupported: false,
        failure: { kind: 'timeout', status: null, retryAfterMs: null },
        retryAfterMs: null,
      })
    );
    expect(result.current.data).toBeNull();
    expect(result.current.saved?.data.date).toBe('2026-12-17');
    expect(result.current.error).toMatch(/too long/);
  });

  it('keeps the dated overview while the server rebuilds, then swaps in the new read', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() => useMoneyFlow(30, 'pokemon', { fetcher, cache: null }));
    const rebuilding = {
      ...ready(30, '2026-12-17'),
      market: {
        status: 'healthy',
        bases: { raw: null, psa10: null },
        dataVersion: 'old',
        computedAt: '2026-12-17T22:00:00.000Z',
        computeMs: 400,
        refresh: { inProgress: true, retryAfterMs: null },
      },
    } as MoneyFlowResult;
    await act(async () => calls[0].resolve(rebuilding));
    expect(result.current.data?.date).toBe('2026-12-17');
    expect(calls).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(MONEY_FLOW_REFRESH_POLL_MS);
    });
    expect(calls).toHaveLength(2);
    expect(result.current.data?.date).toBe('2026-12-17');
    await act(async () => calls[1].resolve(ready(30, '2026-12-18')));
    expect(result.current.data?.date).toBe('2026-12-18');

    await act(async () => {
      vi.advanceTimersByTime(MONEY_FLOW_REFRESH_POLL_MS * 3);
    });
    expect(calls).toHaveLength(2);
  });
});
