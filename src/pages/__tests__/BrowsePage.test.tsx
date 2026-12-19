import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { PokemonCard } from '../../types/pokemon';
import type { OnePieceCard } from '../../types/onepiece';

// Navigation and the catalog request settle asynchronously; allow for a busy machine.
configure({ asyncUtilTimeout: 10000 });
vi.setConfig({ testTimeout: 60000 });

const game = { current: 'pokemon' as 'pokemon' | 'onepiece' };
vi.mock('../../contexts/GameContext', () => ({
  useGame: () => ({
    game: game.current,
    isPokemon: game.current === 'pokemon',
    isOnePiece: game.current === 'onepiece',
    setGame: vi.fn(),
  }),
}));

// The landing showcase belongs to another area and loads market data of its own.
// This stand-in keeps its contract: it places the search box and offers a Filters control.
vi.mock('../../features/catalog/DiscoverShowcase', () => ({
  DiscoverShowcase: ({ search, onAdvanced }: { search: ReactNode; onAdvanced: () => void }) => (
    <div data-testid="showcase">
      <button type="button" onClick={onAdvanced}>
        Filters
      </button>
      {search}
    </div>
  ),
}));
vi.mock('../../features/vault/components/AddToVaultModal', () => ({
  AddToVaultModal: () => null,
}));
vi.mock('../../components/collectible/CardSpotlight', () => ({ CardSpotlight: () => null }));
vi.mock('../../components/common/OnboardingChecklist', () => ({ markOnboardingStep: vi.fn() }));
// focus-trap needs a layout engine to find tabbable nodes; the trap itself is checked
// in a real browser by browse.browser.mjs.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

const searchPokemon = vi.fn();
vi.mock('../../services/pokemonApi', async (original) => {
  const actual = await original<typeof import('../../services/pokemonApi')>();
  return {
    ...actual,
    pokemonApi: {
      searchCards: (...a: unknown[]) => searchPokemon(...a),
      extractCardPrice: () => 0,
    },
  };
});
const onePiece = { getSets: vi.fn(), getSetCards: vi.fn(), searchCards: vi.fn() };
vi.mock('../../services/onepieceApi', () => ({
  onePieceApi: {
    getSets: (...a: unknown[]) => onePiece.getSets(...a),
    getSetCards: (...a: unknown[]) => onePiece.getSetCards(...a),
    searchCards: (...a: unknown[]) => onePiece.searchCards(...a),
    extractCardPrice: (card: OnePieceCard) => card.marketPrice ?? card.inventoryPrice ?? 0,
  },
}));

import { BrowsePage } from '../BrowsePage';
import { CardModalProvider } from '../../contexts/CardModalContext';
import { cacheService } from '../../services/cacheService';
import { resetCatalogBrowseSession } from '../../hooks/useCards';
import { readRecentSearches } from '../../features/catalog/recentSearches';

/* ───────────── a small catalog and a stand-in for GET /api/cards/browse ───────────── */

interface Fx {
  id: string;
  name: string;
  setName: string;
  rarity: string;
  price: number | null;
}

/**
 * 150 cards in catalog order. Only the last three are over $150, so a first page of
 * 60 in that order never contains them, and five cards have no price at all.
 */
const CATALOG: Fx[] = Array.from({ length: 150 }, (_, i) => {
  const n = i + 1;
  return {
    id: `fx-${n}`,
    name: `Voltkit ${String(n).padStart(3, '0')}`,
    setName: n <= 100 ? 'Fixture One' : 'Fixture Two',
    rarity: n % 2 ? 'Common' : 'Rare Holo',
    price: n >= 148 ? 200 + n : n % 25 === 0 ? null : 1 + n / 100,
  };
});

function inBand(price: number | null, band: string | null): boolean {
  if (!band) return true;
  if (price == null) return false;
  if (band === 'under-10') return price < 10;
  if (band === '10-50') return price >= 10 && price < 50;
  if (band === '50-150') return price >= 50 && price < 150;
  return price >= 150;
}

const tally = (values: string[]) =>
  [...values.reduce((m, v) => m.set(v, (m.get(v) ?? 0) + 1), new Map<string, number>())]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

function answer(url: URL) {
  const p = url.searchParams;
  const q = (p.get('query') ?? '').toLowerCase();
  const universe = CATALOG.filter((c) => !q || c.name.toLowerCase().includes(q));
  const sort = p.get('sort') ?? 'price-high';
  const matching = universe
    .filter((c) => !p.get('set') || c.setName === p.get('set'))
    .filter((c) => !p.get('rarity') || c.rarity === p.get('rarity'))
    .filter((c) => inBand(c.price, p.get('price')))
    .sort((a, b) => {
      if (sort === 'name-asc') return a.name.localeCompare(b.name);
      if (a.price == null || b.price == null)
        return a.price == null ? (b.price == null ? 0 : 1) : -1;
      return sort === 'price-low' ? a.price - b.price : b.price - a.price;
    });
  const offset = Number(p.get('offset') ?? 0);
  const limit = Number(p.get('limit') ?? 60);
  return {
    data: matching.slice(offset, offset + limit).map((c) => ({
      id: c.id,
      name: c.name,
      number: c.id.split('-')[1],
      rarity: c.rarity,
      types: ['Lightning'],
      images: { small: '', large: '' },
      set: { id: 'fx', name: c.setName, releaseDate: '2021/05/01', total: 0 },
      tcgplayer: { prices: {} },
      marketPrice: c.price ?? undefined,
      browseMove: { change7dPct: null, change30dPct: null, asOf: null, source: null },
    })),
    total: matching.length,
    universe: universe.length,
    offset,
    limit,
    facets: {
      sets: tally(universe.map((c) => c.setName)),
      rarities: tally(universe.map((c) => c.rarity)),
      types: tally(universe.map(() => 'Lightning')),
      finishes: tally(universe.map((c) => (c.rarity === 'Rare Holo' ? 'holo' : 'none'))),
    },
  };
}

/** Requests the page made to the catalog query, newest last. */
let requests: URL[] = [];
/** When set, responses wait until released, to observe the pending state. */
let gate: Promise<void> | null = null;
let httpStatus = 200;

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input));
  requests.push(url);
  if (gate) await gate;
  return {
    ok: httpStatus === 200,
    status: httpStatus,
    json: async () => (httpStatus === 200 ? answer(url) : { error: 'Not found' }),
  } as Response;
});

const lastRequest = () => requests[requests.length - 1];

function hold(): () => Promise<void> {
  let release!: () => void;
  gate = new Promise<void>((r) => (release = r));
  return async () => {
    gate = null;
    await act(async () => release());
  };
}

/* ───────────── harness ───────────── */

let where = { pathname: '', search: '' };
let go: ReturnType<typeof useNavigate>;

function Probe() {
  where = useLocation();
  go = useNavigate();
  return null;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <CardModalProvider>
        <Probe />
        <Routes>
          <Route path="/browse" element={<BrowsePage />} />
          <Route path="/card/:id" element={<h1>Card research</h1>} />
        </Routes>
      </CardModalProvider>
    </MemoryRouter>
  );
}

const realMatchMedia = window.matchMedia;

/** Below Tailwind's lg breakpoint the rail is a drawer. */
function usePhone() {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
}

const scrollTo = vi.fn();

beforeEach(() => {
  game.current = 'pokemon';
  requests = [];
  gate = null;
  httpStatus = 200;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  scrollTo.mockClear();
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
  cacheService.clear();
  resetCatalogBrowseSession();
  sessionStorage.clear();
  localStorage.clear();
  searchPokemon.mockReset();
  onePiece.getSets.mockReset();
  onePiece.getSetCards.mockReset();
  onePiece.searchCards.mockReset();
});

afterEach(() => {
  window.matchMedia = realMatchMedia;
  vi.unstubAllGlobals();
});

const user = () => userEvent.setup({ delay: null });

/** Replaces the no-op observer so a test can bring the load-more sentinel into view. */
function stubScrollSentinel(): () => Promise<void> {
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
  );
  let used = 0;
  return async () => {
    // Each loaded page re-observes the sentinel; wait for that before reporting it in view.
    await waitFor(() => expect(callbacks.length).toBeGreaterThan(used));
    used = callbacks.length;
    await act(async () => {
      callbacks[used - 1](
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      );
    });
  };
}
const rail = () => screen.getByRole('complementary', { name: 'Catalog filters' });
const findRail = () => screen.findByRole('complementary', { name: 'Catalog filters' });
const status = () => screen.getByTestId('catalog-status');
const filtersButton = () => screen.getByRole('button', { name: /^(Hide filters|Filters)/ });

describe('Filters before any search (wide screen)', () => {
  it('opens the filters, not the search box', async () => {
    renderAt('/browse');
    expect(screen.queryByRole('complementary', { name: 'Catalog filters' })).toBeNull();

    await user().click(screen.getByRole('button', { name: 'Filters' }));

    expect(within(await findRail()).getByRole('radio', { name: 'Under $10' })).toBeInTheDocument();
    // The reported bug: this button only focused the search box.
    expect(screen.getByLabelText('Search the catalog')).not.toHaveFocus();
    await waitFor(() =>
      expect(within(rail()).getByRole('heading', { name: 'Filters' })).toHaveFocus()
    );
    expect(where.search).toBe('?panel=filters');
    // The landing page stays; the filters sit beside it.
    expect(screen.getByTestId('showcase')).toBeInTheDocument();
  });

  it('shows options as loading, then with counts for the whole catalog', async () => {
    const release = hold();
    renderAt('/browse');
    await user().click(screen.getByRole('button', { name: 'Filters' }));

    expect(within(await findRail()).getByText('Loading filter options')).toBeInTheDocument();
    expect(within(rail()).queryByRole('group', { name: 'Set' })).toBeNull();
    // Options only: no cards are requested until a filter or a search asks for them.
    expect(lastRequest().searchParams.get('limit')).toBe('0');

    await release();

    const sets = await within(rail()).findByRole('group', { name: 'Set' });
    expect(within(sets).getByRole('radio', { name: 'Fixture One 100 cards' })).toBeInTheDocument();
    expect(within(sets).getByRole('radio', { name: 'Fixture Two 50 cards' })).toBeInTheDocument();
    expect(within(rail()).getByRole('group', { name: 'Finish' })).toBeInTheDocument();
  });

  it('closes on Escape and hands focus back to the Filters control', async () => {
    renderAt('/browse');
    const trigger = screen.getByRole('button', { name: 'Filters' });
    await user().click(trigger);
    await waitFor(() =>
      expect(within(rail()).getByRole('heading', { name: 'Filters' })).toHaveFocus()
    );

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Catalog filters' })).toBeNull()
    );
    expect(where.search).toBe('');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('closes on browser Back and restores focus', async () => {
    renderAt('/browse');
    const trigger = screen.getByRole('button', { name: 'Filters' });
    await user().click(trigger);
    await within(await findRail()).findByRole('group', { name: 'Set' });

    act(() => go(-1));

    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Catalog filters' })).toBeNull()
    );
    await waitFor(() => expect(trigger).toHaveFocus());
    // Forward reopens it: the panel is part of the address.
    act(() => go(1));
    expect(
      await screen.findByRole('complementary', { name: 'Catalog filters' })
    ).toBeInTheDocument();
  });

  it('applies a filter chosen before any search to the whole catalog', async () => {
    renderAt('/browse');
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Filters' }));
    await within(await findRail()).findByRole('group', { name: 'Set' });

    const over150 = within(rail()).getByRole('radio', { name: '$150 and up' });
    await u.click(over150);

    await screen.findByText('3 of 150 Pokémon cards match these filters');
    const req = lastRequest().searchParams;
    expect(req.get('price')).toBe('150-plus');
    expect(req.get('query')).toBeNull();
    expect(req.get('limit')).toBe('60');
    // The three cards sit at positions 148 to 150: beyond any first page.
    expect(screen.getByRole('button', { name: /^Voltkit 150/ })).toBeInTheDocument();
    expect(screen.getByText('Showing 3 of 3')).toBeInTheDocument();
    // The rail was not rebuilt under the keyboard.
    expect(within(rail()).getByRole('radio', { name: '$150 and up' })).toBe(over150);
    expect(over150).toHaveFocus();
    expect(where.search).toBe('?panel=filters&price=150-plus');
  });

  it('clears filters from the chip row and from the rail', async () => {
    renderAt('/browse?panel=filters&price=150-plus&set=Fixture+Two');
    await screen.findByText('3 of 150 Pokémon cards match these filters');
    const u = user();

    await u.click(screen.getByRole('button', { name: /Remove filter: Fixture Two/ }));
    await waitFor(() => expect(where.search).toBe('?panel=filters&price=150-plus'));

    await u.click(await within(rail()).findByRole('button', { name: /Clear 1 filter/ }));
    await waitFor(() => expect(where.search).toBe('?panel=filters'));
    expect(within(rail()).getByRole('radio', { name: 'Any, including unpriced' })).toBeChecked();
    expect(screen.getByTestId('showcase')).toBeInTheDocument();
  });

  it('restores an open panel and its filters from the address', async () => {
    renderAt('/browse?panel=filters&price=150-plus&rarity=Common');
    await screen.findByText('1 of 150 Pokémon cards match these filters');
    expect(within(rail()).getByRole('radio', { name: '$150 and up' })).toBeChecked();
    expect(within(rail()).getByRole('radio', { name: /^Common \d+ cards/ })).toBeChecked();
    expect(lastRequest().searchParams.get('rarity')).toBe('Common');
  });
});

describe('search', () => {
  it('submits on Enter without waiting for the typing pause', async () => {
    renderAt('/browse');
    const u = user();
    const box = screen.getByLabelText('Search the catalog');
    await u.type(box, 'voltkit 14{Enter}');

    await waitFor(() => expect(where.search).toBe('?q=voltkit+14'));
    await screen.findByText('10 Pokémon cards match “voltkit 14”');
    expect(lastRequest().searchParams.get('query')).toBe('voltkit 14');
    // The box moved from the landing header to the toolbar; typing carries on in it.
    expect(screen.getByLabelText('Search the catalog')).toHaveFocus();
  });

  it('keeps filters when the search changes and clears the search with one control', async () => {
    renderAt('/browse?q=voltkit&price=150-plus');
    await screen.findByText('3 of 150 Pokémon cards match “voltkit”');
    const u = user();

    await u.click(screen.getByRole('button', { name: 'Clear search' }));

    await waitFor(() => expect(where.search).toBe('?price=150-plus'));
    await screen.findByText('3 of 150 Pokémon cards match these filters');
    expect(screen.getByLabelText('Search the catalog')).toHaveFocus();
  });

  it('remembers a search that found cards for the landing, and not one that found none', async () => {
    renderAt('/browse?q=nothinglikethis');
    await screen.findByText('No cards match “nothinglikethis”');
    act(() => go('/browse?q=voltkit'));
    await screen.findByText('150 Pokémon cards match “voltkit”');
    await waitFor(() => expect(readRecentSearches('pokemon')).toEqual(['voltkit']));
    expect(readRecentSearches('onepiece')).toEqual([]);
  });
});

describe('counts', () => {
  it('says it is counting instead of showing a total it does not have', async () => {
    const release = hold();
    renderAt('/browse?q=voltkit');

    expect(screen.getByText('Counting matching cards')).toBeInTheDocument();
    expect(screen.getByTestId('catalog-loading')).toBeInTheDocument();
    expect(screen.queryByText(/\b0\b.*cards? match/)).toBeNull();
    expect(status()).toHaveTextContent('');

    await release();

    await screen.findByText('150 Pokémon cards match “voltkit”');
    expect(status()).toHaveTextContent('150 cards match.');
    expect(screen.getByText('Showing 60 of 150')).toBeInTheDocument();
  });

  it('counts across every match, then pages through them', async () => {
    renderAt('/browse?q=voltkit&set=Fixture+Two&sort=name-asc');
    await screen.findByText('50 of 150 Pokémon cards match “voltkit”');
    expect(screen.getByText('Showing 50 of 50')).toBeInTheDocument();
    expect(lastRequest().searchParams.get('set')).toBe('Fixture Two');
    expect(lastRequest().searchParams.get('sort')).toBe('name-asc');
  });

  it('loads the next page from where the last one ended, with no card twice', async () => {
    const scrollToEnd = stubScrollSentinel();
    renderAt('/browse?q=voltkit&view=list');
    await screen.findByText('Showing 60 of 150');

    await scrollToEnd();
    await screen.findByText('Showing 120 of 150');
    expect(lastRequest().searchParams.get('offset')).toBe('60');

    await scrollToEnd();
    await screen.findByText('Showing 150 of 150');
    expect(lastRequest().searchParams.get('offset')).toBe('120');

    const names = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('button')[0].textContent);
    expect(names).toHaveLength(150);
    expect(new Set(names).size).toBe(150);
    // Price order holds across the page joins: the dearest three lead, unpriced cards close.
    expect(names.slice(0, 3)).toEqual(['Voltkit 150', 'Voltkit 149', 'Voltkit 148']);
    expect(names.slice(-5).sort()).toEqual([
      'Voltkit 025',
      'Voltkit 050',
      'Voltkit 075',
      'Voltkit 100',
      'Voltkit 125',
    ]);
  });

  it('tells a search with no matches from filters with no matches', async () => {
    renderAt('/browse?q=nothinglikethis');
    await screen.findByText('No cards match “nothinglikethis”');
    expect(status()).toHaveTextContent('No cards match.');

    act(() => go('/browse?q=voltkit&set=Fixture+Two&price=10-50'));
    await screen.findByText('No cards match these filters');
    expect(
      screen.getByText(/150 cards match the search, but none pass the current filters/)
    ).toBeInTheDocument();
    await user().click(screen.getByRole('button', { name: 'Clear filters' }));
    await screen.findByText('150 Pokémon cards match “voltkit”');
  });

  it('offers a retry when the catalog fails, and does not show an empty result', async () => {
    httpStatus = 500;
    renderAt('/browse?q=voltkit');
    await screen.findByText('The catalog did not load');
    expect(screen.queryByText(/No cards match/)).toBeNull();

    httpStatus = 200;
    await user().click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('150 Pokémon cards match “voltkit”');
  });
});

describe('filter drawer (phone)', () => {
  beforeEach(usePhone);

  it('opens from the empty catalog as a dialog and returns focus on Escape', async () => {
    renderAt('/browse');
    const trigger = screen.getByRole('button', { name: 'Filters' });
    await user().click(trigger);

    const dialog = await screen.findByRole('dialog', { name: 'Catalog filters' });
    expect(where.search).toBe('?panel=filters');
    expect(screen.queryByRole('complementary', { name: 'Catalog filters' })).toBeNull();
    await within(dialog).findByRole('group', { name: 'Set' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Catalog filters' })).toBeNull()
    );
    expect(where.search).toBe('');
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('counts live in the footer and keeps the chosen filter on close', async () => {
    renderAt('/browse');
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Filters' }));
    const dialog = await screen.findByRole('dialog', { name: 'Catalog filters' });
    await within(dialog).findByRole('group', { name: 'Set' });

    const release = hold();
    await u.click(within(dialog).getByRole('radio', { name: '$150 and up' }));
    expect(await within(dialog).findByText('Counting cards')).toBeInTheDocument();
    await release();
    expect(await within(dialog).findByText('3 cards')).toBeInTheDocument();

    await u.click(within(dialog).getByRole('button', { name: 'Show results' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Catalog filters' })).toBeNull()
    );
    expect(where.search).toBe('?price=150-plus');
    expect(screen.getByText('Showing 3 of 3')).toBeInTheDocument();
    // The landing control is gone; focus lands on the toolbar's Filters button.
    await waitFor(() => expect(filtersButton()).toHaveFocus());
    expect(filtersButton()).toHaveAttribute('aria-expanded', 'false');
  });

  it('opens from the address and closes on Back', async () => {
    renderAt('/browse?q=voltkit');
    await screen.findByText('Showing 60 of 150');
    await user().click(filtersButton());
    await screen.findByRole('dialog', { name: 'Catalog filters' });
    expect(where.search).toBe('?q=voltkit&panel=filters');

    act(() => go(-1));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Catalog filters' })).toBeNull()
    );
    expect(where.search).toBe('?q=voltkit');
  });
});

describe('coming back from a card', () => {
  it('restores the loaded cards, the scroll position and focus on the opened tile', async () => {
    const scrollToEnd = stubScrollSentinel();
    renderAt('/browse?q=voltkit&view=list');
    await screen.findByText('Showing 60 of 150');
    await scrollToEnd();
    await screen.findByText('Showing 120 of 150');
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 1840 });

    // Voltkit 070 is on the second page: it only exists once 120 cards are loaded.
    await user().click(screen.getByRole('button', { name: 'Voltkit 070' }));
    expect(await screen.findByRole('heading', { name: 'Card research' })).toBeInTheDocument();
    expect(where.pathname).toBe('/card/fx-70');

    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 });
    scrollTo.mockClear();
    cacheService.clear();
    requests = [];
    act(() => go(-1));

    await screen.findByText('Showing 120 of 150');
    expect(where.search).toBe('?q=voltkit&view=list');
    // One request brings back everything that was on screen.
    expect(requests).toHaveLength(1);
    expect(requests[0].searchParams.get('limit')).toBe('120');
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith(0, 1840));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Voltkit 070' })).toHaveFocus());
  });

  it('starts a fresh search at the top with one page', async () => {
    renderAt('/browse?q=voltkit&view=list');
    await screen.findByText('Showing 60 of 150');
    expect(requests[0].searchParams.get('limit')).toBe('60');
    expect(scrollTo).not.toHaveBeenCalled();
  });
});

describe('a server without the catalog query', () => {
  const legacy = (n: number): PokemonCard[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `old-${i}`,
      name: `Voltkit ${i}`,
      number: String(i),
      rarity: 'Common',
      types: ['Lightning'],
      images: { small: '', large: '' },
      set: { id: 'fx', name: 'Fixture One', releaseDate: '2021/05/01', total: 0 },
      tcgplayer: { url: '', updatedAt: '', prices: {} },
      marketPrice: i === 7 ? 500 : 2,
    })) as PokemonCard[];

  it('falls back to the older search and says when that answer was cut short', async () => {
    httpStatus = 404;
    searchPokemon.mockResolvedValue(legacy(250));
    renderAt('/browse?q=voltkit&price=150-plus');

    await screen.findByText('1 of 250 Pokémon cards match “voltkit”');
    expect(searchPokemon).toHaveBeenCalledWith('voltkit', undefined, 250, 'en');
    expect(screen.getByText(/returned its first 250 matches/)).toBeInTheDocument();
  });

  it('does not warn when the older search returned everything', async () => {
    httpStatus = 404;
    searchPokemon.mockResolvedValue(legacy(40));
    renderAt('/browse?q=voltkit');
    await screen.findByText('40 Pokémon cards match “voltkit”');
    expect(screen.queryByText(/returned its first/)).toBeNull();
  });
});

describe('One Piece', () => {
  const op = (id: string, over: Partial<OnePieceCard> = {}): OnePieceCard => ({
    id,
    name: `Crew ${id}`,
    images: { small: '', large: '' },
    set: { id: 'OP01', name: 'Romance Dawn' },
    number: id,
    rarity: 'R',
    cardColor: 'Red',
    cardType: 'Character',
    marketPrice: 3,
    ...over,
  });

  beforeEach(() => {
    game.current = 'onepiece';
    onePiece.getSets.mockResolvedValue([
      { id: 'OP01', name: 'Romance Dawn', total: 121 },
      { id: 'OP02', name: 'Paramount War' },
    ]);
    onePiece.getSetCards.mockResolvedValue([
      op('OP01-001', { marketPrice: 180, cardColor: 'Red' }),
      op('OP01-002', { marketPrice: 4, cardColor: 'Green' }),
      op('OP01-003', { marketPrice: undefined, cardColor: 'Green' }),
    ]);
  });

  it('offers sets before any search, with counts only where they are known', async () => {
    renderAt('/browse');
    await user().click(screen.getByRole('button', { name: 'Filters' }));
    const sets = await within(await findRail()).findByRole('group', { name: 'Set' });
    expect(within(sets).getByRole('radio', { name: 'Romance Dawn 121 cards' })).toBeInTheDocument();
    // No total on file for this set: no count is shown, rather than 0.
    expect(within(sets).getByRole('radio', { name: 'Paramount War' })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('filters and sorts every card of the chosen set', async () => {
    renderAt('/browse?panel=filters&set=Romance+Dawn');
    await screen.findByText('3 One Piece cards match these filters');
    expect(onePiece.getSetCards).toHaveBeenCalledWith('OP01');
    const colours = await within(rail()).findByRole('group', { name: 'Colour' });
    expect(within(colours).getByRole('radio', { name: 'Green 2 cards' })).toBeInTheDocument();

    await user().click(within(rail()).getByRole('radio', { name: '$150 and up' }));
    await screen.findByText('1 of 3 One Piece cards match these filters');
  });

  it('keeps every set on offer, and the keyboard in the list, when one is chosen', async () => {
    renderAt('/browse');
    const u = user();
    await u.click(screen.getByRole('button', { name: 'Filters' }));
    const sets = await within(await findRail()).findByRole('group', { name: 'Set' });
    const romance = within(sets).getByRole('radio', { name: 'Romance Dawn 121 cards' });

    await u.click(romance);

    await screen.findByText('3 One Piece cards match these filters');
    // The list was not rebuilt while the set loaded, so the same control still has focus.
    expect(romance).toBeInTheDocument();
    expect(romance).toHaveFocus();
    expect(romance).toBeChecked();
    // Its count is now the prints that were listed; the other set is still there to switch to.
    expect(romance).toHaveAccessibleName('Romance Dawn 3 cards');
    expect(within(rail()).getByRole('radio', { name: 'Paramount War' })).toBeInTheDocument();
  });

  it('asks for a set or a search when a filter has nothing to apply to', async () => {
    renderAt('/browse?price=150-plus');
    await screen.findByText('Choose a set or search a name');
    expect(screen.queryByText(/\b0\b/)).toBeNull();
  });

  it('says when a search hit the 2,000-card cap', async () => {
    onePiece.searchCards.mockResolvedValue(
      Array.from({ length: 2000 }, (_, i) => op(`OPX-${i}`, { name: `Luffy ${i}` }))
    );
    renderAt('/browse?q=luffy');
    // Counts are written in the device's locale, as everywhere in the app; the matcher sees
    // the page's text with every space made plain, so the expected count is too.
    const cap = (2000).toLocaleString().replace(/\s/g, ' ');
    await screen.findByText(`${cap} One Piece cards match “luffy”`);
    expect(
      screen.getByText(`returned its first ${cap} matches`, { exact: false })
    ).toBeInTheDocument();
  });
});
