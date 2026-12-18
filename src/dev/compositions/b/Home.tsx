import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowUpRight, Camera, Search } from 'lucide-react';
import { useGame, type GameType } from '../../../contexts/GameContext';
import { Delta, Price } from '../../../components/exchange/Price';
import { moverKey, moverSubtitle, moverToCard } from '../../../utils/topMovers';
import { cn } from '@/lib/utils';
import { axisMoney, money, shortDate, toCents, type Mark } from './counter';
import {
  composeCardPath,
  moverDiffCents,
  moverFinish,
  printCode,
  printLine,
  useCardSearch,
  useCounter,
  useMovers,
  useRecentSets,
  type AnyCard,
  type CounterData,
  type MoversView,
  type TopMoverEntry,
} from './data';
import { buildReading, useEntry, type Entry, type Reading } from './reading';
import { ConditionPicker, Mat, MoneyField, PrintArt, PrintStrip, RangeScale, Trace } from './parts';

/** The worked example for each game: a real print with a long observed history. */
const EXAMPLE: Record<GameType, string> = { pokemon: 'swsh7-215', onepiece: 'OP05-119_p1' };
const STARTERS: Record<GameType, string[]> = {
  pokemon: ['Umbreon VMAX', 'Charizard', 'Lugia V', 'Pikachu'],
  onepiece: ['OP05-119', 'Shanks', 'Roronoa Zoro', 'Nami'],
};

interface Feature {
  id: string;
  /** The search that put it on the counter; null for the house example. */
  query: string | null;
  /** The finish it was picked in, when the pick named one (a mover is priced in one finish). */
  finish?: string | null;
}

type Put = (card: AnyCard, query: string, finish?: string | null) => void;

const featureKey = (game: GameType) => `tcg.compose.b.feature.${game}`;

function readFeature(game: GameType): Feature {
  try {
    const raw = window.localStorage.getItem(featureKey(game));
    const saved = raw ? (JSON.parse(raw) as Partial<Feature>) : null;
    if (saved?.id)
      return { id: saved.id, query: saved.query ?? null, finish: saved.finish ?? null };
  } catch {
    /* storage unavailable: fall through to the example */
  }
  return { id: EXAMPLE[game], query: null };
}

/** The print on the counter, per game. It survives a refresh until the collector changes it. */
function useFeature(game: GameType) {
  const [state, setState] = useState(() => ({ game, feature: readFeature(game) }));
  const feature = state.game === game ? state.feature : readFeature(game);
  if (state.game !== game) setState({ game, feature });
  const set = (next: Feature | null) => {
    try {
      if (next) window.localStorage.setItem(featureKey(game), JSON.stringify(next));
      else window.localStorage.removeItem(featureKey(game));
    } catch {
      /* storage unavailable */
    }
    setState({ game, feature: next ?? { id: EXAMPLE[game], query: null } });
  };
  return [feature, set] as const;
}

/**
 * Home as the dealer counter. The question is the headline, the search is the
 * one bar, and the answer is already worked on a real print: its basis, its
 * observed range on a rule, and a field for the price on the sticky note.
 */
export default function Home() {
  const { game } = useGame();
  const [feature, setFeature] = useFeature(game);
  const data = useCounter(feature.id, feature.finish);
  const [entry, setEntry] = useEntry(data.card?.id ?? null);
  const counterRef = useRef<HTMLDivElement | null>(null);
  const settled = data.seriesStatus === 'ready';
  const ready = data.status !== 'loading' && settled;
  const reading = useMemo(
    () =>
      buildReading({ series: data.series, windowDays: null, quote: data.quote, entry, settled }),
    [data.series, data.quote, entry, settled]
  );

  const put: Put = (card, query, finish = null) => {
    setFeature({ id: card.id, query, finish });
    if (window.matchMedia('(max-width: 1023px)').matches) {
      window.requestAnimationFrame(() =>
        counterRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      );
    }
  };
  const note = data.card ? (
    <Note entry={entry} setEntry={setEntry} invalid={reading.askInvalid} />
  ) : null;

  return (
    <div
      data-b-root
      data-ready={ready}
      className="mx-auto w-full max-w-[1360px] px-4 pb-28 pt-5 sm:px-6 md:pb-16 lg:px-10 lg:pt-10"
    >
      <div className="grid gap-x-12 gap-y-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:grid-rows-[auto_1fr]">
        <section aria-labelledby="b-q" className="lg:col-start-1 lg:row-start-1">
          <h1
            id="b-q"
            className="font-display text-[clamp(2.375rem,5.4vw,4.75rem)] font-medium leading-[0.98] tracking-[-0.022em]"
          >
            What is this card worth?
          </h1>
          <Lookup game={game} onPut={put} />
        </section>

        <div ref={counterRef} className="scroll-mt-20 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <Counter
            data={data}
            feature={feature}
            reading={reading}
            note={note}
            onReset={
              feature.query != null || feature.id !== EXAMPLE[game] ? () => setFeature(null) : null
            }
          />
        </div>

        {/* On a desk the sibling prints sit under the question, level with the foot of the counter. */}
        <Siblings
          data={data}
          basisCents={reading.basisCents}
          onPut={put}
          className="lg:col-start-1 lg:row-start-2 lg:self-end"
        />
      </div>

      <MarketSpread
        game={game}
        // The tally is the slowest request on the page, so it starts only once the counter has its answer.
        enabled={ready}
        onPut={put}
      />
    </div>
  );
}

/**
 * The price on the sticky note and the condition of the copy: the two things a
 * buyer brings to the counter. Everything else on the page is already there.
 */
function Note({
  entry,
  setEntry,
  invalid,
}: {
  entry: Entry;
  setEntry: (patch: Partial<Entry>) => void;
  invalid: boolean;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,7fr)] items-start gap-x-3 border-t-2 border-gold bg-surface-raised px-3 pb-3 pt-2.5">
      <MoneyField
        label="Seller’s price"
        value={entry.ask}
        onChange={(ask) => setEntry({ ask })}
        invalid={invalid}
        hint={invalid ? 'Dollars and cents, like 1900 or 1,900.50' : undefined}
      />
      <ConditionPicker
        label="Condition"
        value={entry.condition}
        onChange={(condition) => setEntry({ condition })}
      />
    </div>
  );
}

/** The other prints a collector would confuse this one with. Picking one swaps it onto the counter. */
function Siblings({
  data,
  basisCents,
  onPut,
  className,
}: {
  data: CounterData;
  basisCents: number | null;
  onPut: Put;
  className?: string;
}) {
  const { card, isOP, prints } = data;
  if (!card || data.printsStatus === 'loading' || prints.length < 2) return null;
  const shown = prints.slice(0, SIBLING_LIMIT);
  // The print on the counter is always among those shown.
  if (!shown.some((p) => p.id === card.id)) shown[shown.length - 1] = card;
  return (
    <section aria-labelledby="b-sib" className={cn('min-w-0', className)}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-rule pb-1.5">
        <h2 id="b-sib" className="text-h3">
          {isOP ? `Prints that share ${card.number}` : `Prints of ${card.name}`}
        </h2>
        <p className="text-meta text-ink-muted">
          {isOP
            ? `${prints.length} on file`
            : `${prints.length} in ${card.set?.name ?? 'this set'}`}
          {prints.length > shown.length ? (
            <>
              {' · '}
              <Link to={composeCardPath(card.id)} className="text-accent hover:underline">
                all {prints.length} in research
              </Link>
            </>
          ) : null}
        </p>
      </div>
      <PrintStrip
        className="mt-2"
        prints={shown}
        currentId={card.id}
        isOP={isOP}
        currentCents={basisCents}
        onPick={(p) => onPut(p, isOP ? p.number : p.name)}
      />
    </section>
  );
}

const SIBLING_LIMIT = 4;

/* ───────────────────────────── Search and Scan ───────────────────────────── */

function Lookup({ game, onPut }: { game: GameType; onPut: Put }) {
  const isOP = game === 'onepiece';
  const navigate = useNavigate();
  const listId = useId();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const search = useCardSearch(q, isOP);
  const term = q.trim();
  const choose = (card: AnyCard) => {
    onPut(card, term);
    setQ('');
  };

  return (
    <div className="mt-5 lg:mt-7">
      <div className="relative">
        <label htmlFor={`${listId}-in`} className="sr-only">
          Search for a card by name, number or set
        </label>
        <Search
          aria-hidden
          className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-muted"
        />
        <input
          id={`${listId}-in`}
          role="combobox"
          aria-expanded={search.results.length > 0}
          aria-controls={listId}
          aria-activedescendant={search.results[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          enterKeyHint="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            const last = search.results.length - 1;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(last, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === 'Enter' && search.results[active]) {
              e.preventDefault();
              if (e.metaKey || e.ctrlKey) navigate(composeCardPath(search.results[active].id));
              else choose(search.results[active]);
            } else if (e.key === 'Escape') {
              setQ('');
            }
          }}
          placeholder={isOP ? 'Name or number, like OP05-119' : 'Name, set or number'}
          className="h-14 w-full rounded-md border border-ink-secondary bg-surface-raised pl-11 pr-[6.5rem] text-[17px] text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]"
        />
        <Link
          to="/scanner"
          className="absolute right-1.5 top-1.5 inline-flex h-11 items-center gap-2 rounded-[5px] border-l border-rule-strong px-3 text-[14px] font-medium text-ink-primary hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Camera className="h-[18px] w-[18px]" aria-hidden />
          Scan
        </Link>
      </div>

      <p className="sr-only" aria-live="polite">
        {search.status === 'loading'
          ? 'Searching'
          : search.status === 'ready'
            ? `${search.results.length} results`
            : ''}
      </p>

      {term.length < 2 ? (
        <p className="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1 text-[13px] text-ink-muted">
          <span className="mr-1">Try</span>
          {STARTERS[game].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setQ(s)}
              className="inline-flex h-8 items-center rounded px-1.5 text-ink-secondary underline decoration-rule-strong underline-offset-4 hover:text-ink-primary hover:decoration-ink-muted"
            >
              {s}
            </button>
          ))}
        </p>
      ) : search.status === 'error' ? (
        <p className="mt-3 text-[13px] text-loss">
          Search did not answer. The print on the counter still works; try again in a moment.
        </p>
      ) : search.status === 'loading' && search.results.length === 0 ? (
        <p className="mt-3 text-[13px] text-ink-muted">Searching the catalog for “{term}”.</p>
      ) : search.results.length === 0 ? (
        <p className="mt-3 text-[13px] text-ink-muted">
          Nothing matches “{term}”. Try the name alone, or the number printed on the card.
        </p>
      ) : (
        <ul
          id={listId}
          role="listbox"
          aria-label="Matching prints"
          className="mt-2 border-t border-rule-strong"
        >
          {search.results.map((card, i) => {
            const cents = toCents(card.marketPrice);
            return (
              <li
                key={card.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={cn(
                  'grid grid-cols-[2.25rem_minmax(0,1fr)_auto_2.75rem] items-center gap-x-3 border-b border-rule',
                  i === active && 'bg-surface-hover'
                )}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setActive(i)}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => choose(card)}
                  className="col-span-3 grid grid-cols-subgrid items-center py-1.5 pl-1 text-left"
                >
                  <PrintArt card={card} isOP={isOP} size="small" className="shadow-none" />
                  <span className="min-w-0">
                    <span className="block truncate text-[14.5px] font-medium text-ink-primary">
                      {card.name}
                    </span>
                    <span className="block truncate text-[12px] text-ink-muted">
                      {printLine(card, isOP)}
                    </span>
                  </span>
                  <span className="font-mono text-[13px] tabular-nums text-ink-primary">
                    {cents != null ? (
                      money(cents)
                    ) : (
                      <span className="text-ink-muted">No price</span>
                    )}
                  </span>
                </button>
                <Link
                  to={composeCardPath(card.id)}
                  tabIndex={-1}
                  aria-label={`Open research for ${card.name}, ${printCode(card, isOP)}`}
                  className="flex h-11 w-11 items-center justify-center text-ink-muted hover:text-accent"
                >
                  <ArrowUpRight className="h-4 w-4" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {term.length >= 2 && search.results.length > 0 ? (
        <p className="mt-2 text-[12px] text-ink-muted">
          Pick a print to put it on the counter. The arrow opens its research page.
        </p>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── The worked example ───────────────────────────── */

function Counter({
  data,
  feature,
  reading,
  note,
  onReset,
}: {
  data: CounterData;
  feature: Feature;
  reading: Reading;
  /** The seller's note, shown here below the desktop breakpoint. */
  note: ReactNode;
  onReset: (() => void) | null;
}) {
  const { card, isOP, quote } = data;
  const finish = data.finishes.find((f) => f.key === data.finish);
  const stats = reading.stats;
  const settled = data.seriesStatus === 'ready';

  if (data.status === 'missing') {
    return (
      <div className="border-y border-rule-strong py-6">
        <p className="font-display text-[22px] leading-tight">
          That print is no longer in the catalog
        </p>
        <p className="mt-1 text-[13.5px] text-ink-secondary">
          Nothing is filed under <span className="font-mono">{feature.id}</span>. Search for
          another, or put the example back.
        </p>
        {onReset ? (
          <button type="button" className="btn-secondary mt-4" onClick={onReset}>
            Put the example back
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <article aria-label="The print on the counter" className="border-t-2 border-ink-primary">
      <div className="flex">
        <Mat width="clamp(112px, 15vw, 214px)" className="shrink-0">
          {card ? (
            <Link
              to={composeCardPath(card.id)}
              aria-label={`Open research for ${card.name}`}
              className="block"
            >
              <PrintArt card={card} isOP={isOP} priority />
            </Link>
          ) : (
            <div
              className="card-art skeleton aspect-[63/88] w-full"
              aria-label="Loading the print"
            />
          )}
        </Mat>
        <div className="min-w-0 flex-1 py-3 pl-3 sm:pl-6 lg:py-5">
          {card ? (
            <>
              <h2 className="line-clamp-3 font-display text-[clamp(1.25rem,2.3vw,2rem)] font-medium leading-[1.08] tracking-[-0.01em] [overflow-wrap:anywhere]">
                {card.name}
              </h2>
              <p className="mt-1.5 text-[12.5px] leading-snug text-ink-secondary sm:text-[13.5px]">
                {printLine(card, isOP, finish?.label)}
              </p>
              <div className="mt-3">
                {settled ? (
                  <Price
                    value={quote.value}
                    size="xl"
                    unavailableLabel="No price on file"
                    className="max-sm:text-[28px]"
                  />
                ) : (
                  <span
                    className="skeleton block h-9 w-32 rounded"
                    aria-label="Loading the price"
                  />
                )}
                <p className="mt-1 text-[12px] leading-snug text-ink-muted">
                  {!settled
                    ? 'Reading the basis'
                    : reading.basisCents != null
                      ? [
                          quote.kind,
                          quote.source,
                          quote.detail,
                          quote.asOf ? shortDate(quote.asOf) : 'undated',
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : 'Unknown, not $0: no market price is on file for this print.'}
                </p>
              </div>
              <div className="mt-4 hidden max-w-[440px] lg:block">{note}</div>
            </>
          ) : (
            <div className="space-y-2" aria-busy="true">
              <span className="skeleton block h-7 w-4/5 rounded" />
              <span className="skeleton block h-4 w-3/5 rounded" />
              <span className="skeleton block h-9 w-32 rounded" />
            </div>
          )}
        </div>
      </div>

      {card ? (
        <div className="border-t border-rule">
          <div className="lg:hidden">{note}</div>
          <div className="mt-3" aria-live="polite">
            <p className="font-display text-[clamp(1.125rem,1.7vw,1.375rem)] font-medium leading-snug">
              {reading.verdict.kind === 'none'
                ? 'Type the price on the sticky note and it lands on this rule.'
                : reading.copy.headline}
            </p>
            {reading.copy.lines.map((line) => (
              <p
                key={line}
                className="mt-1 max-w-[62ch] text-[13.5px] leading-snug text-ink-secondary"
              >
                {line}
              </p>
            ))}
          </div>
          {settled ? (
            <RangeScale
              className="mt-2"
              marks={reading.marks}
              low={stats?.low ?? null}
              high={stats?.high ?? null}
              observedDays={stats?.count ?? 0}
              since={stats?.first.date ?? null}
            />
          ) : (
            <div
              className="mt-2 h-[86px] border-b border-dashed border-rule-strong"
              aria-busy="true"
            />
          )}
          {settled && reading.window.length > 0 ? (
            <Trace
              className="mt-3"
              compact
              height={64}
              title={`Observed prices for ${card.name}`}
              series={reading.window}
              refs={reading.marks.filter((m) => m.tone === 'ask')}
            />
          ) : null}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-rule pt-3">
            <p className="max-w-[52ch] text-[12.5px] leading-snug text-ink-secondary">
              {feature.query != null
                ? `On the counter because you picked it from “${feature.query}”.`
                : stats
                  ? `On the counter as the worked example: ${stats.count} observed days on file since ${shortDate(stats.first.date)}.`
                  : 'On the counter as the worked example.'}{' '}
              {onReset ? (
                <button type="button" onClick={onReset} className="text-accent hover:underline">
                  Put the example back
                </button>
              ) : null}
            </p>
            <Link to={composeCardPath(card.id)} className="btn-primary h-11 px-4">
              Open research
            </Link>
          </div>
        </div>
      ) : null}
    </article>
  );
}

/* ───────────────────────────── Beneath: the market spread ───────────────────────────── */

function SpreadHeader({ title, note }: { title: string; note: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-rule-strong pb-1.5">
      <h2 className="font-display text-[22px] font-medium leading-tight">{title}</h2>
      <p className="text-meta text-ink-muted">{note}</p>
    </div>
  );
}

function MoverRows({ title, rows, onPut }: { title: string; rows: TopMoverEntry[]; onPut: Put }) {
  return (
    <div>
      <h3 className="text-h3">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-meta text-ink-muted">None over the floor in this tally.</p>
      ) : (
        <ul className="mt-1 border-t border-rule">
          {rows.map((e) => {
            const cents = toCents(e.currentPrice);
            return (
              <li key={moverKey(e)} className="border-b border-rule">
                <button
                  type="button"
                  onClick={() => onPut(moverToCard(e), e.productName, moverFinish(e))}
                  className="grid min-h-[44px] w-full grid-cols-[minmax(0,1fr)_auto_4.75rem] items-center gap-x-3 text-left hover:bg-surface-hover"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] text-ink-primary">
                      {e.productName}
                    </span>
                    <span className="block truncate text-[11.5px] text-ink-muted">
                      {moverSubtitle(e)}
                    </span>
                  </span>
                  <span className="font-mono text-[13px] tabular-nums">
                    {cents != null ? money(cents) : 'No price'}
                  </span>
                  <Delta pct={e.changePercent} className="justify-end" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The one move worth a look: the largest dollar change in the tally, with its art and both prices on a rule. */
function LeadMove({ movers, isOP, onPut }: { movers: MoversView; isOP: boolean; onPut: Put }) {
  const lead = movers.lead;
  const marks: Mark[] = useMemo(() => {
    const before = toCents(lead?.previousPrice);
    const now = toCents(lead?.currentPrice);
    if (!lead || before == null || now == null) return [];
    const from = lead.baselineDate ?? movers.baseline;
    const to = lead.asOfDate ?? movers.asOf;
    return [
      {
        key: 'before',
        label: 'Was',
        cents: before,
        tone: 'comp',
        detail: `${money(before)}${from ? ` on ${shortDate(from)}` : ' at the earlier price'}.`,
      },
      {
        key: 'now',
        label: 'Now',
        cents: now,
        tone: 'basis',
        detail: `${money(now)}${to ? ` on ${shortDate(to)}` : ' at the newer price'}.`,
      },
    ];
  }, [lead, movers.baseline, movers.asOf]);
  if (!lead) return <p className="text-meta text-ink-muted">No mover in this tally has artwork.</p>;
  const card = moverToCard(lead);
  const from = lead.baselineDate ?? movers.baseline;
  const to = lead.asOfDate ?? movers.asOf;
  const days = lead.elapsedDays ?? movers.elapsedDays;
  return (
    <div className="flex gap-4">
      <button
        type="button"
        onClick={() => onPut(card, lead.productName, moverFinish(lead))}
        aria-label={`Put ${lead.productName} on the counter`}
        className="w-[104px] shrink-0 self-start"
      >
        <PrintArt card={card} isOP={isOP} size="small" />
      </button>
      <div className="min-w-0 flex-1">
        <p className="font-display text-[20px] font-medium leading-tight">{lead.productName}</p>
        <p className="mt-0.5 text-[12.5px] text-ink-muted">{moverSubtitle(lead)}</p>
        <p className="mt-2 text-[13.5px] leading-snug text-ink-secondary">
          The largest dollar move in the tally:{' '}
          <span className="font-mono tabular-nums text-ink-primary">
            {money(moverDiffCents(lead), { signed: true })}
          </span>{' '}
          <Delta pct={lead.changePercent} />
        </p>
        <RangeScale
          className="mt-1"
          marks={marks}
          low={null}
          high={null}
          observedDays={0}
          since={null}
          note={
            from && to
              ? `Two prices${days != null ? `, ${days} days apart` : ''}: ${shortDate(from)} and ${shortDate(to)}. Not a range.`
              : 'Two prices, not a range.'
          }
        />
      </div>
    </div>
  );
}

/** One meaningful move with its art, then compact risers and fallers. Late or empty is a designed state. */
function MarketSpread({ game, enabled, onPut }: { game: GameType; enabled: boolean; onPut: Put }) {
  const isOP = game === 'onepiece';
  const movers = useMovers(game, enabled);
  const quiet = movers.status !== 'ready' && movers.status !== 'loading';
  const dated = movers.baseline && movers.asOf;
  const title =
    movers.staleDays != null && dated
      ? `The market, ${shortDate(movers.baseline ?? '')} to ${shortDate(movers.asOf ?? '')}`
      : 'The market this week';
  const note = [
    `${movers.basisLabel ?? 'Raw Near Mint market price'}${movers.floorCents != null ? `, ${axisMoney(movers.floorCents)} and up` : ''}`,
    movers.asOf && movers.elapsedDays != null
      ? `${movers.elapsedDays} days to ${shortDate(movers.asOf)}`
      : null,
    movers.staleDays != null
      ? `the newest tally on file, ${movers.staleDays} days behind today`
      : null,
    movers.held ? 'the refresh failed, so this is the last good copy' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <section aria-label={title} className="mt-12 lg:mt-16" data-movers={movers.status}>
      <SpreadHeader title={title} note={note} />
      {movers.status === 'ready' ? (
        <div className="mt-4 grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <LeadMove movers={movers} isOP={isOP} onPut={onPut} />
          <MoverRows title="Risers" rows={movers.risers} onPut={onPut} />
          <MoverRows title="Fallers" rows={movers.fallers} onPut={onPut} />
        </div>
      ) : movers.status === 'loading' ? (
        <div
          className="mt-4 grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]"
          aria-busy="true"
        >
          <p className="text-[13.5px] text-ink-muted">
            Tallying the week’s moves. Search does not wait for this.
          </p>
          {[0, 1].map((col) => (
            <div key={col} className="space-y-2">
              {[0, 1, 2].map((row) => (
                <span key={row} className="skeleton block h-9 rounded" />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-4 grid gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,2fr)]">
          <div>
            <p className="font-display text-[20px] font-medium leading-tight">
              {movers.status === 'late'
                ? 'The week’s movers are late'
                : movers.status === 'down'
                  ? 'The week’s movers did not come back'
                  : 'No movers in this week’s tally'}
            </p>
            <p className="mt-1.5 max-w-[46ch] text-[13.5px] leading-snug text-ink-secondary">
              {movers.status === 'late'
                ? 'The tally is still being built and will appear here when it is done. Search and the counter above do not wait for it.'
                : movers.status === 'down'
                  ? 'The price service did not answer for the tally, so nothing is shown in its place. Search and the counter above do not depend on it.'
                  : 'The tally came back with no risers or fallers over the floor, so nothing is shown in their place. Search and the counter above do not depend on it.'}
            </p>
          </div>
          <RecentSets enabled={quiet && !isOP} isOP={isOP} />
        </div>
      )}
    </section>
  );
}

/** Somewhere to go while the tally is late or empty: the newest sets, or the set index. */
function RecentSets({ enabled, isOP }: { enabled: boolean; isOP: boolean }) {
  const sets = useRecentSets(enabled);
  return (
    <div>
      <h3 className="text-h3">{isOP ? 'Walk a set instead' : 'Walk a recent set instead'}</h3>
      {sets.length === 0 ? (
        <p className="mt-2 text-meta text-ink-muted">
          <Link to="/sets" className="text-accent hover:underline">
            Open the set index
          </Link>
        </p>
      ) : (
        <ul className="mt-1 border-t border-rule">
          {sets.map((s) => (
            <li key={s.id} className="border-b border-rule">
              <Link
                to={`/sets/${encodeURIComponent(s.id)}`}
                className="grid min-h-[44px] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 hover:bg-surface-hover"
              >
                <span className="truncate text-[14px] text-ink-primary">{s.name}</span>
                <span className="font-mono text-[12px] text-ink-muted">
                  released {shortDate(s.released, true)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
