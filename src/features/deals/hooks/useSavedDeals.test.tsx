/**
 * Saved listings belong to one game. A game switch used to keep the other
 * game's rows on screen until the new list arrived, and kept them for good
 * when that load failed; a save that failed went unreported. Every listing
 * here is synthetic and no request leaves the test.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Deal, SavedEbayDeal } from '../types';

const state = vi.hoisted(() => ({ game: 'pokemon' as 'pokemon' | 'onepiece' }));
const api = vi.hoisted(() => ({
  fetchSavedDeals: vi.fn(),
  saveDeal: vi.fn(),
  unsaveDeal: vi.fn(),
  dismissDeal: vi.fn(),
}));

vi.mock('../../../contexts/GameContext', () => ({ useGame: () => ({ game: state.game }) }));
vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: true, openAuthModal: vi.fn() }),
}));
vi.mock('../../../services/dealsApi', () => api);

import { useSavedDeals } from './useSavedDeals';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const row = (id: string, game: 'pokemon' | 'onepiece'): SavedEbayDeal => ({
  id: Number(id),
  userId: 1,
  game,
  ebayListingId: id,
  cardId: game === 'pokemon' ? 'swsh7-215' : 'OP-05::OP05-119::Monkey.D.Luffy',
  uniqueIdentifier: 'fixture',
  listingUrl: `https://www.ebay.com/itm/${id}`,
  listingPrice: 100,
  shippingPrice: 5,
  marketPriceSnapshot: 140,
  discountPercentSnapshot: 25,
  matchConfidence: 0.9,
  listingEndTime: null,
  status: 'active',
  createdAt: '2026-12-01 10:00:00',
  updatedAt: '2026-12-01 10:00:00',
  currentMarketValue: 150,
  basis: null,
});

const flush = () => act(async () => {});

afterEach(() => {
  vi.clearAllMocks();
  state.game = 'pokemon';
});

describe('useSavedDeals', () => {
  it("never shows the other game's saved rows, even when the new game's list fails", async () => {
    const pokemon = deferred<SavedEbayDeal[]>();
    const onePiece = deferred<SavedEbayDeal[]>();
    api.fetchSavedDeals
      .mockImplementationOnce(() => pokemon.promise)
      .mockImplementationOnce(() => onePiece.promise);
    const { result, rerender } = renderHook(() => useSavedDeals());
    await act(async () => pokemon.resolve([row('1', 'pokemon')]));
    expect(result.current.saved.map((r) => r.ebayListingId)).toEqual(['1']);

    state.game = 'onepiece';
    rerender();
    // Before the One Piece list arrives: nothing, not the Pokemon rows.
    expect(result.current.saved).toEqual([]);
    expect(result.current.savedIds.has('1')).toBe(false);

    await act(async () => onePiece.reject(new Error('Network Error')));
    expect(result.current.saved).toEqual([]);
    expect(result.current.failed).toBe(true);

    // Back on Pokemon the earlier list is that game's own, and its failure flag is not carried.
    api.fetchSavedDeals.mockImplementationOnce(async () => [row('1', 'pokemon')]);
    state.game = 'pokemon';
    rerender();
    await flush();
    expect(result.current.failed).toBe(false);
    expect(result.current.saved.map((r) => r.ebayListingId)).toEqual(['1']);
  });

  it('drops a late answer for a load that a newer one replaced', async () => {
    const afterSave = deferred<SavedEbayDeal[]>();
    api.fetchSavedDeals
      .mockImplementationOnce(async () => [])
      .mockImplementationOnce(() => afterSave.promise)
      .mockImplementationOnce(async () => [row('9', 'onepiece')]);
    api.saveDeal.mockResolvedValue(undefined);
    const { result, rerender } = renderHook(() => useSavedDeals());
    await flush();

    // Saving reloads the list; the reader switches game before that reload answers.
    let saving: Promise<void> | undefined;
    act(() => {
      saving = result.current.toggleSave({ listingId: '1', cardName: 'Umbreon VMAX' } as Deal);
    });
    await flush();
    state.game = 'onepiece';
    rerender();
    await flush();
    expect(result.current.saved.map((r) => r.ebayListingId)).toEqual(['9']);

    await act(async () => {
      afterSave.resolve([row('1', 'pokemon')]);
      await saving;
    });
    expect(result.current.saved.map((r) => r.ebayListingId)).toEqual(['9']);
  });

  it('reports a save that did not go through instead of failing silently', async () => {
    api.fetchSavedDeals.mockResolvedValue([]);
    api.saveDeal.mockRejectedValue(new Error('Request failed with status code 500'));
    const { result } = renderHook(() => useSavedDeals());
    await flush();
    await act(async () => {
      await result.current.toggleSave({ listingId: '1', cardName: 'Umbreon VMAX' } as Deal);
    });
    expect(result.current.actionError).toBe('Could not save Umbreon VMAX. Try again.');
    expect(api.fetchSavedDeals).toHaveBeenCalledTimes(1);

    api.unsaveDeal.mockRejectedValue(new Error('Network Error'));
    await act(async () => {
      await result.current.remove('1');
    });
    expect(result.current.actionError).toBe('Could not remove that listing from Saved. Try again.');
  });
});
