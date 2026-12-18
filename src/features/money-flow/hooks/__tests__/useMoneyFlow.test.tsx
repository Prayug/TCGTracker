import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoneyFlowWindowDays } from '@tcgtracker/shared';
import { useMoneyFlow } from '../useMoneyFlow';
import type {
  MoneyFlowQuery,
  MoneyFlowResponse,
  MoneyFlowResult,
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
});
