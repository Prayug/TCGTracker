import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { Search, SlidersHorizontal, X } from 'lucide-react';
import type { PokemonCard } from '../types/pokemon';
import { CATALOG_PAGE_SIZE, useCatalogBrowse, type AnyCard } from '../hooks/useCards';
import { useIsMobileViewport } from '../hooks/useMotionPreferences';
import { useGame } from '../contexts/GameContext';
import { useCardModal } from '../contexts/CardModalContext';
import { PageShell, PageHeader, FilterChip } from '../components/layout/PageShell';
import { Modal } from '../components/common/Modal';
import { Unavailable } from '../components/exchange/Price';
import { markOnboardingStep } from '../components/common/OnboardingChecklist';
import { AddToVaultModal } from '../features/vault/components/AddToVaultModal';
import { CatalogGrid, CatalogTable } from '../features/catalog/CatalogItems';
import { DiscoverShowcase } from '../features/catalog/DiscoverShowcase';
import { FINISH_LABEL } from '../components/collectible/finish';
import { CardSpotlight } from '../components/collectible/CardSpotlight';
import { QuickPreviewFacts } from '../features/catalog/QuickPreviewFacts';
import { FilterRail } from '../features/catalog/FilterRail';
import {
  type CatalogSort,
  type CatalogState,
  CLEARED_FILTERS,
  PRICE_BANDS,
  QUICK_FILTERS,
  activeFacetCount,
  hasActiveFilters,
  parseCatalogState,
  writeCatalogState,
} from '../features/catalog/catalogFilters';
import { useIncrementalReveal } from '../features/catalog/useIncrementalReveal';
import { recordRecentSearch } from '../features/catalog/recentSearches';
import { resultQuote } from '../features/catalog/resultQuote';
import { queryContainsCjk } from '../utils/scriptDetection';
import { cn } from '@/lib/utils';

const SORT_LABELS: Record<CatalogSort, string> = {
  'price-high': 'Price, high to low',
  'price-low': 'Price, low to high',
  'name-asc': 'Name, A to Z',
  'name-desc': 'Name, Z to A',
  'set-asc': 'Set, A to Z',
  'set-desc': 'Set, Z to A',
  'date-new': 'Newest set first',
  'date-old': 'Oldest set first',
  rarity: 'Rarity, scarcest first',
};

/** Below this width the filter rail becomes a drawer (Tailwind's lg breakpoint). */
const DRAWER_BELOW = 1023;

/* ───────────── where the reader was, for Back and reload ───────────── */

const RETURN_KEY = 'tcg.catalog.return';
const RETURN_KEEP = 20;

interface ReturnPoint {
  /** History entry the view belongs to, plus its query string: the first entry of every tab shares a key. */
  key: string;
  search: string;
  /** Cards that were loaded, so the same rows exist to scroll back to. */
  count: number;
  y: number;
  /** The card that was opened, to put focus back on its tile. */
  focusId: string | null;
}

function readReturnPoints(): ReturnPoint[] {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(RETURN_KEY) || '[]');
    return Array.isArray(parsed) ? (parsed as ReturnPoint[]) : [];
  } catch {
    return [];
  }
}

function saveReturnPoint(point: ReturnPoint): void {
  try {
    const rest = readReturnPoints().filter((p) => p.key !== point.key);
    sessionStorage.setItem(RETURN_KEY, JSON.stringify([...rest, point].slice(-RETURN_KEEP)));
  } catch {
    /* storage unavailable: Back simply starts at the top */
  }
}

function findReturnPoint(key: string, search: string): ReturnPoint | null {
  return readReturnPoints().find((p) => p.key === key && p.search === search) ?? null;
}

/** The control that opens the filters: the toolbar's, or the landing header's. */
function findFiltersTrigger(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  return (
    root.querySelector<HTMLElement>('[data-filters-trigger]') ??
    Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Filters') ??
    null
  );
}

function CatalogSearch({
  value,
  onCommit,
  loading,
  placeholder,
}: {
  value: string;
  onCommit: (q: string) => void;
  loading: boolean;
  placeholder: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const t = window.setTimeout(() => onCommit(draft), 300);
    return () => window.clearTimeout(t);
  }, [draft, value, onCommit]);

  return (
    <form
      role="search"
      className="relative min-w-0 flex-1"
      onSubmit={(e) => {
        e.preventDefault();
        onCommit(draft);
      }}
    >
      <label htmlFor="catalog-q" className="sr-only">
        Search the catalog
      </label>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
        aria-hidden
      />
      <input
        id="catalog-q"
        type="search"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={placeholder}
        aria-busy={loading}
        autoComplete="off"
        className="input h-10 w-full pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden"
      />
      {loading ? (
        <span
          className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin rounded-full border-2 border-ink-muted border-t-transparent motion-reduce:animate-none"
          aria-hidden
        />
      ) : draft ? (
        <button
          type="button"
          onClick={() => {
            setDraft('');
            onCommit('');
            document.getElementById('catalog-q')?.focus();
          }}
          className="absolute right-0 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded text-ink-muted hover:text-ink-primary"
          aria-label="Clear search"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      ) : null}
    </form>
  );
}

/**
 * Catalog. View state (query, sort, view, filters, the filter panel) lives in
 * the URL so a filtered view can be shared and the back button restores it.
 * Filters are available before any search: with no query they narrow the
 * whole catalog, and every count describes all matching cards, not a page.
 */

/** The finish a result row's price describes: the mark's finish, else the record's own. */
function addingFinish(card: AnyCard): string | null {
  const mark = (card as { marketQuote?: { variantKey?: string | null } }).marketQuote;
  return mark?.variantKey ?? (card as { preferredVariant?: string }).preferredVariant ?? null;
}

/** That row's figure in integer cents; null when no price is on file. */
function addingReferenceCents(card: AnyCard): number | null {
  const price = resultQuote(card).price;
  return price != null ? Math.round(price * 100) : null;
}

export function BrowsePage() {
  const { game, isPokemon, isOnePiece } = useGame();
  const { openCard } = useCardModal();
  const location = useLocation();
  const navigate = useNavigate();
  const navType = useNavigationType();
  const [params, setParams] = useSearchParams();
  const state = useMemo(() => parseCatalogState(params), [params]);
  const isDrawer = useIsMobileViewport(DRAWER_BELOW);
  const [railPref, setRailPref] = useState(() => {
    try {
      return window.localStorage.getItem('tcg.catalog.rail') !== 'closed';
    } catch {
      return true;
    }
  });
  const [adding, setAdding] = useState<AnyCard | null>(null);
  const [preview, setPreview] = useState<{ card: AnyCard; layoutId: string } | null>(null);

  const hasQuery = state.q.trim().length > 0;
  const resultsMode = hasQuery || hasActiveFilters(state);
  const panelOpen = state.panel === 'filters';

  // Coming back to this history entry (Back, or a reload): load what was on screen.
  const returning = useRef<ReturnPoint | null>(
    navType === 'POP' ? findReturnPoint(location.key, location.search) : null
  );

  const browse = useCatalogBrowse(game, state, {
    mode: resultsMode ? 'results' : panelOpen ? 'facets' : 'off',
    initialCount: returning.current?.count,
  });
  const { cards, total, universe, facets, isLoading, error } = browse;

  useEffect(() => {
    if (hasQuery && cards.length > 0 && !isLoading) markOnboardingStep('browse');
  }, [hasQuery, cards.length, isLoading]);

  // A search that found cards joins this browser's recent searches, offered on the landing.
  useEffect(() => {
    if (hasQuery && cards.length > 0 && !isLoading) recordRecentSearch(game, state.q);
  }, [hasQuery, cards.length, isLoading, game, state.q]);

  const update = useCallback(
    (patch: Partial<CatalogState>, opts: { push?: boolean; state?: unknown } = {}) => {
      setParams((prev) => writeCatalogState(prev, patch), {
        replace: !opts.push,
        preventScrollReset: true,
        state: opts.state,
      });
    },
    [setParams]
  );

  // The search box sits in the landing header before a search and in the toolbar after
  // it; when a commit swaps one for the other, typing carries on in the new box.
  const keepSearchFocus = useRef(false);
  const commitQuery = useCallback(
    (q: string) => {
      keepSearchFocus.current = document.activeElement?.id === 'catalog-q';
      const patch: Partial<CatalogState> = { q };
      if (queryContainsCjk(q)) patch.lang = 'ja';
      update(patch);
    },
    [update]
  );

  useLayoutEffect(() => {
    if (!keepSearchFocus.current) return;
    keepSearchFocus.current = false;
    const input = document.getElementById('catalog-q') as HTMLInputElement | null;
    if (!input || document.activeElement === input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }, [resultsMode]);

  /* ── filter panel: a rail on wide screens, a drawer below ── */
  const rootRef = useRef<HTMLDivElement>(null);
  const railHeading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  /** Set while the drawer is in the page, including while it plays its exit. */
  const drawerBody = useRef<HTMLDivElement>(null);

  const storeRailPref = (open: boolean) => {
    setRailPref(open);
    try {
      window.localStorage.setItem('tcg.catalog.rail', open ? 'open' : 'closed');
    } catch {
      /* per-viewer convenience only */
    }
  };

  const openPanel = () => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // A new history entry, so Back closes the panel the way it closes a sheet on a phone.
    update({ panel: 'filters' }, { push: true, state: { panelFrom: location.search } });
  };

  const closePanel = useCallback(() => {
    const opened = location.state as { panelFrom?: string } | null;
    const untouched =
      opened?.panelFrom != null &&
      writeCatalogState(new URLSearchParams(location.search), { panel: '' }).toString() ===
        new URLSearchParams(opened.panelFrom).toString();
    // Nothing was changed while it was open: step back onto the entry that opened it
    // instead of leaving a duplicate behind. Otherwise keep the chosen filters.
    if (untouched) navigate(-1);
    else update({ panel: '' });
  }, [location.search, location.state, navigate, update]);

  const railVisible = !isDrawer && (panelOpen || (resultsMode && railPref));
  const drawerOpen = isDrawer && panelOpen;

  const toggleFilters = () => {
    if (isDrawer) return panelOpen ? closePanel() : openPanel();
    if (!resultsMode) return panelOpen ? closePanel() : openPanel();
    if (railVisible) {
      storeRailPref(false);
      if (panelOpen) update({ panel: '' });
    } else {
      storeRailPref(true);
    }
  };

  // Opening moves the keyboard into the filters; closing hands it back to the control that
  // opened them. A drawer is modal, so it takes focus even when the page loads with it open.
  const wasOpen = useRef(panelOpen && !isDrawer);
  useEffect(() => {
    if (wasOpen.current === panelOpen) return;
    wasOpen.current = panelOpen;
    let frame = 0;
    let timer = 0;
    if (panelOpen) {
      frame = requestAnimationFrame(() => railHeading.current?.focus());
    } else {
      // A closing drawer holds its focus trap until its exit has played, then hands focus to
      // whatever opened it, which is gone once results replace the landing page. So wait for
      // the drawer to leave (about a second at most), and give focus to a control that exists.
      let framesLeft = 90;
      const restore = () => {
        const target = trigger.current?.isConnected
          ? trigger.current
          : findFiltersTrigger(rootRef.current);
        target?.focus();
      };
      const whenDrawerHasLeft = () => {
        framesLeft -= 1;
        if (drawerBody.current && framesLeft > 0) frame = requestAnimationFrame(whenDrawerHasLeft);
        else timer = window.setTimeout(restore, 0);
      };
      frame = requestAnimationFrame(whenDrawerHasLeft);
    }
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [panelOpen, isDrawer]);

  const onRailKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    // Opened from the landing page: Escape closes it. Beside results the rail is a
    // standing part of the page, so Escape only steps back to its toggle.
    if (panelOpen && !resultsMode) closePanel();
    else findFiltersTrigger(rootRef.current)?.focus();
  };

  /* ── results ── */
  const facetCount = activeFacetCount(state);
  const gameLabel = isOnePiece ? 'One Piece' : 'Pokémon';
  const typeLabel = isOnePiece ? 'Colour' : 'Type';
  const resetFilters = () => update(CLEARED_FILTERS);
  /** The settled total. null while a count is on its way: a pending count is not zero. */
  const settled = isLoading ? null : total;
  const counted = settled != null;

  const reveal = useIncrementalReveal({
    loaded: cards.length,
    pageSize: CATALOG_PAGE_SIZE,
    hasMore: browse.hasMore,
    busy: browse.isLoadingMore || isLoading,
    loadMore: browse.loadMore,
  });

  const activeTokens: { key: keyof CatalogState; label: string }[] = [];
  if (state.set) activeTokens.push({ key: 'set', label: state.set });
  if (state.rarity) activeTokens.push({ key: 'rarity', label: state.rarity });
  if (state.type) activeTokens.push({ key: 'type', label: state.type });
  if (state.finish) activeTokens.push({ key: 'finish', label: FINISH_LABEL[state.finish] });
  if (state.price !== 'all')
    activeTokens.push({
      key: 'price',
      label: PRICE_BANDS.find((b) => b.value === state.price)?.label ?? state.price,
    });
  const quickFilters = QUICK_FILTERS.filter((f) => !f.pokemonOnly || isPokemon);

  const ofUniverse =
    settled != null && universe != null && universe !== settled
      ? ` of ${universe.toLocaleString()}`
      : '';
  const matchVerb = settled === 1 && !ofUniverse ? 'card matches' : 'cards match';
  const matchLine =
    settled == null
      ? 'Counting matching cards'
      : `${settled.toLocaleString()}${ofUniverse} ${gameLabel} ${matchVerb} ${
          hasQuery ? `“${state.q}”` : 'these filters'
        }`;

  // One polite announcement per settled count, instead of re-reading the whole grid.
  const announcement = error
    ? 'The catalog did not load.'
    : browse.needsScope || settled == null || !resultsMode
      ? ''
      : settled === 0
        ? 'No cards match.'
        : `${settled.toLocaleString()} ${settled === 1 ? 'card matches' : 'cards match'}.`;

  /* ── return point ── */
  const leaving = useRef({ count: cards.length, focusId: null as string | null });
  leaving.current.count = cards.length;
  const here = useRef({ key: location.key, search: location.search });
  here.current = { key: location.key, search: location.search };

  const rememberPlace = useCallback((focusId?: string) => {
    if (focusId) leaving.current.focusId = focusId;
    saveReturnPoint({
      ...here.current,
      count: leaving.current.count,
      y: window.scrollY,
      focusId: leaving.current.focusId,
    });
  }, []);

  // A layout cleanup runs before the next page's layout effects, so the scroll
  // position is still this page's when it is read.
  useLayoutEffect(() => {
    const onHide = () => rememberPlace();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      rememberPlace();
    };
  }, [rememberPlace]);

  useEffect(() => {
    const point = returning.current;
    if (!point || isLoading) return;
    if (cards.length === 0) {
      if (counted || error) returning.current = null;
      return;
    }
    returning.current = null;
    requestAnimationFrame(() => {
      window.scrollTo(0, point.y);
      if (!point.focusId) return;
      const tile = Array.from(
        rootRef.current?.querySelectorAll<HTMLElement>('[data-card-id]') ?? []
      ).find((el) => el.dataset.cardId === point.focusId);
      tile?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    });
  }, [cards.length, isLoading, counted, error]);

  const open = (card: AnyCard) => {
    rememberPlace(card.id);
    openCard(card as PokemonCard);
  };

  const rail = (
    <FilterRail
      state={state}
      facets={facets}
      typeLabel={typeLabel}
      onChange={(p) => update(p)}
      onReset={resetFilters}
      activeCount={facetCount}
      headingRef={railHeading}
      note={
        hasQuery
          ? 'Counts cover every card matching the search.'
          : isOnePiece && !state.set
            ? 'Choose a set or search a name; the other filters then apply to those cards.'
            : `Counts cover the whole ${gameLabel} catalog.`
      }
    />
  );

  const railAside = railVisible ? (
    <aside
      id="catalog-rail"
      aria-label="Catalog filters"
      onKeyDown={onRailKeyDown}
      className="self-start lg:sticky lg:top-[calc(var(--header-h)+16px)] lg:max-h-[calc(100dvh-var(--header-h)-32px)] lg:overflow-y-auto lg:pr-2"
    >
      {rail}
    </aside>
  ) : null;

  const drawer = (
    <Modal
      isOpen={drawerOpen}
      onClose={closePanel}
      size="medium"
      ariaLabel="Catalog filters"
      bodyRef={drawerBody}
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[12.5px] text-ink-muted" aria-live="polite">
            {browse.needsScope
              ? 'Choose a set or search'
              : settled != null
                ? `${settled.toLocaleString()} ${settled === 1 ? 'card' : 'cards'}`
                : 'Counting cards'}
          </span>
          <button type="button" className="btn-primary min-h-[44px]" onClick={closePanel}>
            {resultsMode ? 'Show results' : 'Done'}
          </button>
        </div>
      }
    >
      {rail}
    </Modal>
  );

  const searchBox = (
    <CatalogSearch
      value={state.q}
      onCommit={commitQuery}
      loading={resultsMode && isLoading}
      placeholder={
        isOnePiece ? 'Search by name, set or code, e.g. OP05-119' : 'Search by name, set or number'
      }
    />
  );

  return (
    <PageShell wide className="space-y-5">
      <div ref={rootRef} className="space-y-5">
        {/* Slot kept in both modes so the grid below, and the rail in it, never remounts. */}
        {resultsMode ? (
          <div className="space-y-5">
            <PageHeader
              title="Catalog"
              meta={error || browse.needsScope ? `Every printed ${gameLabel} card` : matchLine}
            />
            <p role="status" data-testid="catalog-status" className="sr-only">
              {announcement}
            </p>

            {/* Toolbar: search, language, sort, view, filters */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex w-full min-w-0 items-center gap-2 lg:w-auto lg:flex-1">
                {searchBox}
              </div>
              {isPokemon ? (
                <div className="segmented" role="radiogroup" aria-label="Card language">
                  {(['en', 'ja'] as const).map((l) => (
                    <button
                      key={l}
                      type="button"
                      role="radio"
                      aria-checked={state.lang === l}
                      onClick={() => update({ lang: l })}
                    >
                      {l === 'en' ? 'English' : 'Japanese'}
                    </button>
                  ))}
                </div>
              ) : null}
              <label className="sr-only" htmlFor="catalog-sort">
                Sort by
              </label>
              <select
                id="catalog-sort"
                value={state.sort}
                onChange={(e) => update({ sort: e.target.value as CatalogSort })}
                className="input h-10 w-auto min-w-0 pr-8 text-[13px]"
              >
                {(Object.keys(SORT_LABELS) as CatalogSort[])
                  .filter((s) => isOnePiece || (s !== 'set-asc' && s !== 'set-desc'))
                  .map((s) => (
                    <option key={s} value={s}>
                      {SORT_LABELS[s]}
                    </option>
                  ))}
              </select>
              <div className="segmented" role="radiogroup" aria-label="Layout">
                {(['grid', 'compact', 'list'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={state.view === v}
                    onClick={() => update({ view: v })}
                  >
                    {v === 'grid' ? 'Large' : v === 'compact' ? 'Compact' : 'Research'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                data-filters-trigger
                onClick={toggleFilters}
                aria-expanded={isDrawer ? drawerOpen : railVisible}
                aria-controls={isDrawer ? undefined : 'catalog-rail'}
                aria-haspopup={isDrawer ? 'dialog' : undefined}
                className="btn-secondary h-10 max-lg:min-h-[44px]"
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden />
                {!isDrawer && railVisible ? 'Hide filters' : 'Filters'}
                {facetCount > 0 ? (
                  <span className="font-mono text-[12px] text-accent">
                    <span aria-hidden>{facetCount}</span>
                    <span className="sr-only">{facetCount} active</span>
                  </span>
                ) : null}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {quickFilters.map((f) => (
                <FilterChip
                  key={f.value}
                  active={state.quick === f.value}
                  onClick={() => update({ quick: state.quick === f.value ? 'all' : f.value })}
                >
                  {f.label}
                </FilterChip>
              ))}
              {activeTokens.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => update({ [t.key]: t.key === 'price' ? 'all' : '' })}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-accent-muted px-3 text-[13px] text-accent hover:underline [@media(pointer:coarse)]:h-11"
                >
                  <span className="sr-only">Remove filter: </span>
                  {t.label}
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              ))}
              {facetCount > 0 || state.quick !== 'all' ? (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="h-8 px-2 text-[13px] text-ink-muted hover:text-ink-primary [@media(pointer:coarse)]:h-11"
                >
                  Clear all
                </button>
              ) : null}
              {isPokemon ? (
                <p className="w-full text-[11.5px] text-ink-muted sm:ml-auto sm:w-auto">
                  Movement compares the latest TCGplayer market price with the same source 7 and 30
                  days earlier.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          className={cn('grid min-w-0 gap-8', railVisible && 'lg:grid-cols-[15rem_minmax(0,1fr)]')}
        >
          {railAside}

          {!resultsMode ? (
            <div className="min-w-0">
              <DiscoverShowcase
                search={searchBox}
                onSearch={(q, patch) =>
                  update(
                    { q, ...CLEARED_FILTERS, ...(patch as Partial<CatalogState>) },
                    { push: true }
                  )
                }
                onAdvanced={toggleFilters}
                advancedOpen={panelOpen}
                advancedAs={isDrawer ? 'dialog' : 'rail'}
              />
            </div>
          ) : (
            <div className="min-w-0" aria-busy={isLoading}>
              {error ? (
                <Unavailable title="The catalog did not load">
                  {error}{' '}
                  <button
                    type="button"
                    onClick={browse.refetch}
                    className="text-accent hover:underline"
                  >
                    Try again
                  </button>
                </Unavailable>
              ) : browse.needsScope ? (
                <Unavailable title="Choose a set or search a name">
                  {gameLabel} filters apply to the cards of a set or a search. Pick a set in the
                  filters, or type a name above.
                </Unavailable>
              ) : cards.length === 0 && !counted ? (
                <div
                  className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5"
                  data-testid="catalog-loading"
                >
                  {Array.from({ length: 10 }).map((_, i) => (
                    <div key={i}>
                      <div className="skeleton aspect-[63/88] rounded-md" />
                      <div className="skeleton mt-2.5 h-3.5 w-3/4 rounded" />
                      <div className="skeleton mt-1.5 h-3 w-1/2 rounded" />
                    </div>
                  ))}
                </div>
              ) : settled === 0 && (universe ?? 0) === 0 ? (
                <Unavailable
                  title={hasQuery ? `No cards match “${state.q}”` : 'No cards match these filters'}
                >
                  Check the spelling, try fewer words, or search by set name or card number.
                  {isPokemon && state.lang === 'en' && hasQuery ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        onClick={() => update({ lang: 'ja' })}
                        className="text-accent hover:underline"
                      >
                        Search Japanese cards instead
                      </button>
                    </>
                  ) : null}
                </Unavailable>
              ) : settled === 0 ? (
                <Unavailable title="No cards match these filters">
                  {(universe ?? 0).toLocaleString()}{' '}
                  {universe === 1 ? 'card matches' : 'cards match'}{' '}
                  {hasQuery ? 'the search' : 'before filters'}, but none pass the current filters.{' '}
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="text-accent hover:underline"
                  >
                    Clear filters
                  </button>
                </Unavailable>
              ) : (
                <>
                  {browse.cappedAt != null ? (
                    <Unavailable
                      compact
                      className="mb-5"
                      title="This search is wider than one answer"
                    >
                      The catalog returned its first {browse.cappedAt.toLocaleString()} matches, so
                      filters and sorting cover those. Add a word to narrow the search.
                    </Unavailable>
                  ) : null}
                  <div className={cn(isLoading && 'opacity-60 transition-opacity')}>
                    {state.view === 'list' ? (
                      <CatalogTable cards={cards} game={game} onOpen={open} onAdd={setAdding} />
                    ) : (
                      <CatalogGrid
                        cards={cards}
                        game={game}
                        dense={state.view === 'compact'}
                        onOpen={open}
                        onAdd={setAdding}
                        onPreview={(card, layoutId) => setPreview({ card, layoutId })}
                      />
                    )}
                  </div>
                  <div className="mt-8 flex flex-col items-center gap-3">
                    {reveal.autoMode ? (
                      <div ref={reveal.sentinelRef} className="h-px w-full" aria-hidden />
                    ) : null}
                    <p className="font-mono text-[12px] tabular-nums text-ink-muted">
                      Showing {cards.length.toLocaleString()}
                      {settled != null ? ` of ${settled.toLocaleString()}` : ''}
                    </p>
                    {browse.hasMore && !reveal.autoMode ? (
                      <button
                        type="button"
                        onClick={browse.loadMore}
                        disabled={browse.isLoadingMore}
                        className="btn-secondary min-h-[44px]"
                      >
                        {browse.isLoadingMore
                          ? 'Loading more'
                          : `Show ${Math.min(CATALOG_PAGE_SIZE, (settled ?? cards.length) - cards.length)} more`}
                      </button>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {drawer}

      <CardSpotlight
        card={(preview?.card as PokemonCard) ?? null}
        layoutId={preview?.layoutId}
        onClose={() => setPreview(null)}
      >
        {preview ? (
          <QuickPreviewFacts
            card={preview.card}
            onDetails={() => {
              const c = preview.card;
              setPreview(null);
              open(c);
            }}
            onAdd={() => {
              const c = preview.card;
              setPreview(null);
              setAdding(c);
            }}
          />
        ) : null}
      </CardSpotlight>

      <AddToVaultModal
        card={adding as PokemonCard | null}
        isOpen={adding != null}
        onClose={() => setAdding(null)}
        onSuccess={() => setAdding(null)}
        game={game}
        // The row's price describes one finish: record that finish and its
        // figure, never another. One Piece prints are separate catalog ids.
        finish={adding && isPokemon ? addingFinish(adding) : null}
        marketReferenceCents={adding ? addingReferenceCents(adding) : null}
      />
    </PageShell>
  );
}
