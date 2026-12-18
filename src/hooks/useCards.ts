import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildApiUrl } from '../config/env';
import { cacheService } from '../services/cacheService';
import { pokemonApi, proxyImageUrl } from '../services/pokemonApi';
import { onePieceApi } from '../services/onepieceApi';
import { sortCards } from '../utils/sorting';
import { type AnyCard, dedupeCards } from '../utils/cardPrice';
import { queryContainsCjk } from '../utils/scriptDetection';
import {
  type CatalogCard,
  type CatalogFacets,
  type CatalogState,
  applyCatalogFilters,
  facetOptions,
} from '../features/catalog/catalogFilters';

export type { AnyCard };

export const CATALOG_PAGE_SIZE = 60;
/** Most cards one request may return; a restored view asks for what it had on screen. */
const MAX_REQUEST = 600;
const RESPONSE_TTL_MS = 60 * 1000;
/** The One Piece search and the older Pokémon search stop at these many matches. */
const ONE_PIECE_CAP = 2000;
const LEGACY_POKEMON_CAP = { en: 250, ja: 500 };

type Game = 'pokemon' | 'onepiece';

/** The part of the URL state that decides which cards are listed and in what order. */
export type CatalogQuery = Pick<
  CatalogState,
  'q' | 'lang' | 'sort' | 'quick' | 'set' | 'rarity' | 'type' | 'price' | 'finish'
>;

/**
 * off: nothing is requested (the landing page).
 * facets: only the filter options and their counts (the filter panel before a search).
 * results: cards, totals and filter options.
 */
export type CatalogBrowseMode = 'off' | 'facets' | 'results';

export interface CatalogBrowse {
  cards: CatalogCard[];
  /** Cards matching the search and every filter. null while it is being counted, never a guess. */
  total: number | null;
  /** Cards matching the search before filters. null while it is being counted. */
  universe: number | null;
  /** Filter options for the search. null while they are loading. */
  facets: CatalogFacets | null;
  /** A new result set is loading; `cards` may still hold the previous one. */
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => void;
  refetch: () => void;
  /** Set when the source stopped early, so the listed cards are not every match. */
  cappedAt: number | null;
  /** One Piece has no whole-catalog listing: filters need a set or a search to apply to. */
  needsScope: boolean;
}

interface BrowseResponse {
  data: CatalogCard[];
  total: number;
  universe: number;
  facets: CatalogFacets;
}

class BrowseEndpointMissing extends Error {}

/** Remembered for the session once a server answers 404: it predates the catalog query. */
let browseEndpointMissing = false;

/** Forget that a server lacked the catalog query (a new session, or a test). */
export function resetCatalogBrowseSession(): void {
  browseEndpointMissing = false;
}

const effectiveLanguage = (q: CatalogQuery): 'en' | 'ja' => (queryContainsCjk(q.q) ? 'ja' : q.lang);

function browseUrl(q: CatalogQuery, offset: number, limit: number): string {
  const url = new URL(buildApiUrl('/api/cards/browse'), window.location.origin);
  const params: Record<string, string> = {
    query: q.q.trim(),
    language: effectiveLanguage(q),
    sort: q.sort,
    set: q.set,
    rarity: q.rarity,
    type: q.type,
    finish: q.finish,
    price: q.price === 'all' ? '' : q.price,
    quick: q.quick === 'all' ? '' : q.quick,
    offset: String(offset),
    limit: String(limit),
  };
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  return url.toString();
}

async function fetchBrowse(
  url: string,
  signal: AbortSignal,
  fresh = false
): Promise<BrowseResponse> {
  const cached = fresh ? null : cacheService.get<BrowseResponse>(url);
  if (cached) return cached;
  const response = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  if (response.status === 404) throw new BrowseEndpointMissing();
  if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
  const body = (await response.json()) as Partial<BrowseResponse>;
  if (!Array.isArray(body.data) || typeof body.total !== 'number' || !body.facets) {
    throw new Error('Catalog response was not understood');
  }
  const result: BrowseResponse = {
    data: body.data.map((card) => ({
      ...card,
      images: {
        ...card.images,
        small: proxyImageUrl(card.images?.small) ?? '',
        large: proxyImageUrl(card.images?.large) ?? '',
      },
    })) as CatalogCard[],
    total: body.total,
    universe: typeof body.universe === 'number' ? body.universe : body.total,
    facets: body.facets,
  };
  cacheService.set(url, result, RESPONSE_TTL_MS);
  return result;
}

const FAILED = 'The catalog did not respond.';

interface ServerState {
  key: string;
  universeKey: string;
  cards: CatalogCard[];
  total: number | null;
  universe: number | null;
  facets: CatalogFacets | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  loadingMore: boolean;
}

interface MemoryState {
  key: string;
  /** Every card the source returned for the scope; null while loading or when there is no scope. */
  cards: AnyCard[] | null;
  /** Set-only filter options shown before One Piece has a scope. */
  setOptions: CatalogFacets | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  needsScope: boolean;
  cap: number;
}

const IDLE_SERVER: ServerState = {
  key: '',
  universeKey: '',
  cards: [],
  total: null,
  universe: null,
  facets: null,
  status: 'idle',
  loadingMore: false,
};

const IDLE_MEMORY: MemoryState = {
  key: '',
  cards: null,
  setOptions: null,
  status: 'idle',
  needsScope: false,
  cap: Infinity,
};

const NO_FACETS: CatalogFacets = { sets: [], rarities: [], types: [], finishes: [] };

/**
 * Catalog results for the Browse page.
 *
 * Pokémon is answered by the catalog query, which filters and sorts every
 * matching card on the server and returns one page with the full total, so a
 * filter never describes only the cards that happen to be loaded. One Piece
 * (and a server that predates the catalog query) returns its whole result set
 * once; the same filters and sorts then run over all of it in memory, and the
 * hook says so when that source stopped at its cap.
 */
export function useCatalogBrowse(
  game: Game,
  query: CatalogQuery,
  options: { mode: CatalogBrowseMode; initialCount?: number }
): CatalogBrowse {
  const { mode } = options;
  /** What a restored view had on screen, and the view it was saved for (the first one asked). */
  const restored = useRef<{ count: number; key: string | null }>({
    count: options.initialCount ?? CATALOG_PAGE_SIZE,
    key: null,
  });
  const [server, setServer] = useState<ServerState>(IDLE_SERVER);
  const [memory, setMemory] = useState<MemoryState>(IDLE_MEMORY);
  const [revealed, setRevealed] = useState(restored.current.count);
  const [legacy, setLegacy] = useState(browseEndpointMissing);
  const [attempt, setAttempt] = useState(0);
  const moreAbort = useRef<AbortController | null>(null);
  /** Set by "Try again" so the retry does not read the response it is retrying. */
  const skipCache = useRef(false);

  const { q, lang, sort, quick, set, rarity, type, price, finish } = query;
  // Rebuilt only when a field changes, so effects can depend on the object.
  const stable = useMemo<CatalogQuery>(
    () => ({ q, lang, sort, quick, set, rarity, type, price, finish }),
    [q, lang, sort, quick, set, rarity, type, price, finish]
  );
  const language = effectiveLanguage(stable);
  const useServer = game === 'pokemon' && !legacy;
  const universeKey = `${game}|${language}|${q.trim().toLowerCase()}`;
  const serverKey = `${universeKey}|${sort}|${quick}|${set}|${rarity}|${type}|${price}|${finish}|${mode}`;
  // One Piece without a search (one letter is too short to search by) is scoped by the chosen set.
  const scopedBySet = game === 'onepiece' && q.trim().length < 2;
  const memoryKey = scopedBySet ? `${universeKey}|set:${set}|${mode}` : `${universeKey}|${mode}`;

  // Reading the count must not use it up: an effect can run twice for one view (StrictMode
  // mounts, a retry), and each run has to ask for the same cards. A different view gets one page.
  const firstCount = useCallback((viewKey: string): number => {
    if (restored.current.key == null) restored.current.key = viewKey;
    if (restored.current.key !== viewKey) restored.current.count = CATALOG_PAGE_SIZE;
    return Math.max(restored.current.count, CATALOG_PAGE_SIZE);
  }, []);

  /* ── server-paged results ── */
  useEffect(() => {
    if (!useServer || mode === 'off') {
      setServer(IDLE_SERVER);
      return;
    }
    const controller = new AbortController();
    moreAbort.current?.abort();
    const limit = mode === 'facets' ? 0 : Math.min(firstCount(serverKey), MAX_REQUEST);
    setServer((prev) => ({
      key: serverKey,
      universeKey,
      // A new filter or sort of the same search keeps its cards up (dimmed) while the next
      // set loads; their counts do not. A new search, language or game never shows the last one's.
      cards: prev.universeKey === universeKey ? prev.cards : [],
      total: null,
      universe: prev.universeKey === universeKey ? prev.universe : null,
      facets: prev.universeKey === universeKey ? prev.facets : null,
      status: 'loading',
      loadingMore: false,
    }));
    const fresh = skipCache.current;
    skipCache.current = false;
    fetchBrowse(browseUrl(stable, 0, limit), controller.signal, fresh)
      .then((result) => {
        if (controller.signal.aborted) return;
        setServer({
          key: serverKey,
          universeKey,
          cards: result.data,
          total: result.total,
          universe: result.universe,
          facets: result.facets,
          status: 'ready',
          loadingMore: false,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof BrowseEndpointMissing) {
          browseEndpointMissing = true;
          // The older search answers for the same view, so it inherits a restored count.
          restored.current.key = null;
          setLegacy(true);
          return;
        }
        console.error('Catalog browse failed:', err);
        setServer((prev) => ({ ...prev, cards: [], status: 'error', loadingMore: false }));
      });
    return () => controller.abort();
  }, [useServer, mode, serverKey, universeKey, stable, attempt, firstCount]);

  const loadMoreServer = useCallback(() => {
    if (server.status !== 'ready' || server.loadingMore || server.total == null) return;
    if (server.cards.length >= server.total) return;
    const controller = new AbortController();
    moreAbort.current = controller;
    const key = server.key;
    setServer((prev) => (prev.key === key ? { ...prev, loadingMore: true } : prev));
    fetchBrowse(browseUrl(stable, server.cards.length, CATALOG_PAGE_SIZE), controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setServer((prev) => {
          if (prev.key !== key) return prev;
          const seen = new Set(prev.cards.map((c) => c.id));
          return {
            ...prev,
            cards: [...prev.cards, ...result.data.filter((c) => !seen.has(c.id))],
            total: result.total,
            loadingMore: false,
          };
        });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.error('Catalog page failed:', err);
        setServer((prev) => (prev.key === key ? { ...prev, loadingMore: false } : prev));
      });
  }, [server, stable]);

  /* ── whole result set held in memory ── */
  useEffect(() => {
    if (useServer || mode === 'off') {
      setMemory(IDLE_MEMORY);
      return;
    }
    let alive = true;
    const term = q.trim();
    setRevealed(firstCount(memoryKey));
    setMemory((prev) => ({
      ...IDLE_MEMORY,
      key: memoryKey,
      setOptions: prev.setOptions,
      status: 'loading',
    }));
    (async () => {
      try {
        if (game === 'pokemon') {
          const cards =
            term.length >= 2 ? await pokemonApi.searchCards(term, undefined, 250, language) : null;
          if (alive)
            setMemory({
              key: memoryKey,
              cards,
              setOptions: null,
              status: 'ready',
              needsScope: cards == null,
              cap: LEGACY_POKEMON_CAP[language],
            });
          return;
        }
        if (term.length >= 2) {
          const cards = await onePieceApi.searchCards(term);
          if (alive)
            setMemory({
              key: memoryKey,
              cards,
              setOptions: null,
              status: 'ready',
              needsScope: false,
              cap: ONE_PIECE_CAP,
            });
          return;
        }
        // No search: the set list is the way in, and a chosen set is the scope.
        const sets = await onePieceApi.getSets();
        const setOptions: CatalogFacets = {
          sets: sets.map((s) => ({ value: s.name, count: s.total })),
          rarities: [],
          types: [],
          finishes: [],
        };
        const chosen = set ? sets.find((s) => s.name === set) : undefined;
        const listed =
          chosen && mode === 'results' ? await onePieceApi.getSetCards(chosen.id) : null;
        // A single letter cannot search the catalog, but it still narrows the chosen set.
        const letter = term.toLowerCase();
        const cards =
          listed && letter
            ? listed.filter((c) => `${c.name} ${c.number ?? ''}`.toLowerCase().includes(letter))
            : listed;
        if (alive)
          setMemory({
            key: memoryKey,
            cards,
            setOptions,
            status: 'ready',
            needsScope: cards == null,
            cap: Infinity,
          });
      } catch (err) {
        console.error('Catalog search failed:', err);
        if (alive) setMemory((prev) => ({ ...prev, key: memoryKey, cards: null, status: 'error' }));
      }
    })();
    return () => {
      alive = false;
    };
  }, [useServer, mode, memoryKey, game, q, set, language, attempt, firstCount]);

  const memoryView = useMemo(() => {
    const cards = memory.cards ? dedupeCards(memory.cards) : null;
    if (!cards) return null;
    const matching = sortCards(
      applyCatalogFilters(cards, { ...stable, view: 'grid', panel: '' }),
      sort,
      game
    );
    return { universe: cards.length, matching, facets: facetOptions(cards) };
  }, [memory.cards, stable, sort, game]);

  const refetch = useCallback(() => {
    skipCache.current = true;
    setAttempt((n) => n + 1);
  }, []);

  // State set from an effect trails the query by one render. Until it catches up, nothing held
  // was counted for the query being asked, so it reads as pending, never as the last answer.
  if (useServer) {
    const current = server.key === serverKey;
    const sameSearch = server.universeKey === universeKey;
    const total = current && server.status === 'ready' ? server.total : null;
    return {
      // Until the effect catches up with a new search, the cards held are the last search's.
      cards: mode === 'results' && sameSearch ? server.cards : [],
      total,
      universe: sameSearch ? server.universe : null,
      facets: sameSearch ? server.facets : null,
      isLoading: mode !== 'off' && (!current || server.status === 'loading'),
      isLoadingMore: server.loadingMore,
      error: current && server.status === 'error' ? FAILED : null,
      hasMore: total != null && server.cards.length < total,
      loadMore: loadMoreServer,
      refetch,
      cappedAt: null,
      needsScope: false,
    };
  }

  const current = memory.key === memoryKey;
  const ready = current && memory.status === 'ready';
  const view = ready ? memoryView : null;
  const matching = view ? view.matching : null;
  let facets: CatalogFacets | null = view ? view.facets : null;
  if (scopedBySet && memory.setOptions) {
    // The set list is the way in: every set stays on offer whichever one is open and while
    // the next one loads. The open set shows the prints listed for it.
    facets = {
      ...(facets ?? NO_FACETS),
      sets: memory.setOptions.sets.map((option) =>
        view && option.value === set ? { value: option.value, count: view.universe } : option
      ),
    };
  }
  return {
    cards: mode === 'results' && matching ? matching.slice(0, revealed) : [],
    total: matching ? matching.length : null,
    universe: view ? view.universe : null,
    facets,
    isLoading: mode !== 'off' && (!current || memory.status === 'loading'),
    isLoadingMore: false,
    error: current && memory.status === 'error' ? FAILED : null,
    hasMore: matching != null && revealed < matching.length,
    loadMore: () => setRevealed((n) => n + CATALOG_PAGE_SIZE),
    refetch,
    cappedAt: view && view.universe >= memory.cap ? view.universe : null,
    needsScope: ready && memory.needsScope,
  };
}
