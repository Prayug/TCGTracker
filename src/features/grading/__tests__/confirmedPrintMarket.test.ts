import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const getOnePiece = vi.fn();
const getPokemon = vi.fn();
const graded = vi.fn();

vi.mock('../../../services/onepieceApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/onepieceApi')>();
  return {
    ...actual,
    // Keep the real instance's methods (price reading) and replace only the lookup.
    onePieceApi: Object.assign(
      Object.create(Object.getPrototypeOf(actual.onePieceApi) as object) as object,
      actual.onePieceApi,
      { getCardById: (id: string) => getOnePiece(id) }
    ),
  };
});
vi.mock('../../../services/pokemonApi', () => ({
  pokemonApi: { getCardById: (id: string) => getPokemon(id) },
}));
vi.mock('../../../services/gradedPricesApi', () => ({
  fetchGradedPrices: (input: unknown) => graded(input),
}));

import { OnePieceAmbiguousIdError } from '../../../services/onepieceApi';
import { useConfirmedPrintMarket } from '../useConfirmedPrintMarket';

const printings = [1, 2, 3].map((i) => ({
  catalogId: `OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel ${i})`,
  cardImageId: 'OP05-119_p1',
  cardSetId: 'OP05-119',
  cardName: `Monkey.D.Luffy (Parallel ${i})`,
  setId: 'OP-05',
  setName: 'Awakening of the New Era',
}));

const umbreon = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  number: '215',
  set: { id: 'swsh7', name: 'Evolving Skies' },
  images: { small: '', large: '' },
  tcgplayer: { prices: { holofoil: { low: 1300, mid: 1500, high: 1900, market: 1482 } } },
};

beforeEach(() => {
  getOnePiece.mockReset();
  getPokemon.mockReset();
  graded.mockReset();
});

describe('prices for the print the collector confirmed', () => {
  it('looks nothing up before a print is confirmed', () => {
    const { result } = renderHook(() => useConfirmedPrintMarket(null, 'pokemon', ''));
    expect(result.current).toEqual({ card: null, printings: null, market: null, loading: false });
    expect(getPokemon).not.toHaveBeenCalled();
    expect(graded).not.toHaveBeenCalled();
  });

  it('returns the printings of a shared One Piece id, with no price and no graded comps', async () => {
    getOnePiece.mockRejectedValue(new OnePieceAmbiguousIdError('OP05-119_p1', printings));
    const { result } = renderHook(() =>
      useConfirmedPrintMarket('OP05-119_p1', 'onepiece', 'Monkey.D.Luffy')
    );
    await waitFor(() => expect(result.current.printings).toHaveLength(3));
    expect(result.current.market).toBeNull();
    expect(result.current.card).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(graded).not.toHaveBeenCalled();
  });

  it('prices the chosen catalog id once the collector picks a printing', async () => {
    getOnePiece.mockImplementation(async (id: string) => {
      if (id === 'OP05-119_p1') throw new OnePieceAmbiguousIdError(id, printings);
      return {
        id,
        name: 'Monkey.D.Luffy (Parallel 2)',
        images: { small: '', large: '' },
        set: { id: 'OP-05', name: 'Awakening of the New Era' },
        number: 'OP05-119',
        marketPrice: 412.5,
      };
    });
    graded.mockResolvedValue({ prices: [{ grader: 'PSA', grade: '10', price: 2000 }] });
    const { result, rerender } = renderHook(
      ({ id }) => useConfirmedPrintMarket(id, 'onepiece', 'Luffy'),
      {
        initialProps: { id: 'OP05-119_p1' },
      }
    );
    await waitFor(() => expect(result.current.printings).toHaveLength(3));
    rerender({ id: printings[1].catalogId });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.printings).toBeNull();
    expect(result.current.card?.id).toBe(printings[1].catalogId);
    expect(getOnePiece).toHaveBeenLastCalledWith(printings[1].catalogId);
    expect(result.current.market).toEqual({ raw: 412.5, psa: { 8: null, 9: null, 10: 2000 } });
  });

  it('drops a late answer for the print the collector moved away from', async () => {
    let release: (card: unknown) => void = () => {};
    getPokemon.mockImplementation(
      (id: string) =>
        new Promise((resolve) => {
          if (id === 'swsh7-215') release = resolve;
          else resolve({ ...umbreon, id, name: 'Other' });
        })
    );
    graded.mockResolvedValue(null);
    const { result, rerender } = renderHook(
      ({ id }) => useConfirmedPrintMarket(id, 'pokemon', 'x'),
      {
        initialProps: { id: 'swsh7-215' as string },
      }
    );
    rerender({ id: 'swsh7-94' });
    await waitFor(() => expect(result.current.card?.id).toBe('swsh7-94'));
    release(umbreon);
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.card?.id).toBe('swsh7-94');
  });

  it('keeps an unknown raw price unknown instead of zero', async () => {
    getPokemon.mockResolvedValue({ ...umbreon, tcgplayer: { prices: {} } });
    graded.mockResolvedValue(null);
    const { result } = renderHook(() => useConfirmedPrintMarket('swsh7-215', 'pokemon', 'x'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.market?.raw ?? null).toBeNull();
  });

  it('reads the raw price of the finish the collector picked, never another finish', async () => {
    getPokemon.mockResolvedValue({
      ...umbreon,
      id: 'swsh7-150',
      preferredVariant: 'normal',
      tcgplayer: {
        prices: {
          normal: { low: 0.1, mid: 0.3, high: 1, market: 0.27 },
          reverseHolofoil: { low: 0.3, mid: 0.6, high: 2, market: 0.58 },
        },
      },
    });
    graded.mockResolvedValue(null);
    const { result, rerender } = renderHook(
      ({ finish }) => useConfirmedPrintMarket('swsh7-150', 'pokemon', 'x', finish),
      { initialProps: { finish: null as string | null } }
    );
    await waitFor(() => expect(result.current.market?.raw).toBe(0.27));
    rerender({ finish: 'reverseHolofoil' });
    await waitFor(() => expect(result.current.market?.raw).toBe(0.58));
  });
});
