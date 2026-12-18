import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { EraExplorer } from './EraExplorer';
import { RecentSearchChips } from './RecentSearchChips';
import { GradeComparisonStage } from '../market/components/GradeComparisonStage';
import { fetchTopGradedPremiums, type GradedSpreadRow } from '../../services/gradedPricesApi';
import { Link, useNavigate } from 'react-router-dom';
import { SlidersHorizontal } from 'lucide-react';
import type { TopMoverEntry } from '../../services/moversApi';
import { useMarketMovers } from '../../hooks/useMarketMovers';
import { MoverNotice } from '../../components/movers/MoverNotice';
import { pokemonApi } from '../../services/pokemonApi';
import { onePieceApi } from '../../services/onepieceApi';
import {
  describeMovers,
  formatMarketDay,
  moverKey,
  moverSubtitle,
  moverToCard,
  type MoverView,
} from '../../utils/topMovers';
import { getCardPrice } from '../../utils/cardPrice';
import { useCardModal } from '../../contexts/CardModalContext';
import { useGame } from '../../contexts/GameContext';
import { CardArt } from '../../components/exchange/CardArt';
import { CardTile } from '../../components/exchange/CardTile';
import { Delta, Price } from '../../components/exchange/Price';
import { SectionHeader } from '../../components/exchange/Section';
import { LoadingTiles } from '../../components/exchange/States';
import type { PokemonCard, PokemonSet } from '../../types/pokemon';
import { cn } from '@/lib/utils';

interface GalleryEntry {
  key: string;
  card: PokemonCard;
  price: number | null;
  /** 7-day change, only when the movers feed supplied it. */
  change: number | null;
  previous: number | null;
  subtitle: string;
}

const POPULAR = {
  pokemon: ['Charizard', 'Pikachu', 'Umbreon', 'Rayquaza', 'Gengar', 'Mew', 'Lugia'],
  onepiece: ['Luffy', 'Zoro', 'Nami', 'Shanks', 'Ace', 'Yamato'],
};

function fromMover(e: TopMoverEntry): GalleryEntry {
  const card = moverToCard(e);
  return {
    key: moverKey(e),
    card,
    price: e.currentPrice > 0 ? e.currentPrice : null,
    change: Number.isFinite(e.changePercent) ? e.changePercent : null,
    previous: e.previousPrice > 0 ? e.previousPrice : null,
    subtitle: moverSubtitle(e),
  };
}

const MOVER_DAYS = 7;
const MOVER_MIN_PRICE = 2;

interface TrendingState {
  /** Rising cards from the shared 7-day mover selection (the same query Home asks). */
  items: GalleryEntry[];
  view: MoverView;
  retry: () => void;
}

/** Rising cards for the chosen game, with the state of the data behind them. */
function useTrending(game: 'pokemon' | 'onepiece'): TrendingState {
  const movers = useMarketMovers({
    game,
    basis: 'raw',
    days: MOVER_DAYS,
    limit: 50,
    minPrice: MOVER_MIN_PRICE,
  });
  const gainers = movers.result?.data?.gainers;
  const items = useMemo(() => {
    const seen = new Set<string>();
    const hasArt = (e: TopMoverEntry) => Number(Boolean(e.imageSmall || e.imageLarge));
    return (gainers ?? [])
      .filter((e) => {
        const k = moverKey(e);
        if (seen.has(k)) return false;
        seen.add(k);
        return e.changePercent > 0 && e.currentPrice >= MOVER_MIN_PRICE;
      })
      .sort(
        // Art first: the row is a gallery. A mover without a picture still ranks, after those with one.
        (a, b) =>
          hasArt(b) - hasArt(a) ||
          b.currentPrice * b.changePercent - a.currentPrice * a.changePercent
      )
      .slice(0, 9)
      .map(fromMover);
  }, [gainers]);
  const view = describeMovers(movers, {
    gameLabel: game === 'onepiece' ? 'One Piece' : 'Pokémon',
    shownCount: items.length,
    now: Date.now(),
  });
  return { items, view, retry: movers.retry };
}

/** One Piece prints worth the most, shown while its movers are late: real cards to open. */
function useValuablePrints(enabled: boolean): GalleryEntry[] | null {
  const [items, setItems] = useState<GalleryEntry[] | null>(null);
  useEffect(() => {
    if (!enabled) {
      setItems(null);
      return undefined;
    }
    let alive = true;
    onePieceApi
      .searchCards('Luffy')
      .then((cards) => {
        if (!alive) return;
        setItems(
          cards
            .map((c) => ({ c, p: getCardPrice(c) }))
            .sort((x, y) => y.p - x.p)
            .slice(0, 9)
            .map(({ c, p }) => ({
              key: c.id,
              card: c as unknown as PokemonCard,
              price: p > 0 ? p : null,
              change: null,
              previous: null,
              subtitle: [c.set?.name, c.number].filter(Boolean).join(' · '),
            }))
        );
      })
      .catch(() => {
        if (alive) setItems([]);
      });
    return () => {
      alive = false;
    };
  }, [enabled]);
  return items;
}

/**
 * Catalog landing (no query yet): a compact header with the search, a row
 * of filter tokens into the catalog, the cards rising this week as real art,
 * the newest set and the week's biggest dollar move, then sets by era.
 * Everything sits on the page surface; card art supplies the colour.
 */
export function DiscoverShowcase({
  search,
  onSearch,
  onAdvanced,
  advancedOpen = false,
  advancedAs = 'rail',
}: {
  search: ReactNode;
  onSearch: (q: string, patch?: Record<string, string>) => void;
  onAdvanced: () => void;
  /** The filter panel is open (the URL has panel=filters). */
  advancedOpen?: boolean;
  /** Wide screens open the filter rail beside the results; phones open a dialog. */
  advancedAs?: 'rail' | 'dialog';
}) {
  const { game, isOnePiece } = useGame();
  const trending = useTrending(game);

  return (
    <div className="space-y-10">
      <header className="space-y-4 border-b border-rule-strong pb-5">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="min-w-0">
            <h1 className="font-display text-h1">Catalog</h1>
            <p className="mt-1 text-[13.5px] text-ink-secondary">
              Every printed {isOnePiece ? 'One Piece' : 'Pokémon'} card with its market price,
              source and date.
            </p>
          </div>
          <button
            type="button"
            onClick={onAdvanced}
            data-filters-trigger
            aria-expanded={advancedOpen}
            aria-controls={advancedAs === 'rail' && advancedOpen ? 'catalog-rail' : undefined}
            aria-haspopup={advancedAs === 'dialog' ? 'dialog' : undefined}
            className="btn-ghost -mr-2 min-h-[44px] text-[13px] lg:min-h-0"
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden /> Filters
          </button>
        </div>
        <div className="max-w-[44rem]">{search}</div>
        <RecentSearchChips game={game} onSearch={onSearch} />
        <WaysIn onSearch={onSearch} />
      </header>

      <Trending trending={trending} />

      <div className="grid gap-10 lg:grid-cols-2">
        {!isOnePiece ? <NewestSet /> : null}
        <BiggestMove trending={trending} />
      </div>

      {isOnePiece ? null : <EraExplorer />}
      {isOnePiece ? null : <GradedSpotlight />}

      <section aria-labelledby="names-h">
        <SectionHeader id="names-h" title="Popular names" />
        <div className="mt-3 flex flex-wrap gap-2">
          {POPULAR[isOnePiece ? 'onepiece' : 'pokemon'].map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => onSearch(name)}
              className="h-8 rounded-full border border-border-default px-3 text-[13px] text-ink-secondary transition-colors hover:border-accent hover:text-ink-primary"
            >
              {name}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

/** Raw against slab for the cards where grading adds most, from recorded graded sales. */
function GradedSpotlight() {
  const [rows, setRows] = useState<GradedSpreadRow[] | null>(null);
  useEffect(() => {
    let alive = true;
    fetchTopGradedPremiums(12).then(
      (r) =>
        alive &&
        // Only comparisons a collector can trust: real sales on file, a raw
        // price worth grading, and a multiple that isn't a data artefact.
        setRows(
          (r ?? []).filter(
            (x) =>
              x.soldListings >= 3 &&
              (x.rawPrice ?? 0) >= 5 &&
              x.gradedPrice / (x.rawPrice as number) <= 60
          )
        )
    );
    return () => {
      alive = false;
    };
  }, []);
  if (!rows || rows.length === 0) return null;
  return <GradeComparisonStage rows={rows} />;
}

/* ───────────── Rising this week ───────────── */

function TrendingRow({ items }: { items: GalleryEntry[] }) {
  const { openCard } = useCardModal();
  return (
    <ul className="mt-4 grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-9">
      {items.slice(0, 9).map((it, i) => (
        <li key={it.key} className={cn(i >= 6 && 'hidden xl:block', i >= 3 && 'max-sm:hidden')}>
          <CardTile
            card={it.card}
            density="compact"
            onSelect={() => openCard(it.card)}
            priority={i < 4}
            figure={<Price value={it.price} size="sm" />}
            aside={it.change != null ? <Delta pct={it.change} /> : null}
          />
        </li>
      ))}
    </ul>
  );
}

function Trending({ trending }: { trending: TrendingState }) {
  const { isOnePiece } = useGame();
  const { items, view } = trending;
  const now = Date.now();
  const current = view.kind === 'healthy' || view.kind === 'partial';
  const empty = items.length === 0 && view.kind !== 'loading';
  // One Piece keeps a row of real cards to open while its movers are late or missing.
  const fallback = useValuablePrints(isOnePiece && empty);
  const title =
    current || !view.asOfDate
      ? 'Rising this week'
      : `Rising in the week to ${formatMarketDay(view.asOfDate, now)}`;
  const note = [
    isOnePiece ? 'Raw market price' : 'Raw Near Mint market price',
    view.span,
    `cards over $${MOVER_MIN_PRICE}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <section aria-labelledby="trend-h" data-mover-state={view.kind}>
      <SectionHeader id="trend-h" title={title} note={note} />
      {view.kind === 'loading' ? (
        <LoadingTiles className="mt-4" count={8} label="Loading rising cards" />
      ) : empty ? (
        <>
          <MoverNotice view={view} onRetry={trending.retry} className="mt-3" />
          {fallback && fallback.length > 0 ? (
            <div className="mt-6">
              <h3 className="text-h3">Most valuable Luffy prints</h3>
              <p className="mt-0.5 text-meta text-ink-muted">
                By current market price. Not a ranking of movement.
              </p>
              <TrendingRow items={fallback} />
            </div>
          ) : null}
        </>
      ) : (
        <>
          <MoverNotice view={view} onRetry={trending.retry} explore={false} className="mt-3" />
          <TrendingRow items={items} />
        </>
      )}
    </section>
  );
}

/* ───────────── Newest set ───────────── */

function NewestSet() {
  const [sets, setSets] = useState<PokemonSet[] | null>(null);
  useEffect(() => {
    let alive = true;
    pokemonApi.getSets().then((s) => alive && setSets(s));
    return () => {
      alive = false;
    };
  }, []);
  const latest = useMemo(
    () =>
      [...(sets ?? [])].sort((a, b) =>
        (b.releaseDate || '').localeCompare(a.releaseDate || '')
      )[0] ?? null,
    [sets]
  );
  return (
    <section aria-labelledby="newset-h" className="min-w-0">
      <SectionHeader id="newset-h" title="Newest set" action={{ to: '/sets', label: 'All sets' }} />
      {!latest ? (
        <div className="mt-4 flex items-center gap-4" aria-busy="true">
          <span className="skeleton h-14 w-32 rounded-md" />
          <span className="skeleton h-4 w-40 rounded-sm" />
        </div>
      ) : (
        <Link
          to={`/sets/${encodeURIComponent(latest.id)}`}
          className="group mt-4 flex items-center gap-5"
        >
          {latest.images?.logo ? (
            <img
              src={latest.images.logo}
              alt=""
              className="h-14 w-auto max-w-[9rem] shrink-0 object-contain"
            />
          ) : null}
          <span className="min-w-0">
            <span className="block text-[17px] font-semibold group-hover:underline">
              {latest.name}
            </span>
            <span className="mt-0.5 block text-meta text-ink-muted">
              {[latest.series, `${latest.total} cards`, latest.releaseDate?.replace(/\//g, '-')]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <span className="mt-1 block text-[13px] text-accent">Checklist and set value</span>
          </span>
        </Link>
      )}
    </section>
  );
}

/* ───────────── Biggest dollar move ───────────── */

function BiggestMove({ trending }: { trending: TrendingState }) {
  const { openCard } = useCardModal();
  const { items, view } = trending;
  const bigMove = useMemo(() => {
    const list = items.filter((i) => i.price != null && i.previous != null);
    return [...list].sort((a, b) => b.price! - b.previous! - (a.price! - a.previous!))[0] ?? null;
  }, [items]);
  if (!bigMove) return null;
  const dollars = bigMove.price! - bigMove.previous!;
  const now = Date.now();
  return (
    <section aria-labelledby="bigmove-h" className="min-w-0">
      <SectionHeader
        id="bigmove-h"
        title="Biggest dollar move"
        note={view.span ?? `Last ${MOVER_DAYS} days`}
      />
      <button
        type="button"
        onClick={() => openCard(bigMove.card)}
        className="group mt-4 grid w-full grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-4 text-left"
      >
        <CardArt card={bigMove.card} alt="" />
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold group-hover:underline">
            {bigMove.card.name}
          </span>
          <span className="block truncate text-meta text-ink-muted">{bigMove.subtitle}</span>
          <span className="mt-2 flex flex-wrap items-baseline gap-x-3">
            <Price value={bigMove.price} size="md" />
            <Delta pct={bigMove.change} amount={dollars} />
          </span>
          <span className="mt-0.5 block text-meta text-ink-muted">
            Was <span className="font-mono">${bigMove.previous!.toFixed(2)}</span>{' '}
            {view.baselineDate ? `on ${formatMarketDay(view.baselineDate, now)}` : 'a week ago'}
          </span>
        </span>
      </button>
    </section>
  );
}

/* ───────────── Ways in ───────────── */

interface Category {
  id: string;
  label: string;
  line: string;
  go:
    | { kind: 'search'; q: string; patch?: Record<string, string> }
    | { kind: 'link'; to: string }
    | { kind: 'game' };
  pokemonOnly?: boolean;
}

const CATEGORIES: Category[] = [
  {
    id: 'vintage',
    label: 'Vintage',
    line: 'Wizards-era sets, 1999 to 2003',
    go: { kind: 'link', to: '/sets?era=vintage' },
    pokemonOnly: true,
  },
  {
    id: 'modern',
    label: 'Modern',
    line: 'Scarlet & Violet and Sword & Shield',
    go: { kind: 'link', to: '/sets?era=modern' },
    pokemonOnly: true,
  },
  {
    id: 'alt',
    label: 'Alternate arts',
    line: 'Illustration and alternate-art prints',
    go: { kind: 'search', q: 'Umbreon', patch: { finish: 'illustration' } },
    pokemonOnly: true,
  },
  {
    id: 'gold',
    label: 'Gold stars',
    line: 'Gold and star rarity prints',
    go: { kind: 'search', q: 'Pikachu', patch: { finish: 'gold' } },
    pokemonOnly: true,
  },
  {
    id: 'full',
    label: 'Full arts',
    line: 'Ultra and full-art textured foils',
    go: { kind: 'search', q: 'Charizard', patch: { finish: 'textured' } },
    pokemonOnly: true,
  },
  {
    id: 'graded',
    label: 'Graded cards',
    line: 'PSA, CGC and BGS prices and population',
    go: { kind: 'link', to: '/prices' },
  },
  {
    id: 'ja',
    label: 'Japanese cards',
    line: 'The Japanese catalog, searched in English',
    go: { kind: 'search', q: 'Pikachu', patch: { lang: 'ja' } },
    pokemonOnly: true,
  },
  {
    id: 'op',
    label: 'One Piece',
    line: 'Switch the catalog to One Piece',
    go: { kind: 'game' },
  },
];

function WaysIn({ onSearch }: { onSearch: (q: string, patch?: Record<string, string>) => void }) {
  const { isOnePiece, setGame } = useGame();
  const navigate = useNavigate();
  const list = CATEGORIES.filter(
    (c) => !(isOnePiece && c.pokemonOnly) && !(isOnePiece && c.id === 'op')
  );
  const act = (c: Category) => {
    if (c.go.kind === 'link') navigate(c.go.to);
    else if (c.go.kind === 'game') setGame('onepiece');
    else onSearch(c.go.q, c.go.patch);
  };
  return (
    <nav aria-label="Ways into the catalog">
      <ul className="flex flex-wrap gap-2">
        {list.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => act(c)}
              title={c.line}
              className="h-8 rounded-full border border-border-default bg-surface-raised px-3 text-[13px] text-ink-primary transition-colors hover:border-accent"
            >
              {c.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
