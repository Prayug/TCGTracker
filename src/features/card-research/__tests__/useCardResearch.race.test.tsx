import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PokemonCard } from '../../../types/pokemon';

/** A promise the test settles by hand, so responses can arrive out of order. */
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const pending = vi.hoisted(() => ({
  card: new Map<string, Deferred<unknown>>(),
  history: new Map<string, Deferred<unknown>>(),
  graded: new Map<string, Deferred<unknown>>(),
  thesis: new Map<string, Deferred<unknown>>(),
  quote: new Map<string, Deferred<unknown>>(),
  quoteSignals: new Map<string, AbortSignal | undefined>(),
}));

function slot(map: Map<string, Deferred<unknown>>, key: string): Deferred<unknown> {
  let d = map.get(key);
  if (!d) {
    d = deferred<unknown>();
    map.set(key, d);
  }
  return d;
}

vi.mock('../../../services/pokemonApi', () => ({
  pokemonApi: { getCardById: (id: string) => slot(pending.card, id).promise },
}));
vi.mock('../../../services/onepieceApi', async (importOriginal) => ({
  OnePieceAmbiguousIdError: (await importOriginal<typeof import('../../../services/onepieceApi')>())
    .OnePieceAmbiguousIdError,
  onePieceApi: {
    getCardById: (id: string) => slot(pending.card, id).promise,
    getPriceHistory: (id: string) => slot(pending.history, `${id}|normal`).promise,
    extractCardPrice: () => 0,
  },
}));
vi.mock('../../../services/priceHistoryApi', () => ({
  PriceHistoryApi: {
    getPokemonCardPriceHistory: (c: { id: string; variant?: string }) =>
      slot(pending.history, `${c.id}|${c.variant}`).promise,
  },
}));
vi.mock('../../../services/populationApi', () => ({
  fetchCardPopulation: () => new Promise(() => undefined),
}));
vi.mock('../../../services/gradedPricesApi', () => ({
  fetchGradedPrices: (c: { cardId: string; variant: string }) =>
    slot(pending.graded, `${c.cardId}|${c.variant}`).promise,
  fetchGradedSpreads: () => Promise.resolve(null),
  fetchAllGradedPriceHistory: () => new Promise(() => undefined),
}));
vi.mock('../../../services/buyThesisApi', () => ({
  fetchBuyThesis: (id: string, o?: { finish?: string | null }) =>
    slot(pending.thesis, `${id}|${o?.finish ?? 'normal'}`).promise,
}));
vi.mock('../quote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../quote')>()),
  fetchCardQuote: (id: string, q: { finish?: string | null; signal?: AbortSignal }) => {
    const key = `${id}|${q.finish ?? 'normal'}`;
    pending.quoteSignals.set(key, q.signal);
    return slot(pending.quote, key).promise;
  },
}));

import { useCardResearch } from '../useCardResearch';
import { OnePieceAmbiguousIdError } from '../../../services/onepieceApi';

function pokemon(id: string, name: string): PokemonCard {
  return {
    id,
    name,
    images: { small: '', large: '' },
    set: { id: id.split('-')[0], name: 'Set', releaseDate: '2021-08-27', total: 200 },
    number: id.split('-')[1],
    types: ['Darkness'],
    tcgplayer: {
      prices: {
        reverseHolofoil: { market: 900 },
        holofoil: { market: 10 },
      },
    },
  };
}

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const points = (price: number) => [{ date: '2026-12-17', price }];
const gradedFor = (cardId: string, price: number) => ({
  cardId,
  prices: [{ grader: 'psa', grade: '10', price }],
});
const thesisFor = (cardId: string, currentPrice: number) => ({ cardId, currentPrice });
const quoteFor = (cardId: string, finish: string) => ({
  cardId,
  game: 'pokemon',
  finishDefaulted: false,
  finishes: [],
  quote: { status: 'unknown', identity: { finish } },
  receipt: {},
});

beforeEach(() => {
  Object.values(pending).forEach((map) => map.clear());
});

describe('useCardResearch: nothing of the old identity under the new one', () => {
  it('defaults to the fixed-order finish, not the most expensive one', async () => {
    const { result } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'a-1' },
    });
    slot(pending.card, 'a-1').resolve(pokemon('a-1', 'Card A'));
    await flush();
    // reverseHolofoil is 90 times dearer; holofoil is still the default.
    expect(result.current.finish).toBe('holofoil');
    expect(result.current.finishes.map((f) => f.key)).toEqual(['holofoil', 'reverseHolofoil']);
  });

  it('fast navigation: card A data never shows under card B, even when A answers late', async () => {
    const { result, rerender } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'a-1' },
    });
    slot(pending.card, 'a-1').resolve(pokemon('a-1', 'Card A'));
    await flush();
    slot(pending.history, 'a-1|holofoil').resolve(points(111));
    slot(pending.graded, 'a-1|holofoil').resolve(gradedFor('a-1', 5000));
    slot(pending.thesis, 'a-1|holofoil').resolve(thesisFor('a-1', 111));
    slot(pending.quote, 'a-1|holofoil').resolve(quoteFor('a-1', 'holofoil'));
    await flush();
    expect(result.current.history).toEqual(points(111));
    expect(result.current.gradedRows).toHaveLength(1);
    expect(result.current.thesis).toMatchObject({ cardId: 'a-1' });
    expect(result.current.serverQuote).toMatchObject({ cardId: 'a-1' });

    // Navigate. The very first render under B must already be clean.
    rerender({ id: 'b-2' });
    expect(result.current.card).toBeNull();
    expect(result.current.history).toEqual([]);
    expect(result.current.gradedRows).toEqual([]);
    expect(result.current.graded).toBeNull();
    expect(result.current.thesis).toBeNull();
    expect(result.current.serverQuote).toBeNull();
    expect(result.current.historyLoading).toBe(true);
    expect(result.current.thesisLoading).toBe(true);

    // Navigate again before B answers, then let everything answer backwards.
    rerender({ id: 'c-3' });
    slot(pending.card, 'c-3').resolve(pokemon('c-3', 'Card C'));
    await flush();
    slot(pending.history, 'c-3|holofoil').resolve(points(333));
    slot(pending.thesis, 'c-3|holofoil').resolve(thesisFor('c-3', 333));
    slot(pending.quote, 'c-3|holofoil').resolve(quoteFor('c-3', 'holofoil'));
    await flush();
    // B's responses arrive after C's.
    slot(pending.card, 'b-2').resolve(pokemon('b-2', 'Card B'));
    slot(pending.thesis, 'b-2|holofoil').resolve(thesisFor('b-2', 222));
    slot(pending.history, 'b-2|holofoil').resolve(points(222));
    await flush();

    expect(result.current.card?.id).toBe('c-3');
    expect(result.current.history).toEqual(points(333));
    expect(result.current.thesis).toMatchObject({ cardId: 'c-3', currentPrice: 333 });
    expect(result.current.serverQuote).toMatchObject({ cardId: 'c-3' });
    expect(result.current.researchKey).toBe('c-3\u0001holofoil');
  });

  it('switching finish: the old finish chart, guides and quote vanish at once and a late old response is dropped', async () => {
    const { result } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'a-1' },
    });
    slot(pending.card, 'a-1').resolve(pokemon('a-1', 'Card A'));
    await flush();
    slot(pending.history, 'a-1|holofoil').resolve(points(10));
    slot(pending.graded, 'a-1|holofoil').resolve(gradedFor('a-1', 5000));
    slot(pending.quote, 'a-1|holofoil').resolve(quoteFor('a-1', 'holofoil'));
    await flush();
    expect(result.current.history).toEqual(points(10));

    act(() => result.current.setFinish('reverseHolofoil'));
    expect(result.current.finish).toBe('reverseHolofoil');
    expect(result.current.history).toEqual([]);
    expect(result.current.gradedRows).toEqual([]);
    expect(result.current.serverQuote).toBeNull();
    expect(result.current.quoteLoading).toBe(true);
    // The request for the finish that was left is cancelled.
    expect(pending.quoteSignals.get('a-1|holofoil')?.aborted).toBe(true);

    // Back to holofoil and again to reverse, then answer in the wrong order.
    pending.history.delete('a-1|holofoil');
    pending.quote.delete('a-1|holofoil');
    act(() => result.current.setFinish('holofoil'));
    act(() => result.current.setFinish('reverseHolofoil'));
    slot(pending.history, 'a-1|reverseHolofoil').resolve(points(900));
    slot(pending.quote, 'a-1|reverseHolofoil').resolve(quoteFor('a-1', 'reverseHolofoil'));
    await flush();
    slot(pending.history, 'a-1|holofoil').resolve(points(10)); // late, for the finish left behind
    slot(pending.quote, 'a-1|holofoil').resolve(quoteFor('a-1', 'holofoil'));
    await flush();

    expect(result.current.history).toEqual(points(900));
    expect(result.current.serverQuote).toMatchObject({
      quote: { identity: { finish: 'reverseHolofoil' } },
    });
  });

  it('the analysis follows the finish on the page, and a late answer for the old finish is dropped', async () => {
    const { result } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'a-1' },
    });
    slot(pending.card, 'a-1').resolve(pokemon('a-1', 'Card A'));
    await flush();
    expect(pending.thesis.has('a-1|holofoil')).toBe(true);
    expect(result.current.thesisLoading).toBe(true);

    act(() => result.current.setFinish('reverseHolofoil'));
    expect(pending.thesis.has('a-1|reverseHolofoil')).toBe(true);
    slot(pending.thesis, 'a-1|reverseHolofoil').resolve(thesisFor('a-1', 900));
    await flush();
    slot(pending.thesis, 'a-1|holofoil').resolve(thesisFor('a-1', 10)); // late, finish left behind
    await flush();

    expect(result.current.thesis).toMatchObject({ currentPrice: 900 });
    expect(result.current.thesisLoading).toBe(false);
    act(() => result.current.setFinish('holofoil'));
    expect(result.current.thesis).toBeNull();
    expect(result.current.thesisLoading).toBe(true);
  });

  it('a finish chosen on one card does not carry to the next card', async () => {
    const { result, rerender } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'a-1' },
    });
    slot(pending.card, 'a-1').resolve(pokemon('a-1', 'Card A'));
    await flush();
    act(() => result.current.setFinish('reverseHolofoil'));
    rerender({ id: 'b-2' });
    slot(pending.card, 'b-2').resolve(pokemon('b-2', 'Card B'));
    await flush();
    expect(result.current.finish).toBe('holofoil');
  });

  it('a One Piece number shared by several printings offers them instead of "not found"', async () => {
    const { result } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'OP05-119' },
    });
    const candidates = [
      {
        catalogId: 'OP-05::OP05-119::Monkey.D.Luffy',
        cardImageId: 'OP05-119',
        cardSetId: 'OP05-119',
        cardName: 'Monkey.D.Luffy',
        setId: 'OP-05',
        setName: 'Awakening of the New Era',
      },
      {
        catalogId: 'PRB-01::OP05-119::Monkey.D.Luffy',
        cardImageId: 'OP05-119',
        cardSetId: 'OP05-119',
        cardName: 'Monkey.D.Luffy',
        setId: 'PRB-01',
        setName: 'Premium Booster',
      },
    ];
    slot(pending.card, 'OP05-119').reject(new OnePieceAmbiguousIdError('OP05-119', candidates));
    await flush();
    expect(result.current.cardMissing).toBe(false);
    expect(result.current.cardLoading).toBe(false);
    expect(result.current.cardCandidates.map((c) => c.setId)).toEqual(['OP-05', 'PRB-01']);
  });

  it('switching game: a One Piece id after a Pokemon id shows no Pokemon analysis', async () => {
    const { result, rerender } = renderHook(({ id }) => useCardResearch(id, undefined), {
      initialProps: { id: 'a-1' },
    });
    slot(pending.card, 'a-1').resolve(pokemon('a-1', 'Card A'));
    slot(pending.thesis, 'a-1|holofoil').resolve(thesisFor('a-1', 111));
    await flush();
    expect(result.current.thesis).not.toBeNull();
    rerender({ id: 'OP01-001' });
    expect(result.current.isOP).toBe(true);
    expect(result.current.thesis).toBeNull();
    expect(result.current.thesisLoading).toBe(false);
    expect(result.current.card).toBeNull();
    expect(result.current.history).toEqual([]);
  });
});
