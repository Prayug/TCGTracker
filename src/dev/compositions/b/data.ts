import { useEffect, useMemo, useRef, useState } from 'react';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import { pokemonApi } from '../../../services/pokemonApi';
import { onePieceApi } from '../../../services/onepieceApi';
import { PriceHistoryApi } from '../../../services/priceHistoryApi';
import type { TopMoverEntry } from '../../../services/moversApi';
import { useMarketMovers, type MarketMoversState } from '../../../hooks/useMarketMovers';
import {
  finishOptions,
  isOnePieceCardLike,
  type AnyCard,
  type FinishOption,
} from '../../../features/card-research/useCardResearch';
import { resolveQuote, type Quote } from '../../../features/card-research/quote';
import { moverKey, toVariantKey } from '../../../utils/topMovers';
import { cleanSeries, toCents, type Obs } from './counter';

export type { AnyCard };

export const composeCardPath = (id: string) => `/dev/compose/b/card/${encodeURIComponent(id)}`;
export const COMPOSE_HOME = '/dev/compose/b/home';

/** Feed names as stored, said the way a collector would recognise them. */
const SOURCE_NAMES: Record<string, string> = {
  tcgcsv: 'TCGplayer daily file',
  tcgdex: 'TCGdex',
  tcgdex_ja: 'TCGdex Japan',
  catalog_fallback: 'catalog snapshot',
  cardmarket: 'Cardmarket',
  optcg: 'OPTCG',
  tcgplayer: 'TCGplayer',
};

export function sourceName(source?: string | null): string | null {
  if (!source) return null;
  return SOURCE_NAMES[source] ?? source.replace(/_/g, ' ');
}

/** One Piece catalog ids are `set::imageId::name`; the image id names the exact print. */
export function printCode(card: AnyCard, isOP: boolean): string {
  if (!isOP) return card.id;
  return card.id.split('::')[1] ?? card.id;
}

/** The short code a collector reads off the card or the set list. */
export function setCode(card: AnyCard): string {
  return (card.set?.id ?? '').toUpperCase();
}

/** Catalog ids with `::` are One Piece whatever their set code looks like (OP15-EB04::OP15-078::…). */
export function isOnePieceId(id: string | null | undefined): boolean {
  return Boolean(id && (id.includes('::') || isOnePieceCardLike(undefined, id)));
}

function onePieceNumber(id: string): string {
  const code = id.includes('::') ? (id.split('::')[1] ?? id) : id;
  return code.replace(/_[a-z]+\d+$/i, '');
}

function priceOf(card: AnyCard): number | null {
  return toCents(card.marketPrice);
}

/** Unknown prices sort last. */
function byPrice(a: AnyCard, b: AnyCard): number {
  const pa = priceOf(a);
  const pb = priceOf(b);
  if (pa == null) return pb == null ? 0 : 1;
  if (pb == null) return -1;
  return pa - pb;
}

export interface CounterData {
  status: 'loading' | 'ready' | 'missing';
  card: AnyCard | null;
  isOP: boolean;
  /** Sibling prints, this one included: same name in the set, or same One Piece number. */
  prints: AnyCard[];
  printsStatus: 'loading' | 'ready';
  finishes: FinishOption[];
  finish: string;
  setFinish: (key: string) => void;
  series: Obs[];
  seriesStatus: 'loading' | 'ready';
  quote: Quote;
}

/**
 * Everything the counter shows for one print: identity, the sibling prints, the
 * observed series for the chosen finish and the resolved basis. Each source
 * settles on its own; nothing is synthesised when one is empty.
 */
export function useCounter(id: string | null, preferFinish?: string | null): CounterData {
  const isOP = isOnePieceId(id);
  const [cardState, setCardState] = useState<{
    id: string | null;
    status: CounterData['status'];
    card: AnyCard | null;
    prints: AnyCard[];
    printsStatus: CounterData['printsStatus'];
  }>({ id, status: 'loading', card: null, prints: [], printsStatus: 'loading' });
  const [finishPick, setFinish] = useState('');
  const [seriesState, setSeriesState] = useState<{ key: string; series: Obs[]; ready: boolean }>({
    key: '',
    series: [],
    ready: false,
  });

  useEffect(() => {
    let alive = true;
    setCardState({ id, status: 'loading', card: null, prints: [], printsStatus: 'loading' });
    if (!id) return;
    const settle = (card: AnyCard | null, prints: AnyCard[], printsReady: boolean) => {
      if (!alive) return;
      setCardState({
        id,
        status: card ? 'ready' : 'missing',
        card,
        prints,
        printsStatus: printsReady ? 'ready' : 'loading',
      });
    };
    if (isOP) {
      const number = onePieceNumber(id);
      const code = id.includes('::') ? id.split('::')[1] : id;
      onePieceApi
        .searchCards(number)
        .then((found) => {
          const prints = found.filter((c) => c.number === number).sort(byPrice);
          const pick =
            prints.find((c) => c.id === id) ??
            prints.find((c) => printCode(c, true) === code) ??
            prints.find((c) => printCode(c, true) === number) ??
            prints[0];
          if (pick) return settle(pick, prints, true);
          return onePieceApi.getCardById(id).then((card) => settle(card, card ? [card] : [], true));
        })
        .catch(() => settle(null, [], true));
    } else {
      pokemonApi
        .getCardById(id)
        .then((card) => {
          settle(card, card ? [card] : [], !card);
          if (!card) return;
          return pokemonApi
            .searchCards(card.name, card.set.id, 12)
            .then((found) => {
              const same = found.filter((c) => c.name === card.name && c.set.id === card.set.id);
              const prints = same.some((c) => c.id === card.id) ? same : [card, ...same];
              prints.sort((a, b) => Number.parseInt(a.number, 10) - Number.parseInt(b.number, 10));
              settle(card, prints, true);
            })
            .catch(() => settle(card, [card], true));
        })
        .catch(() => settle(null, [], true));
    }
    return () => {
      alive = false;
    };
  }, [id, isOP]);

  const current = cardState.id === id ? cardState : null;
  const card = current?.card ?? null;
  const finishes = useMemo(() => finishOptions(card, isOP), [card, isOP]);
  const finish = useMemo(() => {
    if (finishes.some((f) => f.key === finishPick)) return finishPick;
    const preferred =
      preferFinish ?? (card && !isOP ? (card as PokemonCard).preferredVariant : undefined);
    const match = preferred
      ? finishes.find((f) => f.key.toLowerCase() === preferred.toLowerCase())
      : undefined;
    if (match) return match.key;
    return [...finishes].sort((a, b) => (b.market ?? 0) - (a.market ?? 0))[0]?.key ?? 'normal';
  }, [finishes, finishPick, preferFinish, card, isOP]);

  const seriesKey = card ? `${card.id}|${finish}` : '';
  const request = useRef(0);
  useEffect(() => {
    if (!card) return;
    const mine = ++request.current;
    const load: Promise<Obs[]> = isOP
      ? onePieceApi.getPriceHistory(card.id, card.marketPrice)
      : PriceHistoryApi.getPokemonCardPriceHistory({
          id: card.id,
          name: card.name,
          set: (card as PokemonCard).set,
          number: card.number,
          rarity: card.rarity,
          productId: (card as PokemonCard).tcgplayer?.productId,
          variant: finish,
        });
    load
      .then((rows) => (Array.isArray(rows) ? rows : []))
      .catch((): Obs[] => [])
      .then((rows) => {
        if (mine === request.current)
          setSeriesState({ key: seriesKey, series: cleanSeries(rows), ready: true });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seriesKey names the card and finish
  }, [seriesKey]);

  const seriesReady = seriesState.key === seriesKey && seriesState.ready;
  const series = seriesReady ? seriesState.series : EMPTY;
  const now = useMemo(() => new Date(), []);
  const quote = useMemo(() => {
    const f = finishes.find((o) => o.key === finish);
    return resolveQuote({
      history: series,
      finishMarket: f?.market ?? null,
      catalogPrice: card?.marketPrice ?? null,
      finishLabel: f?.label ?? 'Normal',
      isOnePiece: isOP,
      now,
    });
  }, [series, finishes, finish, card, isOP, now]);

  return {
    status: current?.status ?? 'loading',
    card,
    isOP,
    prints: current?.prints ?? EMPTY_CARDS,
    printsStatus: current?.printsStatus ?? 'loading',
    finishes,
    finish,
    setFinish,
    series,
    seriesStatus: seriesReady || current?.status === 'missing' ? 'ready' : 'loading',
    quote,
  };
}

const EMPTY: Obs[] = [];
const EMPTY_CARDS: AnyCard[] = [];

export interface SearchState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  results: AnyCard[];
}

/** Debounced catalog search for the active game; a newer keystroke always wins. */
export function useCardSearch(term: string, isOP: boolean, limit = 6): SearchState {
  const [state, setState] = useState<SearchState & { key: string }>({
    key: '',
    status: 'idle',
    results: [],
  });
  const q = term.trim();
  const key = `${isOP ? 'op' : 'pk'}|${q}`;
  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      const run: Promise<AnyCard[]> = isOP
        ? onePieceApi.searchCards(q)
        : pokemonApi.searchCards(q, undefined, 8);
      run
        .then(
          (cards) => alive && setState({ key, status: 'ready', results: cards.slice(0, limit) })
        )
        .catch(() => alive && setState({ key, status: 'error', results: [] }));
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key names the game and the query
  }, [key, limit]);
  if (q.length < 2) return { status: 'idle', results: [] };
  if (state.key !== key) return { status: 'loading', results: state.results };
  return { status: state.status, results: state.results };
}

export interface MoversView {
  /**
   * `late`: no answer yet, or the server is still building the tally; search never waits on it.
   * `empty`: a tally came back with nothing in it. `down`: no tally could be fetched at all.
   */
  status: 'loading' | 'late' | 'ready' | 'empty' | 'down';
  /** Day of the newer price, and of the price it is compared with. */
  asOf: string | null;
  baseline: string | null;
  /** Calendar days actually between the two. */
  elapsedDays: number | null;
  /** How many days behind the market day the tally is, when the server calls it stale. */
  staleDays: number | null;
  /** The refresh failed and this is the last good copy. */
  held: boolean;
  /** What the prices are, in the server's words, and the floor it applied. */
  basisLabel: string | null;
  floorCents: number | null;
  lead: TopMoverEntry | null;
  risers: TopMoverEntry[];
  fallers: TopMoverEntry[];
}

const MOVER_DAYS = 7;
const MOVER_ROWS = 5;

function tidy(list: TopMoverEntry[], sign: 1 | -1): TopMoverEntry[] {
  const seen = new Set<string>();
  return list
    .filter((e) => {
      const k = moverKey(e);
      if (seen.has(k)) return false;
      seen.add(k);
      return (
        toCents(e.currentPrice) != null &&
        toCents(e.previousPrice) != null &&
        Number.isFinite(e.changePercent) &&
        Math.sign(e.changePercent) === sign
      );
    })
    .sort((a, b) => sign * (b.changePercent - a.changePercent));
}

/** Cents moved between the two prices of a mover. */
export function moverDiffCents(e: TopMoverEntry): number {
  return (toCents(e.currentPrice) ?? 0) - (toCents(e.previousPrice) ?? 0);
}

/**
 * What the market spread shows for one state of the movers request. Nothing is
 * invented: a failed or unfinished request is never an empty list, and a stale
 * tally keeps its own dates.
 */
export function readMovers(
  state: Pick<MarketMoversState, 'result' | 'loading' | 'revalidating' | 'slow'>
): MoversView {
  const data = state.result?.data ?? null;
  const market = data?.market;
  const risers = tidy(data?.gainers ?? [], 1);
  const fallers = tidy(data?.losers ?? [], -1);
  // Lead with the biggest dollar move that has art, so the anchor is not a $3 card doubling.
  const lead =
    [...risers, ...fallers]
      .filter((e) => e.imageSmall || e.imageLarge)
      .sort((a, b) => Math.abs(moverDiffCents(b)) - Math.abs(moverDiffCents(a)))[0] ?? null;
  const has = risers.length > 0 || fallers.length > 0;
  const waiting = state.loading || (state.revalidating && !has);
  const anyEntry = risers[0] ?? fallers[0];
  const asOf = market?.freshness.asOfDate ?? anyEntry?.asOfDate ?? data?.date ?? null;
  return {
    status: has
      ? 'ready'
      : waiting
        ? state.slow
          ? 'late'
          : 'loading'
        : state.result?.failure || !data
          ? 'down'
          : 'empty',
    asOf: asOf ? isoDayOf(asOf) : null,
    baseline: market?.window.baselineDate ?? anyEntry?.baselineDate ?? null,
    elapsedDays: market?.window.elapsedDays ?? anyEntry?.elapsedDays ?? null,
    staleDays: market?.freshness.state === 'stale' ? (market.freshness.ageDays ?? null) : null,
    held: has && Boolean(state.result?.failure),
    basisLabel: data?.basis?.label ?? null,
    floorCents: toCents(market?.floor.minPrice),
    lead,
    risers: risers.slice(0, MOVER_ROWS),
    fallers: fallers.slice(0, MOVER_ROWS),
  };
}

const isoDayOf = (date: string) => date.slice(0, 10);

/** The week's raw movers for one game, through the shared movers hook (it polls while the tally builds). */
export function useMovers(game: 'pokemon' | 'onepiece', enabled: boolean): MoversView {
  const state = useMarketMovers({ game, basis: 'raw', days: MOVER_DAYS, limit: 50 }, { enabled });
  const { result, loading, revalidating, slow } = state;
  return useMemo(
    () => readMovers({ result, loading, revalidating, slow }),
    [result, loading, revalidating, slow]
  );
}

/** The finish a mover was priced in, as a finish key, so the counter shows the same one. */
export function moverFinish(e: TopMoverEntry): string | null {
  return e.subTypeName ? toVariantKey(e.subTypeName) : null;
}

export interface RecentSet {
  id: string;
  name: string;
  released: string;
}

/** The newest English sets, for when the market spread has nothing to show. */
export function useRecentSets(enabled: boolean, count = 3): RecentSet[] {
  const [sets, setSets] = useState<RecentSet[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    pokemonApi
      .getSets()
      .then((all) => {
        if (!alive) return;
        const dated = all
          .filter((s) => s.releaseDate && !/[\u3040-\u30ff\u3400-\u9fff]/.test(s.name))
          .map((s) => ({ id: s.id, name: s.name, released: s.releaseDate.replace(/\//g, '-') }))
          .sort((a, b) => b.released.localeCompare(a.released));
        setSets(dated.slice(0, count));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled, count]);
  return sets;
}

export type { OnePieceCard, PokemonCard, TopMoverEntry, FinishOption, Quote };

/** The print line under a name: set, number, rarity, finish, language. Never repeated elsewhere. */
export function printLine(card: AnyCard, isOP: boolean, finishLabel?: string | null): string {
  const parts = [
    card.set?.name,
    isOP ? printCode(card, true) : card.number ? `No. ${card.number}` : null,
    card.rarity,
    !isOP && finishLabel ? finishLabel : null,
    'language' in card && card.language === 'ja' ? 'Japanese' : null,
  ];
  return parts.filter(Boolean).join(' · ');
}
