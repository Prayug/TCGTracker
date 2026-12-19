import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Camera, Search } from 'lucide-react';
import type { PokemonSet } from '../../../types/pokemon';
import { pokemonApi } from '../../../services/pokemonApi';
import { onePieceApi } from '../../../services/onepieceApi';
import { PriceHistoryApi, type TopMoverEntry } from '../../../services/priceHistoryApi';
import { useGame, type GameType } from '../../../contexts/GameContext';
import { getCardPrice } from '../../../utils/cardPrice';
import { formatVariantLabel, moverKey, moverToCard } from '../../../utils/topMovers';
import { formatCurrency, formatPercent } from '../../../utils/cardDisplay';
import { Price } from '../../../components/exchange/Price';
import { cn } from '@/lib/utils';
import {
  formatDay,
  frameNo,
  onePieceBaseName,
  seriesStats,
  toCents,
  type AnyCard,
  type Sibling,
} from './model';
import { loadSeries, readingFor, useFamily, useObserved, usePokemonSets } from './useFamily';
import { Frame, Move, ProofChart, SetMark, SpineBand, Strip } from './sheet';
import { Receipt } from './reading';

const researchPath = (id: string) => `/dev/compose/c/card/${encodeURIComponent(id)}`;

/** The print shown before the collector has looked anything up: one card with a deep family. */
const EXAMPLE: Record<GameType, string> = { pokemon: 'swsh7-215', onepiece: 'OP05-119' };
const STARTERS: Record<GameType, string[]> = {
  pokemon: ['Umbreon VMAX', 'Charizard', 'Lugia V'],
  onepiece: ['OP05-119', 'Shanks', 'Nami'],
};

interface Feature {
  id: string;
  why: 'example' | 'search' | 'mover';
  /** The query or the move that put this print here. */
  detail?: string;
  frame?: string;
}

/** The featured print per game, kept in this browser so a refresh shows the same one. */
function useFeature(game: GameType) {
  const storageKey = `tcg.compose.c.feature:${game}`;
  const read = (): Feature => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      const parsed = raw ? (JSON.parse(raw) as Feature) : null;
      if (parsed?.id) return parsed;
    } catch {
      /* fall through to the example */
    }
    return { id: EXAMPLE[game], why: 'example' };
  };
  const [state, setState] = useState(() => ({ key: storageKey, feature: read() }));
  useEffect(() => {
    setState((s) => (s.key === storageKey ? s : { key: storageKey, feature: read() }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read only when the game changes
  }, [storageKey]);
  const feature =
    state.key === storageKey ? state.feature : { id: EXAMPLE[game], why: 'example' as const };
  const set = (next: Feature) => {
    setState({ key: storageKey, feature: next });
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* storage unavailable: the choice holds for this visit */
    }
  };
  return [feature, set] as const;
}

/**
 * Home as a contact sheet. One question, one search and Scan on the left; on
 * the right a featured print enlarged out of its own family strip, with its
 * price, receipt and observed history. The market sits beneath.
 */
export default function Home() {
  const { game, isOnePiece } = useGame();
  const now = useMemo(() => new Date(), []);
  const [feature, setFeature] = useFeature(game);
  const [stub, setStub] = useState<AnyCard | undefined>();
  const family = useFamily(feature.id, stub);
  const sets = usePokemonSets(!isOnePiece);
  const { siblings } = family;
  const selected = siblings.find((s) => s.key === feature.frame) ?? siblings[0] ?? null;

  const pick = (card: AnyCard, why: Feature['why'], detail: string) => {
    setStub(card);
    setFeature({ id: card.id, why, detail });
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] pb-16">
      <div className="grid gap-x-12 gap-y-6 px-4 pt-6 sm:px-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:px-8 lg:pt-9">
        <section aria-labelledby="c-home-q" className="min-w-0">
          <h1
            id="c-home-q"
            className="max-w-[13ch] font-display text-[30px] font-medium leading-[1.05] tracking-[-0.015em] sm:text-[44px] lg:text-[52px]"
          >
            Which print is it, and what is it worth?
          </h1>
          <div className="mt-5 lg:mt-7">
            <Lookup
              game={game}
              activeId={feature.id}
              onPick={(card, query) => pick(card, 'search', query)}
            />
          </div>
        </section>

        <section aria-label="Featured print" className="min-w-0">
          {family.status === 'missing' ? (
            <div className="border-y border-rule-strong py-6">
              <p className="font-display text-[20px]">That print could not be opened.</p>
              <p className="mt-1 max-w-[52ch] text-[13.5px] text-ink-secondary">
                The catalog did not return “{feature.id}”. Search still works, or go back to the
                example.
              </p>
              <button
                type="button"
                className="btn-secondary mt-3"
                onClick={() => setFeature({ id: EXAMPLE[game], why: 'example' })}
              >
                Show the example print
              </button>
            </div>
          ) : !selected ? (
            <FeatureLoading />
          ) : (
            <Featured
              key={selected.key}
              selected={selected}
              siblings={siblings}
              pending={family.pending}
              isOnePiece={family.isOnePiece}
              rawGuide={selected.card.id === family.anchor?.id ? family.rawGuide : null}
              gradedFetchedAt={family.gradedFetchedAt}
              sets={sets}
              feature={feature}
              onFrame={(frame) => setFeature({ ...feature, frame })}
              now={now}
            />
          )}
        </section>
      </div>

      <div className="mt-10 px-4 sm:px-6 lg:mt-12 lg:px-8">
        {isOnePiece ? (
          <FamilyMoves
            siblings={siblings}
            onFrame={(frame) => setFeature({ ...feature, frame })}
            now={now}
          />
        ) : (
          <Market
            sets={sets}
            now={now}
            onPick={(entry, detail) => pick(moverToCard(entry), 'mover', detail)}
          />
        )}
      </div>
    </div>
  );
}

/* ───────────────────────── Search ───────────────────────── */

function Lookup({
  game,
  activeId,
  onPick,
}: {
  game: GameType;
  activeId: string;
  onPick: (card: AnyCard, query: string) => void;
}) {
  const isOnePiece = game === 'onepiece';
  const [q, setQ] = useState('');
  const [results, setResults] = useState<AnyCard[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(true);
  const listId = useId();
  const req = useRef(0);
  const term = q.trim();

  useEffect(() => {
    const id = ++req.current;
    if (term.length < 2) {
      setResults([]);
      setStatus('idle');
      return;
    }
    setStatus('loading');
    const timer = window.setTimeout(() => {
      const cjk = /[\u3040-\u30ff\u3400-\u9fff]/.test(term);
      const run: Promise<AnyCard[]> = isOnePiece
        ? onePieceApi.searchCards(term)
        : pokemonApi.searchCards(term, undefined, 8, cjk ? 'all' : 'en');
      run
        .then((cards) => {
          if (id !== req.current) return;
          setResults(cards.slice(0, 6));
          setActive(0);
          setStatus('done');
        })
        .catch(() => id === req.current && setStatus('error'));
    }, 220);
    return () => window.clearTimeout(timer);
  }, [term, isOnePiece]);

  const choose = (card: AnyCard) => {
    onPick(card, term);
    setOpen(false);
  };
  const showList = open && term.length >= 2;

  return (
    <div>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <label htmlFor={`${listId}-input`} className="sr-only">
            Look up a card by name, number or set
          </label>
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-muted"
            aria-hidden
          />
          <input
            id={`${listId}-input`}
            role="combobox"
            aria-expanded={showList && results.length > 0}
            aria-controls={listId}
            aria-activedescendant={showList && results[active] ? `${listId}-${active}` : undefined}
            autoComplete="off"
            enterKeyHint="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setOpen(true);
                setActive((a) => Math.min(results.length - 1, a + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === 'Enter' && showList && results[active]) {
                e.preventDefault();
                choose(results[active]);
              } else if (e.key === 'Escape') {
                setOpen(false);
              }
            }}
            placeholder={isOnePiece ? 'Luffy OP05, OP05-119…' : 'Umbreon 215, Charizard 4/102…'}
            className="h-12 w-full rounded-md border border-border-strong bg-surface-raised pl-11 pr-3 text-[16px] placeholder:text-ink-muted focus:border-ink-primary focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]"
          />
        </div>
        <Link
          to="/scanner"
          className="inline-flex h-12 shrink-0 items-center gap-2 rounded-md bg-ink-primary px-4 text-[15px] font-medium text-surface-base hover:opacity-90"
        >
          <Camera className="h-[18px] w-[18px]" aria-hidden /> Scan
        </Link>
      </div>

      <div aria-live="polite" className="sr-only">
        {status === 'loading' ? 'Searching' : status === 'done' ? `${results.length} results` : ''}
      </div>

      {term.length < 2 ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-meta text-ink-muted">
          Or start from
          {STARTERS[game].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                setQ(s);
                setOpen(true);
              }}
              className="h-8 border-b border-border-strong px-0.5 text-[13px] text-ink-secondary hover:border-ink-primary hover:text-ink-primary"
            >
              {s}
            </button>
          ))}
        </p>
      ) : !showList ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 text-[13px] text-ink-secondary underline-offset-2 hover:text-ink-primary hover:underline"
        >
          Show the {results.length} result{results.length === 1 ? '' : 's'} for “{term}” again
        </button>
      ) : status === 'error' ? (
        <p className="mt-3 text-[13.5px] text-ink-secondary">
          Search did not answer. The featured print still works; try again in a moment.
        </p>
      ) : status === 'loading' && results.length === 0 ? (
        <p className="mt-3 text-[13.5px] text-ink-muted">Searching the catalog for “{term}”</p>
      ) : results.length === 0 ? (
        <p className="mt-3 text-[13.5px] text-ink-secondary">
          No print matches “{term}”. Try the set name, or the number as printed on the card.
        </p>
      ) : (
        <ul id={listId} role="listbox" className="mt-3 border-t border-rule-strong">
          {results.map((card, i) => (
            <li
              key={`${card.id}-${i}`}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={cn(
                'grid grid-cols-[2.25rem_minmax(0,1fr)_auto_auto] items-center gap-3 border-b border-rule py-1.5 pl-1',
                i === active && 'bg-surface-hover',
                card.id === activeId && 'border-l-2 border-l-ink-primary'
              )}
              onMouseEnter={() => setActive(i)}
            >
              <Frame card={card} className="shadow-none" />
              <button
                type="button"
                onClick={() => choose(card)}
                className="min-w-0 py-1 text-left"
                title="Show this print on the sheet"
              >
                <span className="block truncate text-[14px] font-medium text-ink-primary">
                  {card.name}
                </span>
                <span className="block truncate text-meta text-ink-muted">
                  {card.set?.name}
                  {card.number ? ` · ${card.number}` : ''}
                  {card.rarity ? ` · ${card.rarity}` : ''}
                  {'language' in card && card.language === 'ja' ? ' · Japanese' : ''}
                </span>
              </button>
              <Price value={getCardPrice(card)} size="sm" />
              <Link
                to={researchPath(card.id)}
                aria-label={`Open research for ${card.name}`}
                className="inline-flex h-10 w-10 items-center justify-center text-ink-muted hover:text-ink-primary"
              >
                <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ───────────────────────── Featured print ───────────────────────── */

function Featured({
  selected,
  siblings,
  pending,
  isOnePiece,
  rawGuide,
  gradedFetchedAt,
  sets,
  feature,
  onFrame,
  now,
}: {
  selected: Sibling;
  siblings: Sibling[];
  pending: boolean;
  isOnePiece: boolean;
  rawGuide: Parameters<typeof Receipt>[0]['rawGuide'];
  gradedFetchedAt: string | null;
  sets: Map<string, PokemonSet>;
  feature: Feature;
  onFrame: (key: string) => void;
  now: Date;
}) {
  const { points, loading } = useObserved(selected);
  const stats = useMemo(() => seriesStats(points), [points]);
  const reading = readingFor(selected, points, gradedFetchedAt, now);
  const name = isOnePiece ? onePieceBaseName(selected.card.name) : selected.card.name;
  const index = siblings.findIndex((s) => s.key === selected.key);
  const priced = siblings.map((s) => s.price).filter((v): v is number => v != null);
  const why =
    feature.why === 'search'
      ? `On the sheet because you looked up “${feature.detail}”.`
      : feature.why === 'mover'
        ? `On the sheet from the market below: ${feature.detail}.`
        : priced.length > 1
          ? `A worked example: one card, ${siblings.length} frames, from ${formatCurrency(Math.min(...priced))} to ${formatCurrency(Math.max(...priced))}.`
          : 'A worked example of one print and its relatives.';

  return (
    <div data-c-state={pending || loading ? 'loading' : 'ready'}>
      <SpineBand
        band={selected.band}
        set={sets.get(selected.band.id.toLowerCase())}
        isOnePiece={isOnePiece}
        now={now}
      />
      <div className="mt-4 grid grid-cols-[minmax(0,8.75rem)_minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-7">
        <Link to={researchPath(selected.card.id)} aria-label={`Open research for ${name}`}>
          <Frame card={selected.card} printName={selected.label} size="large" priority />
        </Link>
        <div className="min-w-0">
          <p className="font-mono text-[11.5px] text-ink-muted">
            Frame {frameNo(index)} of {frameNo(siblings.length - 1)} · {selected.label}
          </p>
          <h2 className="mt-1 break-words font-display text-[24px] font-medium leading-[1.1] sm:text-[32px]">
            {name}
          </h2>
          <p className="mt-1 text-[13px] leading-snug text-ink-secondary">{selected.printLine}</p>
          <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            {reading.value != null ? (
              <Price value={reading.value} size="xl" className="max-sm:text-[30px]" />
            ) : (
              <span className="font-display text-[22px] text-ink-secondary">
                {loading ? 'Reading the price' : 'No price on file'}
              </span>
            )}
            {stats.flat ? (
              <span className="text-[13px] text-ink-muted">
                unchanged across {stats.n} observations
              </span>
            ) : (
              <Move
                cents={stats.changeCents}
                pct={stats.changePct}
                since={stats.first ? formatDay(stats.first.date, now) : null}
              />
            )}
          </div>
          <div className="mt-2 hidden sm:block">
            <FeatureEvidence
              selected={selected}
              reading={reading}
              stats={stats}
              points={points}
              loading={loading}
              rawGuide={rawGuide}
              now={now}
            />
          </div>
        </div>
      </div>
      <div className="mt-3 sm:hidden">
        <FeatureEvidence
          selected={selected}
          reading={reading}
          stats={stats}
          points={points}
          loading={loading}
          rawGuide={rawGuide}
          now={now}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="max-w-[60ch] text-[13.5px] text-ink-secondary">{why}</p>
        <Link
          to={`${researchPath(selected.card.id)}${selected.kind === 'print' ? '' : `?frame=${encodeURIComponent(selected.key)}`}`}
          className="inline-flex h-10 items-center gap-2 rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base hover:opacity-90"
        >
          Open research <ArrowRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>

      <div className="mt-5 border-t border-rule-strong pt-3">
        <Strip
          siblings={siblings}
          selectedKey={selected.key}
          onSelect={onFrame}
          sets={sets}
          pending={pending}
          label={`Prints and graded holders of ${name}`}
          dense
        />
      </div>
    </div>
  );
}

function FeatureEvidence({
  selected,
  reading,
  stats,
  points,
  loading,
  rawGuide,
  now,
}: {
  selected: Sibling;
  reading: ReturnType<typeof readingFor>;
  stats: ReturnType<typeof seriesStats>;
  points: Array<{ date: string; price: number; source?: string }>;
  loading: boolean;
  rawGuide: Parameters<typeof Receipt>[0]['rawGuide'];
  now: Date;
}) {
  return (
    <>
      <Receipt
        sibling={selected}
        reading={reading}
        stats={stats}
        lastSource={points.length ? points[points.length - 1].source : undefined}
        rawGuide={rawGuide}
        now={now}
      />
      <div className="mt-3 min-h-[7rem]">
        {loading ? (
          <div className="skeleton h-[5.75rem] rounded" aria-label="Loading observed prices" />
        ) : stats.n >= 2 && stats.low && stats.high ? (
          <>
            <ProofChart points={points} now={now} />
            <p className="mt-1 text-meta text-ink-muted">
              {stats.flat
                ? `Flat: all ${stats.n} observations were ${formatCurrency(stats.low.price)}.`
                : `${stats.n} observations · low ${formatCurrency(stats.low.price)} · high ${formatCurrency(stats.high.price)}${stats.gaps ? ` · ${stats.gaps} gap${stats.gaps === 1 ? '' : 's'} dashed` : ''}`}
            </p>
          </>
        ) : (
          <p className="max-w-[46ch] text-[13px] text-ink-muted">
            {stats.n === 1 && stats.first
              ? `One observation on file: ${formatCurrency(stats.first.price)} on ${formatDay(stats.first.date, now)}. Not enough for a history.`
              : 'No dated observations for this frame, so no history is drawn.'}
          </p>
        )}
      </div>
    </>
  );
}

function FeatureLoading() {
  return (
    <div aria-busy="true">
      <p className="sr-only" role="status">
        Loading the featured print
      </p>
      <div className="skeleton h-11 rounded" />
      <div className="mt-4 grid grid-cols-[minmax(0,8.75rem)_minmax(0,1fr)] gap-4 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-7">
        <div className="skeleton aspect-[63/88] w-full rounded-lg" />
        <div className="space-y-3">
          <div className="skeleton h-8 w-3/4 rounded" />
          <div className="skeleton h-5 w-1/2 rounded" />
          <div className="skeleton h-12 w-2/5 rounded" />
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Market spread ───────────────────────── */

const MIN_PRICE = 2;

interface MoversState {
  status: 'loading' | 'ready' | 'empty';
  days: number;
  date: string | null;
  risers: TopMoverEntry[];
  fallers: TopMoverEntry[];
}

function cleanMovers(list: TopMoverEntry[], dir: 1 | -1): TopMoverEntry[] {
  const seen = new Set<string>();
  return list
    .filter((e) => {
      const k = moverKey(e);
      if (seen.has(k) || !(e.currentPrice >= MIN_PRICE) || !Number.isFinite(e.changePercent)) {
        return false;
      }
      seen.add(k);
      return dir * e.changePercent > 0;
    })
    .sort((a, b) => dir * (b.changePercent - a.changePercent));
}

/** Seven-day movers; when that window is empty, thirty days, and the label says which. */
function useMovers(): MoversState {
  const [state, setState] = useState<MoversState>({
    status: 'loading',
    days: 7,
    date: null,
    risers: [],
    fallers: [],
  });
  useEffect(() => {
    let live = true;
    (async () => {
      for (const days of [7, 30]) {
        const res = await PriceHistoryApi.getTopMovers(days, 50);
        if (!live) return;
        const risers = cleanMovers(res.gainers ?? [], 1);
        const fallers = cleanMovers(res.losers ?? [], -1);
        if (risers.length || fallers.length) {
          return setState({ status: 'ready', days, date: res.date, risers, fallers });
        }
      }
      setState((s) => ({ ...s, status: 'empty' }));
    })().catch(() => live && setState((s) => ({ ...s, status: 'empty' })));
    return () => {
      live = false;
    };
  }, []);
  return state;
}

const moverLine = (e: TopMoverEntry) =>
  [
    e.setName || e.groupName,
    e.cardNumber ? `No. ${e.cardNumber}` : '',
    formatVariantLabel(e.subTypeName),
  ]
    .filter(Boolean)
    .join(' · ');

function Market({
  sets,
  now,
  onPick,
}: {
  sets: Map<string, PokemonSet>;
  now: Date;
  onPick: (entry: TopMoverEntry, detail: string) => void;
}) {
  const movers = useMovers();
  const lead = useMemo(
    () =>
      [...movers.risers, ...movers.fallers]
        .filter((e) => e.imageSmall || e.imageLarge)
        .sort(
          (a, b) =>
            Math.abs(toCents(b.currentPrice) - toCents(b.previousPrice)) -
            Math.abs(toCents(a.currentPrice) - toCents(a.previousPrice))
        )[0] ?? null,
    [movers]
  );
  const span = `${movers.days} days`;
  const describe = (e: TopMoverEntry) =>
    `${e.productName} moved ${formatCurrency(e.currentPrice - e.previousPrice, { signed: true })} in ${span}`;

  return (
    <section aria-labelledby="c-market-h" data-c-market={movers.status}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-y border-rule-strong bg-surface-inset px-3 py-2">
        <h2 id="c-market-h" className="font-display text-[19px] font-medium">
          The market
        </h2>
        <p className="text-[13px] text-ink-secondary">
          {movers.status === 'ready'
            ? `Raw Near Mint, cards over $${MIN_PRICE} · ${span}${movers.date ? ` to ${formatDay(movers.date, now)}` : ''}${movers.days !== 7 ? ' · nothing cleared the floor over 7 days, so the window is wider' : ''}`
            : movers.status === 'loading'
              ? 'Reading the latest snapshot. Search and the sheet above do not wait for it.'
              : 'No movers on file for the last 7 or 30 days.'}
        </p>
      </div>

      {movers.status === 'loading' ? (
        <div className="mt-4 h-40" aria-hidden />
      ) : movers.status === 'empty' ? (
        <Shelf sets={sets} now={now} />
      ) : (
        <div className="mt-5 grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)]">
          {lead ? (
            <button
              type="button"
              onClick={() => onPick(lead, describe(lead))}
              className="group grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 text-left sm:grid-cols-[8rem_minmax(0,1fr)]"
            >
              <Frame card={moverToCard(lead)} />
              <span className="min-w-0">
                <span className="block text-meta text-ink-muted">The largest move in dollars</span>
                <span className="mt-1 block font-display text-[22px] font-medium leading-tight group-hover:underline">
                  {lead.productName}
                </span>
                <span className="mt-1 block text-[13px] text-ink-secondary">{moverLine(lead)}</span>
                <span className="mt-2 block font-mono text-[15px] tabular-nums text-ink-primary">
                  {formatCurrency(lead.previousPrice)} → {formatCurrency(lead.currentPrice)}
                </span>
                <Move
                  className="mt-1"
                  cents={toCents(lead.currentPrice) - toCents(lead.previousPrice)}
                  pct={Math.round(lead.changePercent * 10) / 10}
                />
                <span className="mt-2 block text-meta text-ink-muted">
                  Put it on the sheet to see its other prints.
                </span>
              </span>
            </button>
          ) : null}
          <MoverList
            title="Risers"
            entries={movers.risers}
            onPick={(e) => onPick(e, describe(e))}
          />
          <MoverList
            title="Fallers"
            entries={movers.fallers}
            onPick={(e) => onPick(e, describe(e))}
          />
        </div>
      )}
    </section>
  );
}

function MoverList({
  title,
  entries,
  onPick,
}: {
  title: string;
  entries: TopMoverEntry[];
  onPick: (e: TopMoverEntry) => void;
}) {
  return (
    <div className="min-w-0">
      <h3 className="border-b border-rule-strong pb-1.5 text-h3">{title}</h3>
      {entries.length === 0 ? (
        <p className="py-3 text-[13px] text-ink-muted">None in this window.</p>
      ) : (
        <ul>
          {entries.slice(0, 5).map((e) => {
            const up = e.changePercent > 0;
            const Icon = up ? ArrowUpRight : ArrowDownRight;
            return (
              <li key={moverKey(e)} className="border-b border-rule">
                <button
                  type="button"
                  onClick={() => onPick(e)}
                  className="grid min-h-[3rem] w-full grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-3 py-1.5 text-left hover:bg-surface-hover"
                >
                  <Frame card={moverToCard(e)} className="shadow-none" />
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-medium">
                      {e.productName}
                    </span>
                    <span className="block truncate text-meta text-ink-muted">{moverLine(e)}</span>
                  </span>
                  <span className="text-right font-mono text-[12.5px] tabular-nums">
                    <span className="block text-ink-primary">{formatCurrency(e.currentPrice)}</span>
                    <span className="inline-flex items-center gap-0.5 text-ink-secondary">
                      <Icon className="h-3 w-3" aria-hidden />
                      {formatPercent(e.changePercent, { signed: true })}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** When the movers are late or empty: the most recent sets, as spines to pull off the shelf. */
function Shelf({ sets, now }: { sets: Map<string, PokemonSet>; now: Date }) {
  const recent = useMemo(
    () =>
      [...sets.values()]
        .filter((s) => s.releaseDate)
        .sort((a, b) => b.releaseDate.localeCompare(a.releaseDate))
        .slice(0, 6),
    [sets]
  );
  return (
    <div className="mt-4">
      <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
        The price snapshot has not produced movers yet. Search above still works, and the newest
        sets are on the shelf:
      </p>
      {recent.length ? (
        <ul className="mt-3 grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3">
          {recent.map((s) => (
            <li key={s.id} className="border-b border-rule">
              <Link
                to={`/sets/${encodeURIComponent(s.id)}`}
                className="flex min-h-[3.25rem] items-center gap-3 py-2 hover:bg-surface-hover"
              >
                <SetMark setId={s.id} set={s} className="h-7 max-w-[5.5rem]" />
                <span className="min-w-0">
                  <span className="block truncate font-display text-[16px]">{s.name}</span>
                  <span className="block truncate text-meta text-ink-muted">
                    <span className="font-mono">{s.id.toUpperCase()}</span>
                    {s.eraLabel ? ` · ${s.eraLabel}` : ''} ·{' '}
                    {formatDay(s.releaseDate.replace(/\//g, '-'), now)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Link to="/sets" className="btn-secondary mt-3">
          Browse sets
        </Link>
      )}
    </div>
  );
}

/* ───────────────────────── One Piece: movement inside the family ───────────────────────── */

interface FrameMove {
  sibling: Sibling;
  no: string;
  firstDate: string;
  lastDate: string;
  from: number;
  to: number;
  cents: number;
  pct: number;
}

/**
 * One Piece has no market-wide movers feed, so the spread is drawn from what
 * is on file: each frame of the featured card, first observation to last.
 */
function FamilyMoves({
  siblings,
  onFrame,
  now,
}: {
  siblings: Sibling[];
  onFrame: (key: string) => void;
  now: Date;
}) {
  const keys = siblings.map((s) => s.key).join('|');
  const [state, setState] = useState<{
    keys: string;
    moves: FrameMove[];
    flat: number;
    done: boolean;
  }>({
    keys,
    moves: [],
    flat: 0,
    done: false,
  });
  useEffect(() => {
    if (!siblings.length) return;
    let live = true;
    Promise.all(
      siblings.map((s, i) =>
        loadSeries(s).then((points) => ({ s, no: frameNo(i), stats: seriesStats(points) }))
      )
    ).then((rows) => {
      if (!live) return;
      const moves: FrameMove[] = [];
      let flat = 0;
      for (const { s, no, stats } of rows) {
        if (stats.flat) flat += 1;
        if (!stats.first || !stats.last || !stats.changeCents || stats.changePct == null) continue;
        moves.push({
          sibling: s,
          no,
          firstDate: stats.first.date,
          lastDate: stats.last.date,
          from: stats.first.price,
          to: stats.last.price,
          cents: stats.changeCents,
          pct: stats.changePct,
        });
      }
      setState({ keys, moves, flat, done: true });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the joined keys identify the family
  }, [keys]);

  const ready = state.keys === keys && state.done;
  const moves = ready ? state.moves : [];
  const lead = [...moves].sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents))[0];
  const risers = moves.filter((m) => m.cents > 0).sort((a, b) => b.pct - a.pct);
  const fallers = moves.filter((m) => m.cents < 0).sort((a, b) => a.pct - b.pct);

  return (
    <section aria-labelledby="c-market-h" data-c-market={ready ? 'ready' : 'loading'}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-y border-rule-strong bg-surface-inset px-3 py-2">
        <h2 id="c-market-h" className="font-display text-[19px] font-medium">
          Movement on this sheet
        </h2>
        <p className="text-[13px] text-ink-secondary">
          {!ready
            ? 'Reading each frame’s observed prices. Search does not wait for it.'
            : lead
              ? `Each frame, first observation to last · ${formatDay(lead.firstDate, now)} to ${formatDay(lead.lastDate, now)} · there is no market-wide One Piece movers feed yet`
              : 'No frame on this sheet has two different observed prices.'}
        </p>
      </div>
      {!ready ? (
        <div className="mt-4 h-40" aria-hidden />
      ) : !lead ? (
        <p className="mt-4 max-w-[62ch] text-[13.5px] text-ink-secondary">
          {state.flat
            ? `${state.flat} frame${state.flat === 1 ? ' was' : 's were'} observed at a single unchanged price; the rest have no dated observations.`
            : 'Nothing dated is on file for these frames yet.'}{' '}
          Search above still works, or{' '}
          <Link to="/sets" className="underline underline-offset-2 hover:text-ink-primary">
            browse a recent set
          </Link>
          .
        </p>
      ) : (
        <div className="mt-5 grid gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <button
            type="button"
            onClick={() => onFrame(lead.sibling.key)}
            className="group grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 text-left sm:grid-cols-[8rem_minmax(0,1fr)]"
          >
            <Frame card={lead.sibling.card} printName={lead.sibling.label} />
            <span className="min-w-0">
              <span className="block text-meta text-ink-muted">The largest move in dollars</span>
              <span className="mt-1 block font-display text-[22px] font-medium leading-tight group-hover:underline">
                {lead.no} · {lead.sibling.label}
              </span>
              <span className="mt-1 block text-[13px] text-ink-secondary">
                {lead.sibling.printLine}
              </span>
              <span className="mt-2 block font-mono text-[15px] tabular-nums text-ink-primary">
                {formatCurrency(lead.from)} → {formatCurrency(lead.to)}
              </span>
              <Move className="mt-1" cents={lead.cents} pct={lead.pct} />
            </span>
          </button>
          <FrameMoveList title="Risers" moves={risers} onFrame={onFrame} />
          <FrameMoveList title="Fallers" moves={fallers} onFrame={onFrame} flat={state.flat} />
        </div>
      )}
    </section>
  );
}

function FrameMoveList({
  title,
  moves,
  onFrame,
  flat,
}: {
  title: string;
  moves: FrameMove[];
  onFrame: (key: string) => void;
  flat?: number;
}) {
  return (
    <div className="min-w-0">
      <h3 className="border-b border-rule-strong pb-1.5 text-h3">{title}</h3>
      {moves.length === 0 ? (
        <p className="py-3 text-[13px] text-ink-muted">None on this sheet.</p>
      ) : (
        <ul>
          {moves.slice(0, 5).map((m) => {
            const Icon = m.cents > 0 ? ArrowUpRight : ArrowDownRight;
            return (
              <li key={m.sibling.key} className="border-b border-rule">
                <button
                  type="button"
                  onClick={() => onFrame(m.sibling.key)}
                  className="grid min-h-[3rem] w-full grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-3 py-1.5 text-left hover:bg-surface-hover"
                >
                  <Frame card={m.sibling.card} className="shadow-none" />
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-medium">
                      <span className="font-mono text-ink-muted">{m.no}</span> {m.sibling.label}
                    </span>
                    <span className="block truncate text-meta text-ink-muted">
                      {m.sibling.band.name}
                    </span>
                  </span>
                  <span className="text-right font-mono text-[12.5px] tabular-nums">
                    <span className="block text-ink-primary">{formatCurrency(m.to)}</span>
                    <span className="inline-flex items-center gap-0.5 text-ink-secondary">
                      <Icon className="h-3 w-3" aria-hidden />
                      {formatPercent(m.pct, { signed: true })}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {flat ? (
        <p className="pt-2 text-meta text-ink-muted">
          {flat} frame{flat === 1 ? '' : 's'} unchanged across every observation.
        </p>
      ) : null}
    </div>
  );
}
