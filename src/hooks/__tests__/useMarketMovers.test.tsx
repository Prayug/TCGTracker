import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMarketMovers } from '../useMarketMovers';
import {
  clearMoversCacheForTests,
  type MoversQuery,
  type MoversResult,
  type TopMoverEntry,
} from '../../services/moversApi';

interface Pending {
  query: MoversQuery;
  resolve: (result: MoversResult) => void;
  signal?: AbortSignal;
}

function deferredFetcher() {
  const calls: Pending[] = [];
  const fetcher = (query: MoversQuery, options: { signal?: AbortSignal }) =>
    new Promise<MoversResult>((resolve) => {
      calls.push({ query, resolve, signal: options.signal });
    });
  return { calls, fetcher };
}

const mover = (name: string): TopMoverEntry =>
  ({
    productId: name,
    name,
    currentPrice: 12,
    previousPrice: 10,
    changePercent: 20,
  }) as unknown as TopMoverEntry;

const live = (game: string, days: number, name: string): MoversResult => ({
  data: { date: '2026-03-20', days, gainers: [mover(name)], losers: [] },
  origin: 'live',
  fetchedAt: 0,
  failure: null,
  computing: false,
  retryAfterMs: null,
});

const building: MoversResult = {
  data: null,
  origin: 'none',
  fetchedAt: null,
  failure: null,
  computing: true,
  retryAfterMs: 3000,
};

const flush = () => act(async () => undefined);

describe('useMarketMovers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearMoversCacheForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks for the new game at once when the game switches mid-flight and drops the old answer', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result, rerender } = renderHook(
      ({ game }: { game: 'pokemon' | 'onepiece' }) =>
        useMarketMovers({ game, basis: 'raw', days: 7, limit: 50 }, { fetcher }),
      { initialProps: { game: 'pokemon' } }
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].query.game).toBe('pokemon');

    rerender({ game: 'onepiece' });
    expect(calls).toHaveLength(2);
    expect(calls[1].query.game).toBe('onepiece');
    expect(calls[0].signal?.aborted).toBe(true);
    expect(result.current.loading).toBe(true);
    expect(result.current.result).toBeNull();

    // The Pokémon answer lands late: it must never appear under One Piece.
    calls[0].resolve(live('pokemon', 7, 'Charizard'));
    await flush();
    expect(result.current.result).toBeNull();
    expect(result.current.loading).toBe(true);

    calls[1].resolve(live('onepiece', 7, 'Luffy'));
    await flush();
    expect(result.current.result?.data?.gainers[0].name).toBe('Luffy');
    expect(result.current.loading).toBe(false);
  });

  it('keeps the newer answer when an older request answers after it', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result, rerender } = renderHook(
      ({ days }: { days: number }) =>
        useMarketMovers({ game: 'pokemon', basis: 'raw', days, limit: 50 }, { fetcher }),
      { initialProps: { days: 7 } }
    );
    rerender({ days: 30 });
    calls[1].resolve(live('pokemon', 30, 'Thirty'));
    await flush();
    calls[0].resolve(live('pokemon', 7, 'Seven'));
    await flush();
    expect(result.current.result?.data?.days).toBe(30);
    expect(result.current.result?.data?.gainers[0].name).toBe('Thirty');
  });

  it('polls while the server builds its first summary, then shows it', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() =>
      useMarketMovers({ game: 'pokemon', basis: 'raw', days: 7, limit: 50 }, { fetcher })
    );
    calls[0].resolve(building);
    await flush();
    expect(result.current.computing).toBe(true);
    expect(result.current.slow).toBe(true);
    expect(result.current.result?.data ?? null).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(calls).toHaveLength(2);
    calls[1].resolve(live('pokemon', 7, 'Ready'));
    await flush();
    expect(result.current.computing).toBe(false);
    expect(result.current.result?.data?.gainers[0].name).toBe('Ready');
  });

  it('marks a request with no answer as slow instead of empty', async () => {
    const { fetcher } = deferredFetcher();
    const { result } = renderHook(() =>
      useMarketMovers({ game: 'pokemon', basis: 'raw', days: 7, limit: 50 }, { fetcher })
    );
    expect(result.current.slow).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(4000);
    });
    expect(result.current.slow).toBe(true);
    expect(result.current.loading).toBe(true);
  });

  it('asks again on retry', async () => {
    const { calls, fetcher } = deferredFetcher();
    const { result } = renderHook(() =>
      useMarketMovers({ game: 'pokemon', basis: 'raw', days: 7, limit: 50 }, { fetcher })
    );
    calls[0].resolve({
      ...building,
      computing: false,
      failure: { kind: 'offline', status: 530, retryAfterMs: null },
    });
    await flush();
    expect(result.current.result?.failure?.kind).toBe('offline');
    act(() => result.current.retry());
    expect(calls).toHaveLength(2);
  });
});
