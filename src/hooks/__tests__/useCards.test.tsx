import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { configure, renderHook, waitFor } from '@testing-library/react';
import type { OnePieceCard } from '../../types/onepiece';

configure({ asyncUtilTimeout: 10000 });
vi.setConfig({ testTimeout: 30000 });

const onePiece = { getSets: vi.fn(), getSetCards: vi.fn(), searchCards: vi.fn() };
vi.mock('../../services/onepieceApi', () => ({
  onePieceApi: {
    getSets: (...a: unknown[]) => onePiece.getSets(...a),
    getSetCards: (...a: unknown[]) => onePiece.getSetCards(...a),
    searchCards: (...a: unknown[]) => onePiece.searchCards(...a),
    extractCardPrice: (card: OnePieceCard) => card.marketPrice ?? card.inventoryPrice ?? 0,
  },
}));

import { cacheService } from '../../services/cacheService';
import {
  type CatalogBrowse,
  type CatalogQuery,
  resetCatalogBrowseSession,
  useCatalogBrowse,
} from '../useCards';

const QUERY: CatalogQuery = {
  q: 'voltkit',
  lang: 'en',
  sort: 'price-high',
  quick: 'all',
  set: '',
  rarity: '',
  type: '',
  price: 'all',
  finish: '',
};

const facetsFor = (search: string) => ({
  sets: [{ value: `Set of ${search}`, count: 1 }],
  rarities: [],
  types: [],
  finishes: [],
});

/** Answers like GET /api/cards/browse: "voltkit" has 150 matches, three of them over $150. */
const answerLikeBrowse = async (input: RequestInfo | URL) => {
  const params = new URL(String(input)).searchParams;
  const search = params.get('query') ?? '';
  const universe = search === 'voltkit' ? 150 : 40;
  const total = params.get('price') === '150-plus' ? 3 : universe;
  return {
    ok: true,
    status: 200,
    json: async () => ({ data: [], total, universe, facets: facetsFor(search) }),
  } as Response;
};
const fetchMock = vi.fn(answerLikeBrowse);

beforeEach(() => {
  fetchMock.mockClear();
  fetchMock.mockImplementation(answerLikeBrowse);
  vi.stubGlobal('fetch', fetchMock);
  cacheService.clear();
  resetCatalogBrowseSession();
  onePiece.getSets.mockReset();
  onePiece.getSetCards.mockReset();
  onePiece.searchCards.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Renders the hook and keeps what every render returned, so one-render slips are visible. */
function track<P extends Partial<CatalogQuery>>(game: 'pokemon' | 'onepiece', initial: P) {
  const seen: { props: P; browse: CatalogBrowse }[] = [];
  const hook = renderHook(
    (props: P) => {
      const browse = useCatalogBrowse(game, { ...QUERY, ...props }, { mode: 'results' });
      seen.push({ props, browse });
      return browse;
    },
    { initialProps: initial }
  );
  return { ...hook, seen };
}

describe('useCatalogBrowse: a count belongs to the query it was counted for', () => {
  it('reads as counting from the first render of a new filter, never as the last total', async () => {
    const { result, rerender, seen } = track('pokemon', { price: 'all' } as Partial<CatalogQuery>);
    await waitFor(() => expect(result.current.total).toBe(150));

    rerender({ price: '150-plus' });
    await waitFor(() => expect(result.current.total).toBe(3));

    const filtered = seen.filter((s) => s.props.price === '150-plus').map((s) => s.browse);
    expect(filtered[0].total).toBeNull();
    expect(filtered[0].isLoading).toBe(true);
    expect(filtered.filter((b) => b.total != null && b.total !== 3)).toEqual([]);
    // The search did not change, so its options stay up while the filter is counted.
    expect(filtered[0].facets).toEqual(facetsFor('voltkit'));
    expect(filtered[0].universe).toBe(150);
  });

  it('drops the options and the universe of the last search when the search changes', async () => {
    const { result, rerender, seen } = track('pokemon', { q: 'voltkit' } as Partial<CatalogQuery>);
    await waitFor(() => expect(result.current.universe).toBe(150));

    rerender({ q: 'emberfox' });
    await waitFor(() => expect(result.current.universe).toBe(40));

    const next = seen.filter((s) => s.props.q === 'emberfox').map((s) => s.browse);
    expect(next[0]).toMatchObject({ total: null, universe: null, facets: null, isLoading: true });
    expect(next.filter((b) => b.universe === 150 || b.total === 150)).toEqual([]);
    expect(result.current.facets).toEqual(facetsFor('emberfox'));
  });

  it('never lists the last search, language or game while the next one loads', async () => {
    const answers = new Map<string, () => void>();
    const cardFor = (search: string) => ({
      id: `fixture-${search}`,
      name: search,
      images: { small: '', large: '' },
    });
    // Each search answers only when the test releases it, so the slow window is observable.
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const params = new URL(String(input)).searchParams;
      const search = params.get('query') ?? '';
      const key = `${search}|${params.get('language')}|${params.get('price') ?? ''}`;
      return new Promise<Response>((resolve) => {
        answers.set(key, () =>
          resolve({
            ok: true,
            status: 200,
            json: async () => ({
              data: [cardFor(search)],
              total: 1,
              universe: 1,
              facets: facetsFor(search),
            }),
          } as Response)
        );
      });
    });
    const release = async (key: string) => {
      await waitFor(() => expect(answers.has(key)).toBe(true));
      answers.get(key)!();
    };

    const { result, rerender, seen } = track('pokemon', {
      q: 'voltkit',
    } as Partial<CatalogQuery>);
    await release('voltkit|en|');
    await waitFor(() => expect(result.current.cards.map((c) => c.id)).toEqual(['fixture-voltkit']));

    // A new search: nothing from "voltkit" is listed from its first render until it answers.
    rerender({ q: 'emberfox' });
    await waitFor(() => expect(answers.has('emberfox|en|')).toBe(true));
    const pending = seen.filter((s) => s.props.q === 'emberfox').map((s) => s.browse);
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.flatMap((b) => b.cards)).toEqual([]);
    // The superseded answer arriving late changes nothing.
    answers.get('voltkit|en|')?.();
    await release('emberfox|en|');
    await waitFor(() =>
      expect(result.current.cards.map((c) => c.id)).toEqual(['fixture-emberfox'])
    );

    // Another language of the same words is another search too.
    rerender({ q: 'emberfox', lang: 'ja' } as Partial<CatalogQuery>);
    await waitFor(() => expect(answers.has('emberfox|ja|')).toBe(true));
    expect(result.current.cards).toEqual([]);
    await release('emberfox|ja|');
    await waitFor(() => expect(result.current.total).toBe(1));

    // A filter on the same search may keep its cards up (dimmed) while it is counted.
    rerender({ q: 'emberfox', lang: 'ja', price: '150-plus' } as Partial<CatalogQuery>);
    await waitFor(() => expect(answers.has('emberfox|ja|150-plus')).toBe(true));
    expect(result.current).toMatchObject({ total: null, isLoading: true });
    expect(result.current.cards.map((c) => c.id)).toEqual(['fixture-emberfox']);
    await release('emberfox|ja|150-plus');
    await waitFor(() => expect(result.current.total).toBe(1));
  });

  it('asks for nothing and is not loading while the page is not showing results', () => {
    const { result } = renderHook(() => useCatalogBrowse('pokemon', QUERY, { mode: 'off' }));
    expect(result.current).toMatchObject({ total: null, isLoading: false, error: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('useCatalogBrowse: a restored view', () => {
  const limits = () =>
    fetchMock.mock.calls.map(([input]) => new URL(String(input)).searchParams.get('limit'));

  // The dev build mounts every effect twice (StrictMode); the saved count must survive that.
  it('asks once for everything that was on screen, also when effects run twice', async () => {
    const { result, rerender } = renderHook(
      (props: Partial<CatalogQuery>) =>
        useCatalogBrowse('pokemon', { ...QUERY, ...props }, { mode: 'results', initialCount: 120 }),
      { wrapper: StrictMode, initialProps: {} as Partial<CatalogQuery> }
    );
    await waitFor(() => expect(result.current.total).toBe(150));
    expect(limits().length).toBeGreaterThan(0);
    expect(new Set(limits())).toEqual(new Set(['120']));

    // The count belonged to the view that was saved: the next view starts with one page.
    fetchMock.mockClear();
    rerender({ price: '150-plus' });
    await waitFor(() => expect(result.current.total).toBe(3));
    expect(new Set(limits())).toEqual(new Set(['60']));
  });
});

describe('useCatalogBrowse: One Piece sets', () => {
  const card = (id: string, setName: string): OnePieceCard => ({
    id,
    name: `Crew ${id}`,
    images: { small: '', large: '' },
    set: { id: id.slice(0, 4), name: setName },
    number: id,
    rarity: 'R',
    cardColor: 'Red',
    cardType: 'Character',
    marketPrice: 3,
  });

  beforeEach(() => {
    onePiece.getSets.mockResolvedValue([
      { id: 'OP01', name: 'Romance Dawn', total: 121 },
      { id: 'OP02', name: 'Paramount War', total: 121 },
    ]);
    onePiece.getSetCards.mockImplementation(async (id: string) =>
      id === 'OP01'
        ? [card('OP01-001', 'Romance Dawn'), card('OP01-002', 'Romance Dawn')]
        : [card('OP02-001', 'Paramount War')]
    );
  });

  it('keeps every set on offer once one is chosen, with the chosen set counted', async () => {
    const { result, rerender, seen } = track('onepiece', {
      q: '',
      set: 'Romance Dawn',
    } as Partial<CatalogQuery>);
    await waitFor(() => expect(result.current.total).toBe(2));
    // The chosen set shows the prints that were listed; the other keeps its catalog total.
    expect(result.current.facets?.sets).toEqual([
      { value: 'Romance Dawn', count: 2 },
      { value: 'Paramount War', count: 121 },
    ]);
    expect(result.current.facets?.types).toEqual([{ value: 'Red', count: 2 }]);

    rerender({ q: '', set: 'Paramount War' });
    await waitFor(() => expect(result.current.total).toBe(1));

    const next = seen.filter((s) => s.props.set === 'Paramount War').map((s) => s.browse);
    // While the next set loads the list of sets stays, so the keyboard keeps its place.
    expect(next.filter((b) => b.facets == null)).toEqual([]);
    expect(next[0]).toMatchObject({ total: null, isLoading: true });
    expect(next.filter((b) => b.total === 2)).toEqual([]);
    expect(result.current.facets?.sets).toEqual([
      { value: 'Romance Dawn', count: 121 },
      { value: 'Paramount War', count: 1 },
    ]);
  });

  it('narrows a chosen set by a one-letter search, which is too short to search the catalog', async () => {
    onePiece.getSetCards.mockResolvedValue([
      { ...card('OP02-013', 'Paramount War'), name: 'Portgas.D.Ace' },
      { ...card('OP02-058', 'Paramount War'), name: 'Buggy' },
    ]);
    const { result, rerender } = track('onepiece', { q: 'a', set: '' } as Partial<CatalogQuery>);
    await waitFor(() => expect(result.current.needsScope).toBe(true));

    rerender({ q: 'a', set: 'Paramount War' });
    await waitFor(() => expect(result.current.total).toBe(1));
    expect(result.current.cards.map((c) => c.name)).toEqual(['Portgas.D.Ace']);
    expect(onePiece.searchCards).not.toHaveBeenCalled();
  });
});
