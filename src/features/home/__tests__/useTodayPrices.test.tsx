import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BatchQuoteItem } from '../../card-research/quote';
import { useTodayPrices } from '../useTodayPrices';

const pending: Array<{
  items: Array<{ cardId: string; game: string; finish?: string | null }>;
  resolve: (answers: BatchQuoteItem[]) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
}> = [];

vi.mock('../../card-research/quote', () => ({
  fetchCardQuotes: (
    items: Array<{ cardId: string; game: string; finish?: string | null }>,
    options?: { signal?: AbortSignal }
  ) =>
    new Promise<BatchQuoteItem[]>((resolve, reject) => {
      pending.push({ items, resolve, reject, signal: options?.signal });
    }),
}));

const priced = (cardId: string, price: number | null): BatchQuoteItem =>
  ({ cardId, found: true, quote: { price, finishDefaulted: false } }) as BatchQuoteItem;

afterEach(() => {
  pending.length = 0;
});

describe('useTodayPrices', () => {
  it('never shows one game’s prices after switching to the other, even when the answer lands late', async () => {
    const pokemon = [{ cardId: 'swsh7-215', finish: 'holofoil' }];
    const onePiece = [{ cardId: 'OP-05::OP05-119::Monkey.D.Luffy', finish: null }];
    const { result, rerender } = renderHook(({ game, prints }) => useTodayPrices(game, prints), {
      initialProps: { game: 'pokemon' as const, prints: pokemon } as const,
    });
    expect(result.current.status).toBe('loading');
    expect(pending).toHaveLength(1);

    rerender({ game: 'onepiece', prints: onePiece } as never);
    expect(result.current.status).toBe('loading');
    expect(pending[0].signal?.aborted).toBe(true);

    // The Pokémon answer arrives after the switch: it must not land.
    await act(async () => pending[0].resolve([priced('swsh7-215', 1482)]));
    expect(result.current.status).toBe('loading');

    await act(async () => pending[1].resolve([priced('OP-05::OP05-119::Monkey.D.Luffy', 319.38)]));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const cents = (result.current as { cents: Map<string, number | null> }).cents;
    expect([...cents.entries()]).toEqual([['OP-05::OP05-119::Monkey.D.Luffy|', 31938]]);
  });

  it('reports a failed request as failed, not as unknown prices, and asks again on retry', async () => {
    const prints = [{ cardId: 'swsh7-215', finish: 'holofoil' }];
    const { result } = renderHook(() => useTodayPrices('pokemon', prints));
    await act(async () => pending[0].reject(new Error('Network Error')));
    expect(result.current.status).toBe('failed');

    act(() => result.current.retry());
    expect(result.current.status).toBe('loading');
    await act(async () => pending[1].resolve([priced('swsh7-215', 1482)]));
    expect(result.current.status).toBe('ready');
  });

  it('asks in chunks of 100 and asks nothing for an empty list', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      cardId: `swsh7-${String(i + 1).padStart(3, '0')}`,
      finish: null,
    }));
    const { result } = renderHook(() => useTodayPrices('pokemon', many));
    expect(pending[0].items).toHaveLength(100);
    await act(async () => pending[0].resolve(pending[0].items.map((i) => priced(i.cardId, 1))));
    expect(pending[1].items).toHaveLength(50);
    await act(async () => pending[1].resolve(pending[1].items.map((i) => priced(i.cardId, 2))));
    expect(result.current.status).toBe('ready');
    expect((result.current as { cents: Map<string, number | null> }).cents.size).toBe(150);

    pending.length = 0;
    const empty = renderHook(() => useTodayPrices('pokemon', []));
    expect(empty.result.current.status).toBe('idle');
    expect(pending).toHaveLength(0);
  });

  it('does not ask again when the same prints arrive as a new list', () => {
    const { rerender } = renderHook(({ prints }) => useTodayPrices('pokemon', prints), {
      initialProps: { prints: [{ cardId: 'a', finish: null }] },
    });
    rerender({ prints: [{ cardId: 'a', finish: null }] });
    expect(pending).toHaveLength(1);
  });
});
