import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Camera, Search } from 'lucide-react';
import { useGame, type GameType } from '../../../contexts/GameContext';
import { pokemonApi } from '../../../services/pokemonApi';
import { onePieceApi } from '../../../services/onepieceApi';
import type { TopMoverEntry } from '../../../services/moversApi';
import { useMarketMovers } from '../../../hooks/useMarketMovers';
import { moverKey, moverToCard, formatVariantLabel } from '../../../utils/topMovers';
import { getCardPrice } from '../../../utils/cardPrice';
import { resolveQuote } from '../../../features/card-research/quote';
import { Basis, Delta, Price } from '../../../components/exchange/Price';
import { cn } from '@/lib/utils';
import {
  catalogueEntry,
  money,
  plateOfDay,
  seriesFacts,
  shortDate,
  sourceLabel,
  toCents,
  toRoman,
} from './model';
import { EntryLine, PlateArt, PriceFigure, StepLine } from './plate';
import { usePrint, type AnyCard } from './usePrint';

/**
 * The reference shelf: a short standing list of well-recorded prints. One is
 * the plate each day; the reader can turn through the rest or replace the
 * plate from search.
 */
const SHELF: Record<GameType, string[]> = {
  pokemon: ['base1-4', 'swsh7-215', 'neo1-9', 'sv3pt5-199'],
  onepiece: [
    'OP-09::OP09-118_p1::Gol.D.Roger (Alternate Art)',
    'OP-05::OP05-119_p1::Monkey.D.Luffy (119) (Alternate Art)',
    'OP-01::OP01-120_p1::Shanks (Parallel)',
    "OP-12::OP12-037_p1::Demon Aura Nine Sword Style Asura Blades Drawn Dead Man's Game (Alternate Art)",
  ],
};

const STARTERS: Record<GameType, string[]> = {
  pokemon: ['Umbreon VMAX', 'Charizard', 'Lugia'],
  onepiece: ['OP05-119', 'Shanks', 'Roronoa Zoro'],
};

type Origin = 'shelf' | 'search' | 'market';
interface Choice {
  id: string;
  origin: Origin;
}

const storageKey = (game: GameType) => `tcg.compose.a.plate.${game}`;

function readChoice(game: GameType): Choice | null {
  try {
    const raw = JSON.parse(
      window.localStorage.getItem(storageKey(game)) ?? 'null'
    ) as Choice | null;
    if (raw && typeof raw.id === 'string' && ['shelf', 'search', 'market'].includes(raw.origin)) {
      return { id: raw.id, origin: raw.origin };
    }
  } catch {
    /* unreadable storage: fall back to today's plate */
  }
  return null;
}

function researchPath(id: string) {
  return `/dev/compose/a/card/${encodeURIComponent(id)}`;
}

function entryFor(card: AnyCard, onePiece: boolean, finishLabel?: string | null) {
  return catalogueEntry(card as Parameters<typeof catalogueEntry>[0], { onePiece, finishLabel });
}

export default function Home() {
  const { game, isOnePiece } = useGame();
  // The page's one reading of the clock; everything dated derives from it.
  const now = useMemo(() => new Date(), []);
  const shelf = SHELF[game];
  const todayId = shelf[plateOfDay(shelf.length, now)];

  const [choice, setChoice] = useState<{ game: GameType; value: Choice | null }>(() => ({
    game,
    value: readChoice(game),
  }));
  if (choice.game !== game) setChoice({ game, value: readChoice(game) });
  const [known, setKnown] = useState<Record<string, AnyCard>>({});
  const [query, setQuery] = useState('');
  // The plate goes first. The shelf and the market pages only ask for data once it has landed.
  const [settledId, setSettledId] = useState<string | null>(null);
  const plateRef = useRef<HTMLElement>(null);

  const featuredId = choice.value?.id ?? todayId;
  const origin: Origin = choice.value?.origin ?? 'shelf';

  const remember = useCallback((card: AnyCard) => {
    setKnown((k) => (k[card.id] === card ? k : { ...k, [card.id]: card }));
  }, []);

  const feature = useCallback(
    (id: string, from: Origin, card?: AnyCard) => {
      if (card) remember(card);
      const value = id === todayId && from === 'shelf' ? null : { id, origin: from };
      setChoice({ game, value });
      try {
        if (value) window.localStorage.setItem(storageKey(game), JSON.stringify(value));
        else window.localStorage.removeItem(storageKey(game));
      } catch {
        /* the plate still changes for this visit */
      }
      if (from !== 'shelf') {
        setQuery('');
        // On a phone the plate sits under the search; bring it into view.
        const el = plateRef.current;
        if (el && el.getBoundingClientRect().top > window.innerHeight * 0.5) {
          const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
        }
      }
    },
    [game, remember, todayId]
  );

  const shelfIndex = shelf.indexOf(featuredId);
  const step = (dir: 1 | -1) => {
    const from = shelfIndex >= 0 ? shelfIndex : shelf.indexOf(todayId);
    const next = shelf[(from + dir + shelf.length) % shelf.length];
    feature(next, 'shelf');
  };

  const searching = query.trim().length >= 2;
  const plateSettled = settledId != null;

  return (
    <div className="mx-auto w-full max-w-[1360px] px-4 pb-16 pt-5 sm:px-8 lg:px-12 lg:pt-10">
      <div className="grid gap-y-7 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:grid-rows-[auto_1fr] xl:gap-x-14 xl:gap-y-9">
        <div className="xl:col-start-1 xl:row-start-1">
          <p className="text-meta text-ink-muted">
            {isOnePiece ? 'One Piece' : 'Pokémon'} ·{' '}
            {now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
          </p>
          <h1 className="mt-2 max-w-[18ch] font-display text-[clamp(2.125rem,4.4vw,3.875rem)] font-medium leading-[1.04] tracking-[-0.02em] xl:mt-4">
            What is the card in your hand worth?
          </h1>
          <Lookup
            query={query}
            onQuery={setQuery}
            isOnePiece={isOnePiece}
            starters={STARTERS[game]}
            onChoose={(card) => feature(card.id, 'search', card)}
          />
        </div>

        <Featured
          key={featuredId}
          id={featuredId}
          seed={known[featuredId]}
          origin={origin}
          isToday={featuredId === todayId}
          shelfIndex={shelfIndex}
          shelfSize={shelf.length}
          now={now}
          plateRef={plateRef}
          onCard={remember}
          onSettled={setSettledId}
          onStep={step}
          onReset={choice.value ? () => feature(todayId, 'shelf') : undefined}
        />

        {searching ? null : (
          <Shelf
            ids={shelf}
            todayId={todayId}
            featuredId={featuredId}
            known={known}
            isOnePiece={isOnePiece}
            load={plateSettled}
            onCard={remember}
            onPick={(id) => feature(id, 'shelf')}
          />
        )}
      </div>

      <MarketSpread
        enabled={plateSettled}
        game={game}
        isOnePiece={isOnePiece}
        exploreSet={known[featuredId]?.set ?? null}
        onFeature={(card) => feature(card.id, 'market', card)}
      />
    </div>
  );
}

/* ───────────────────────── Lookup: one search line and Scan ───────────────────────── */

type SearchState = {
  status: 'idle' | 'loading' | 'ready' | 'error';
  term: string;
  cards: AnyCard[];
};

function Lookup({
  query,
  onQuery,
  isOnePiece,
  starters,
  onChoose,
}: {
  query: string;
  onQuery: (q: string) => void;
  isOnePiece: boolean;
  starters: string[];
  onChoose: (card: AnyCard) => void;
}) {
  const id = useId();
  const [state, setState] = useState<SearchState>({ status: 'idle', term: '', cards: [] });
  const [active, setActive] = useState(0);
  const term = query.trim();

  useEffect(() => {
    if (term.length < 2) {
      setState({ status: 'idle', term, cards: [] });
      return;
    }
    let live = true;
    setState((s) => ({ ...s, status: 'loading', term }));
    const timer = window.setTimeout(() => {
      const run: Promise<AnyCard[]> = isOnePiece
        ? onePieceApi.searchCards(term).then((cards) => {
            // The service returns every match unranked: exact numbers first, then by price.
            const exact = (c: AnyCard) => (c.number?.toLowerCase() === term.toLowerCase() ? 0 : 1);
            return [...cards].sort(
              (a, b) => exact(a) - exact(b) || (b.marketPrice ?? 0) - (a.marketPrice ?? 0)
            );
          })
        : pokemonApi.searchCards(term, undefined, 8);
      run
        .then((cards) => {
          if (!live) return;
          setState({ status: 'ready', term, cards: cards.slice(0, 6) });
          setActive(0);
        })
        .catch(() => live && setState({ status: 'error', term, cards: [] }));
    }, 180);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [term, isOnePiece]);

  const results = state.term === term ? state.cards : [];
  const open = term.length >= 2;

  return (
    <div className="mt-5 max-w-[40rem] xl:mt-8">
      <div className="flex items-end gap-3">
        <div className="relative min-w-0 flex-1 border-b-2 border-rule-strong focus-within:border-accent">
          <label htmlFor={`${id}-q`} className="sr-only">
            Look up a card by name, number or set
          </label>
          <Search
            aria-hidden
            className="pointer-events-none absolute left-0 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-muted"
          />
          <input
            id={`${id}-q`}
            type="search"
            role="combobox"
            aria-expanded={open && results.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={open && results[active] ? `${id}-opt-${active}` : undefined}
            autoComplete="off"
            enterKeyHint="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((a) => Math.min(results.length - 1, a + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((a) => Math.max(0, a - 1));
              } else if (e.key === 'Enter' && results[active]) {
                e.preventDefault();
                onChoose(results[active]);
              } else if (e.key === 'Escape' && query) {
                e.preventDefault();
                onQuery('');
              }
            }}
            placeholder={isOnePiece ? 'Name or number, e.g. OP05-119' : 'Name, number or set'}
            className="h-12 w-full appearance-none bg-transparent pl-8 pr-1 text-[17px] text-ink-primary outline-none placeholder:text-ink-muted [&::-webkit-search-cancel-button]:appearance-none"
          />
        </div>
        <Link to="/scanner" className="btn-secondary h-12 shrink-0 px-4 text-[14.5px]">
          <Camera className="h-[18px] w-[18px]" aria-hidden /> Scan
        </Link>
      </div>

      <p aria-live="polite" className="sr-only">
        {!open
          ? ''
          : state.status === 'loading'
            ? 'Searching'
            : `${results.length} result${results.length === 1 ? '' : 's'}`}
      </p>

      {!open ? (
        <p className="mt-3 text-meta text-ink-muted">
          Try{' '}
          {starters.map((s, i) => (
            <span key={s}>
              <button
                type="button"
                onClick={() => onQuery(s)}
                className="text-ink-secondary underline decoration-[color:var(--border-strong)] underline-offset-[3px] hover:text-accent hover:decoration-accent"
              >
                {s}
              </button>
              {i < starters.length - 1 ? ', ' : '.'}
            </span>
          ))}{' '}
          Choosing a result sets it on the plate.
        </p>
      ) : state.status === 'error' ? (
        <p className="mt-3 text-[13.5px] text-loss" role="alert">
          Search did not answer. The plate and the shelf still work; try again in a moment.
        </p>
      ) : state.status === 'loading' && results.length === 0 ? (
        <p className="mt-3 text-[13.5px] text-ink-muted">Searching the catalog…</p>
      ) : results.length === 0 ? (
        <p className="mt-3 text-[13.5px] text-ink-secondary">
          Nothing in the catalog matches “{term}”. Check the spelling, or try the set name.
        </p>
      ) : (
        <ul id={`${id}-list`} role="listbox" aria-label="Matching prints" className="mt-2">
          {results.map((card, i) => {
            const entry = entryFor(card, isOnePiece);
            const price = getCardPrice(card);
            return (
              <li
                key={card.id}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === active}
                className={cn(
                  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-rule',
                  i === active && 'bg-surface-hover'
                )}
                onMouseEnter={() => setActive(i)}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  className="grid min-w-0 grid-cols-[2.25rem_minmax(0,1fr)] items-center gap-3 py-2 text-left"
                  onClick={() => onChoose(card)}
                >
                  <PlateArt card={card} title={entry.title} size="small" compact />
                  <span className="min-w-0">
                    <span className="block truncate font-display text-[17px] font-medium leading-tight">
                      {entry.title}
                    </span>
                    <span className="block truncate text-meta text-ink-muted">
                      {[entry.setName, entry.number, isOnePiece ? entry.finish : card.rarity]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
                <span className="flex items-center gap-3">
                  <Price value={price > 0 ? price : null} size="sm" />
                  <Link
                    to={researchPath(card.id)}
                    className="text-[12.5px] text-accent hover:underline"
                    aria-label={`Open research for ${entry.title}`}
                  >
                    Research
                  </Link>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ───────────────────────── The featured plate ───────────────────────── */

function Featured({
  id,
  seed,
  origin,
  isToday,
  shelfIndex,
  shelfSize,
  now,
  plateRef,
  onCard,
  onSettled,
  onStep,
  onReset,
}: {
  id: string;
  seed: AnyCard | undefined;
  origin: Origin;
  isToday: boolean;
  shelfIndex: number;
  shelfSize: number;
  now: Date;
  plateRef: React.RefObject<HTMLElement>;
  onCard: (card: AnyCard) => void;
  onSettled: (id: string) => void;
  onStep: (dir: 1 | -1) => void;
  onReset?: () => void;
}) {
  const print = usePrint(id, { seed, now });
  const { card } = print;
  useEffect(() => {
    if (card) onCard(card);
  }, [card, onCard]);
  const settled =
    print.cardStatus === 'missing' ||
    (print.cardStatus === 'ready' && print.historyStatus === 'ready');
  useEffect(() => {
    if (settled) onSettled(id);
  }, [settled, id, onSettled]);

  const facts = useMemo(() => seriesFacts(print.history), [print.history]);
  const finish = print.finishes.find((f) => f.key === print.finish);
  const quote = resolveQuote({
    history: print.history,
    finishMarket: finish?.market ?? null,
    catalogPrice: card?.marketPrice ?? null,
    finishLabel: finish?.label ?? 'Normal',
    isOnePiece: print.isOP,
    now,
  });
  const entry = card ? entryFor(card, print.isOP, finish?.label) : null;
  const swipe = useRef<{ x: number; y: number } | null>(null);

  const label =
    shelfIndex >= 0
      ? `Plate ${toRoman(shelfIndex + 1)}`
      : origin === 'market'
        ? 'From the market pages'
        : 'Your plate';

  const record =
    facts.points.length > 1 && facts.first
      ? `its price has been observed on ${facts.points.length} days since ${shortDate(facts.first.t, true)}`
      : print.historyStatus === 'ready'
        ? facts.points.length === 1
          ? 'it has a single observed price on file'
          : 'no observed prices are on file for it yet'
        : null;
  const why =
    origin === 'search'
      ? 'You chose this print from search. It stays on the plate, on this device, until you choose another.'
      : origin === 'market'
        ? 'You pulled this print up from the market pages below.'
        : isToday
          ? `Today’s plate. The shelf turns one reference print a day${record ? `; ${record}` : ''}.`
          : `From the reference shelf, plate ${toRoman(shelfIndex + 1)} of ${toRoman(shelfSize)}${record ? `; ${record}` : ''}.`;

  return (
    <section
      ref={plateRef}
      aria-label="Featured print"
      data-plate-state={settled ? 'ready' : 'loading'}
      className="scroll-mt-28 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:border-l xl:border-rule xl:pl-14"
    >
      <div className="grid grid-cols-[minmax(0,40%)_minmax(0,1fr)] gap-x-4 gap-y-4 sm:grid-cols-[minmax(0,45%)_minmax(0,1fr)] sm:gap-x-8 xl:grid-cols-[minmax(0,5fr)_minmax(0,4fr)]">
        <figure
          className="m-0 touch-pan-y self-start border border-rule bg-surface-raised p-2 sm:row-span-2 sm:max-w-[22rem] sm:p-5"
          onPointerDown={(e) => {
            swipe.current = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null;
          }}
          onPointerUp={(e) => {
            const start = swipe.current;
            swipe.current = null;
            if (!start) return;
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (Math.abs(dx) > 44 && Math.abs(dx) > Math.abs(dy) * 1.5) onStep(dx < 0 ? 1 : -1);
          }}
        >
          {card ? (
            <PlateArt card={card} title={entry?.title} priority />
          ) : print.cardStatus === 'missing' ? (
            <PlateArt card={{ id, name: 'Print not found', number: null }} broken />
          ) : (
            <div className="skeleton aspect-[63/88] w-full rounded" aria-hidden />
          )}
        </figure>

        <div className="flex min-w-0 flex-col">
          <p className="font-display text-[14px] italic text-ink-muted sm:text-[15px]">{label}</p>
          {card && entry ? (
            <>
              <h2 className="mt-0.5 line-clamp-4 font-display text-[22px] font-medium leading-[1.1] tracking-[-0.01em] [overflow-wrap:anywhere] sm:mt-1 sm:text-[32px]">
                {entry.title}
              </h2>
              <EntryLine parts={entry.line} className="mt-1.5 text-[12.5px] sm:text-[13.5px]" />
            </>
          ) : print.cardStatus === 'missing' ? (
            <p className="mt-1 text-[14px] text-ink-secondary">
              This print could not be loaded from the catalog. Search for it, or turn to another
              plate.
            </p>
          ) : (
            <div className="skeleton mt-2 h-8 w-3/4 rounded" aria-hidden />
          )}

          <div className="mt-4 sm:mt-7">
            <PriceFigure
              cents={quote.value != null ? toCents(quote.value) : null}
              loading={!card || (print.historyStatus === 'loading' && quote.value == null)}
              className="text-[30px] leading-none sm:text-[42px]"
            />
            <div className="mt-2 w-10 border-t border-rule-strong" aria-hidden />
            {quote.value != null ? (
              <Basis
                className="mt-1.5"
                kind={quote.kind}
                source={
                  print.isOP && quote.asOf && facts.last?.source
                    ? sourceLabel(facts.last.source)
                    : quote.source
                }
                detail={quote.detail}
                // A bare day is read as UTC midnight; noon keeps it on its own calendar day.
                asOf={quote.asOf ? `${quote.asOf.split('T')[0]}T12:00:00` : null}
                stale={quote.stale}
              />
            ) : card && print.historyStatus === 'ready' ? (
              <p className="mt-1.5 text-meta text-ink-muted">
                No market price is on file for this print. Nothing is assumed in its place.
              </p>
            ) : null}
          </div>

          <div className="mt-4 sm:mt-6">
            {facts.points.length > 0 ? (
              <>
                <StepLine
                  facts={facts}
                  height={44}
                  label={`Observed price of ${entry?.title ?? 'this print'}`}
                  className="max-w-[17rem]"
                />
                <p className="mt-2 text-meta text-ink-muted">
                  {facts.flat && facts.low ? (
                    <>
                      Unchanged at {money(facts.low.cents)} across {facts.points.length}{' '}
                      observations.
                    </>
                  ) : facts.points.length > 1 && facts.low && facts.high ? (
                    <>
                      Observed {money(facts.low.cents)} to {money(facts.high.cents)}.{' '}
                      <Delta
                        pct={facts.changePct}
                        period={`since ${shortDate(facts.first?.t ?? 0)}`}
                      />
                    </>
                  ) : (
                    <>
                      One observation, on {shortDate(facts.last?.t ?? 0, true)}. No line to draw
                      yet.
                    </>
                  )}
                </p>
              </>
            ) : print.historyStatus === 'loading' ? (
              <p className="text-meta text-ink-muted">Reading the observed prices…</p>
            ) : card ? (
              <p className="text-meta text-ink-muted">No observed price history on file.</p>
            ) : null}
          </div>
        </div>

        <div className="col-span-2 sm:col-span-1 sm:col-start-2 sm:self-end">
          <p className="max-w-[46ch] font-display text-[15px] italic leading-snug text-ink-secondary sm:text-[16px]">
            {why}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3">
            <Link to={researchPath(id)} className="btn-primary h-10 px-4">
              Open research <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
            <div className="flex items-center gap-1 text-[13px] text-ink-secondary">
              <button
                type="button"
                className="btn-icon h-10 w-10"
                onClick={() => onStep(-1)}
                aria-label="Previous plate on the shelf"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden />
              </button>
              <span className="min-w-[4.5ch] text-center font-mono text-[12.5px] tabular-nums">
                {shelfIndex >= 0 ? `${shelfIndex + 1} / ${shelfSize}` : 'shelf'}
              </span>
              <button
                type="button"
                className="btn-icon h-10 w-10"
                onClick={() => onStep(1)}
                aria-label="Next plate on the shelf"
              >
                <ArrowRight className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {onReset ? (
              <button
                type="button"
                onClick={onReset}
                className="text-[13px] text-accent hover:underline"
              >
                Back to today’s plate
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ───────────────────────── The shelf index ───────────────────────── */

function Shelf({
  ids,
  todayId,
  featuredId,
  known,
  isOnePiece,
  load,
  onCard,
  onPick,
}: {
  ids: string[];
  todayId: string;
  featuredId: string;
  known: Record<string, AnyCard>;
  isOnePiece: boolean;
  load: boolean;
  onCard: (card: AnyCard) => void;
  onPick: (id: string) => void;
}) {
  return (
    <section aria-labelledby="shelf-h" className="xl:col-start-1 xl:row-start-2 xl:self-end">
      <h2 id="shelf-h" className="border-b border-rule-strong pb-1.5 text-h3">
        On the shelf
      </h2>
      <ol>
        {ids.map((id, i) => (
          <ShelfRow
            key={id}
            id={id}
            index={i}
            card={known[id]}
            // The featured print is loaded by the plate itself; do not ask twice.
            load={load && id !== featuredId}
            today={id === todayId}
            current={id === featuredId}
            isOnePiece={isOnePiece}
            onCard={onCard}
            onPick={onPick}
          />
        ))}
      </ol>
    </section>
  );
}

function ShelfRow({
  id,
  index,
  card: knownCard,
  load,
  today,
  current,
  isOnePiece,
  onCard,
  onPick,
}: {
  id: string;
  index: number;
  card: AnyCard | undefined;
  load: boolean;
  today: boolean;
  current: boolean;
  isOnePiece: boolean;
  onCard: (card: AnyCard) => void;
  onPick: (id: string) => void;
}) {
  const fetched = usePrint(load && !knownCard ? id : null, { history: false });
  const card = knownCard ?? fetched.card;
  useEffect(() => {
    if (fetched.card) onCard(fetched.card);
  }, [fetched.card, onCard]);
  const entry = card ? entryFor(card, isOnePiece) : null;
  const price = card ? getCardPrice(card) : 0;
  const missing = !card && load && fetched.cardStatus === 'missing';

  return (
    <li className="border-b border-rule">
      <button
        type="button"
        onClick={() => onPick(id)}
        aria-current={current ? 'true' : undefined}
        disabled={missing}
        className={cn(
          'grid w-full grid-cols-[1.75rem_2rem_minmax(0,1fr)_auto] items-center gap-3 py-2 text-left hover:bg-surface-hover disabled:cursor-default disabled:hover:bg-transparent',
          current && 'bg-surface-hover'
        )}
      >
        <span
          className={cn(
            'pl-1 font-display text-[15px] italic',
            current ? 'text-accent' : 'text-ink-muted'
          )}
        >
          {toRoman(index + 1)}
        </span>
        {card ? (
          <PlateArt card={card} title={entry?.title} size="small" compact />
        ) : (
          <span className="aspect-[63/88] w-full rounded-sm bg-surface-inset" aria-hidden />
        )}
        <span className="min-w-0">
          {card && entry ? (
            <>
              <span className="block truncate font-display text-[16.5px] font-medium leading-tight">
                {entry.title}
              </span>
              <span className="block truncate text-meta text-ink-muted">
                {[
                  entry.setName,
                  entry.number ? (isOnePiece ? entry.number : `No. ${entry.number}`) : null,
                  today ? 'today' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </>
          ) : missing ? (
            <span className="text-meta text-ink-muted">This print did not load.</span>
          ) : (
            <span className="skeleton block h-4 w-2/3 rounded" aria-hidden />
          )}
        </span>
        <span className="pr-1">
          {card ? <Price value={price > 0 ? price : null} size="sm" /> : null}
        </span>
      </button>
    </li>
  );
}

/* ───────────────────────── The market spread ───────────────────────── */

const MIN_PRICE = 2;
const LIST = 5;
const MOVER_LIMIT = 50;

const FAILURE: Record<string, string> = {
  offline: 'The price service could not be reached',
  rate_limited: 'The price service asked us to wait',
  timeout: 'The price service took too long to answer',
  server: 'The price service returned an error',
};

function MarketSpread({
  enabled,
  game,
  isOnePiece,
  exploreSet,
  onFeature,
}: {
  /** False until the plate has its data: the market query never competes with it. */
  enabled: boolean;
  game: GameType;
  isOnePiece: boolean;
  exploreSet: { id: string; name: string } | null;
  onFeature: (card: AnyCard) => void;
}) {
  // A week first; when the week has nothing, the month, and the page says which it is.
  const week = useMarketMovers({ game, basis: 'raw', days: 7, limit: MOVER_LIMIT }, { enabled });
  const weekData = week.result?.data ?? null;
  const weekEmpty =
    !week.loading &&
    !week.result?.failure &&
    weekData != null &&
    weekData.gainers.length + weekData.losers.length === 0;
  const month = useMarketMovers(
    { game, basis: 'raw', days: 30, limit: MOVER_LIMIT },
    { enabled: enabled && weekEmpty }
  );
  const monthData = month.result?.data ?? null;
  const useMonth = weekEmpty && monthData != null && monthData.gainers.length > 0;
  const state = useMonth ? month : week;
  const data = useMonth ? monthData : weekData;
  const pending = week.loading || (weekEmpty && month.loading);
  const failure = state.result?.failure ?? null;

  const { risers, fallers, lead } = useMemo(() => {
    const clean = (list: TopMoverEntry[], sign: 1 | -1) => {
      const seen = new Set<string>();
      return list
        .filter((e) => {
          const key = moverKey(e);
          if (seen.has(key)) return false;
          seen.add(key);
          return (
            e.currentPrice >= MIN_PRICE &&
            e.previousPrice > 0 &&
            Number.isFinite(e.changePercent) &&
            Math.sign(e.changePercent) === sign
          );
        })
        .sort((a, b) => sign * (b.changePercent - a.changePercent));
    };
    const up = clean(data?.gainers ?? [], 1);
    const down = clean(data?.losers ?? [], -1);
    // The one move worth a plate: the largest in dollars, not a $3 card doubling.
    const dollars = (e: TopMoverEntry) =>
      Math.abs(toCents(e.currentPrice) - toCents(e.previousPrice));
    const best = [...up, ...down]
      .filter((e) => e.imageSmall || e.imageLarge)
      .sort((a, b) => dollars(b) - dollars(a))[0];
    return {
      lead: best ?? null,
      risers: up.filter((e) => e !== best).slice(0, LIST),
      fallers: down.filter((e) => e !== best).slice(0, LIST),
    };
  }, [data]);

  // The window the server actually compared, which is not always the one asked for.
  const market = data?.market;
  const elapsed = market?.window.elapsedDays ?? data?.days ?? (useMonth ? 30 : 7);
  const period = `${elapsed} day${elapsed === 1 ? '' : 's'}`;
  const from = market?.window.baselineDate ?? null;
  const to = data?.date ?? null;
  const age = market?.freshness.state === 'stale' ? market.freshness.ageDays : null;
  const basisLabel =
    data?.basis?.label ?? (isOnePiece ? 'Raw market price' : 'Raw Near Mint price');
  const hasMoves = Boolean(lead) || risers.length + fallers.length > 0;

  const explore = exploreSet ? (
    <Link to={`/sets/${encodeURIComponent(exploreSet.id)}`} className="text-accent hover:underline">
      Explore {exploreSet.name}
    </Link>
  ) : (
    <Link to="/sets" className="text-accent hover:underline">
      Explore the sets
    </Link>
  );

  return (
    <section
      aria-labelledby="market-h"
      data-market-state={pending ? 'loading' : 'ready'}
      className="mt-12 border-t-2 border-rule-strong pt-5 lg:mt-16"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="market-h" className="font-display text-h1">
          In the market
        </h2>
        {hasMoves ? (
          <p className="text-meta text-ink-muted">
            {basisLabel}, cards over ${MIN_PRICE}, {period}
            {from && to ? ` from ${shortDate(from)} to ${shortDate(to, true)}` : ''}
            {useMonth ? '. Nothing moved in the 7-day window' : ''}.
            {age != null ? (
              <span className="font-medium text-warn">
                {' '}
                The latest market snapshot is {age} day{age === 1 ? '' : 's'} old.
              </span>
            ) : null}
          </p>
        ) : null}
      </div>

      {hasMoves ? (
        <>
          {failure ? (
            <p className="mt-2 text-meta text-warn" role="status">
              {FAILURE[failure.kind] ?? FAILURE.server}, so this is the last copy received.{' '}
              <button type="button" className="text-accent hover:underline" onClick={state.retry}>
                Try again
              </button>
            </p>
          ) : null}
          <div className="mt-5 grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            {lead ? <LeadMove entry={lead} period={period} onFeature={onFeature} /> : <div />}
            <div className="grid gap-x-10 gap-y-7 sm:grid-cols-2">
              <MoverList
                title="Risers"
                entries={risers}
                period={period}
                leadTaken={Boolean(lead && lead.changePercent > 0)}
              />
              <MoverList
                title="Fallers"
                entries={fallers}
                period={period}
                leadTaken={Boolean(lead && lead.changePercent < 0)}
              />
            </div>
          </div>
        </>
      ) : pending ? (
        <div className="mt-4" aria-busy="true">
          <p className="max-w-[62ch] text-[14px] text-ink-secondary">
            {state.slow
              ? 'The market pages are taking longer than usual to arrive.'
              : 'The market pages are still being read.'}{' '}
            Search and the plate above do not wait for them; {explore} in the meantime.
          </p>
          <div className="mt-4 space-y-3" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="border-b border-rule pb-3">
                <div className="skeleton h-3.5 rounded" style={{ width: `${46 - i * 9}%` }} />
              </div>
            ))}
          </div>
        </div>
      ) : failure ? (
        <p className="mt-4 max-w-[62ch] text-[14px] text-ink-secondary" role="status">
          {FAILURE[failure.kind] ?? FAILURE.server}, so there is no market spread to print. Search
          and the plate above are unaffected.{' '}
          <button type="button" className="text-accent hover:underline" onClick={state.retry}>
            Try again
          </button>
          , or {explore}.
        </p>
      ) : (
        <p className="mt-4 max-w-[62ch] text-[14px] text-ink-secondary">
          No {isOnePiece ? 'One Piece' : 'Pokémon'} moves over ${MIN_PRICE} were recorded in the
          latest snapshot, for the week or the month. Prices on individual prints are unaffected;{' '}
          {explore}.
        </p>
      )}
    </section>
  );
}

function moverEntry(entry: TopMoverEntry): string {
  const finish = formatVariantLabel(entry.subTypeName);
  return [
    entry.setName || entry.groupName,
    entry.cardNumber ? `No. ${entry.cardNumber}` : null,
    finish && finish.toLowerCase() !== 'normal' ? finish : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function LeadMove({
  entry,
  period,
  onFeature,
}: {
  entry: TopMoverEntry;
  period: string;
  onFeature: (card: AnyCard) => void;
}) {
  const card = useMemo(() => moverToCard(entry), [entry]);
  const change = toCents(entry.currentPrice) - toCents(entry.previousPrice);
  return (
    <article className="grid grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] gap-x-5 sm:grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] sm:gap-x-7">
      <PlateArt card={card} size="small" />
      <div className="min-w-0">
        <p className="font-display text-[14px] italic text-ink-muted">
          The largest move in dollars
        </p>
        <h3 className="mt-0.5 line-clamp-3 font-display text-[22px] font-medium leading-[1.12] [overflow-wrap:anywhere] sm:text-[24px]">
          {entry.productName}
        </h3>
        <p className="mt-1 text-meta text-ink-muted">{moverEntry(entry)}</p>
        <p className="mt-4 flex flex-wrap items-baseline gap-x-2 font-mono text-[20px] font-medium tabular-nums leading-tight tracking-[-0.02em] sm:text-[26px]">
          <span className="text-ink-muted">{money(toCents(entry.previousPrice))}</span>
          <span className="text-ink-muted" aria-hidden>
            →
          </span>
          <span className="sr-only"> to </span>
          <span>{money(toCents(entry.currentPrice))}</span>
        </p>
        <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2 text-meta text-ink-muted">
          <Delta pct={entry.changePercent} amount={change / 100} size="md" />
          <span>over {period}</span>
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          {entry.cardId ? (
            <Link to={researchPath(entry.cardId)} className="text-accent hover:underline">
              Open research
            </Link>
          ) : null}
          {entry.cardId ? (
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => onFeature(card)}
            >
              Set it on the plate
            </button>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function MoverList({
  title,
  entries,
  period,
  leadTaken,
}: {
  title: string;
  entries: TopMoverEntry[];
  period: string;
  /** The lead move above came out of this list. */
  leadTaken: boolean;
}) {
  return (
    <div>
      <h3 className="border-b border-rule-strong pb-1.5 text-h3">{title}</h3>
      {entries.length === 0 ? (
        <p className="py-2 text-meta text-ink-muted">
          No {leadTaken ? 'other ' : ''}
          {title.toLowerCase()} over ${MIN_PRICE} in {period}.
        </p>
      ) : (
        <ol>
          {entries.map((e) => {
            const body = (
              <>
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-medium">{e.productName}</span>
                  <span className="block truncate text-meta text-ink-muted">{moverEntry(e)}</span>
                </span>
                <span className="text-right">
                  <Price value={e.currentPrice} size="sm" className="block" />
                  <Delta pct={e.changePercent} />
                </span>
              </>
            );
            const row = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-2';
            return (
              <li key={moverKey(e)} className="border-b border-rule">
                {e.cardId ? (
                  <Link to={researchPath(e.cardId)} className={cn(row, 'hover:bg-surface-hover')}>
                    {body}
                  </Link>
                ) : (
                  <div className={row}>{body}</div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
