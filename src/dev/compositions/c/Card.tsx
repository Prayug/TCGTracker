import { useMemo, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { Price } from '../../../components/exchange/Price';
import { StepPriceChart } from '../../../components/exchange/StepPriceChart';
import { cardPath } from '../../../components/exchange/paths';
import { formatCurrency } from '../../../utils/cardDisplay';
import { cn } from '@/lib/utils';
import { formatDay, frameNo, onePieceBaseName, seriesStats, type Sibling } from './model';
import { readingFor, useFamily, useObserved, usePokemonSets, type Reading } from './useFamily';
import { Frame, Move, OneScale, ProofChart, SpineBand, Strip } from './sheet';
import { RangeMarker, Receipt, SellerCheck } from './reading';
import { useMarks } from './marks';

const HOME = '/dev/compose/c/home';

/**
 * Card research as a contact sheet. The selected frame's art and identity
 * stay put on the left; the reading on the right is always for that frame,
 * and the sheet of siblings is the switcher.
 */
export default function Card({ cardId }: { cardId?: string }) {
  const now = useMemo(() => new Date(), []);
  const family = useFamily(cardId);
  const sets = usePokemonSets(!family.isOnePiece);
  const [params, setParams] = useSearchParams();
  const { siblings, anchor } = family;
  const frameKey = params.get('frame');
  const selected = siblings.find((s) => s.key === frameKey) ?? siblings[0] ?? null;
  const { points, loading: seriesLoading } = useObserved(selected);
  const stats = useMemo(() => seriesStats(points), [points]);
  const [marks, setMarks] = useMarks(selected?.key ?? 'none');

  if (family.status === 'missing' || !cardId) {
    return (
      <div className="mx-auto max-w-[44rem] px-4 py-16 sm:px-6">
        <h1 className="font-display text-h1">No card is filed under “{cardId}”.</h1>
        <p className="mt-2 text-[14px] text-ink-secondary">
          The catalog did not return a print with that id. It may be a typo, or the catalog may be
          unreachable right now.
        </p>
        <Link to={HOME} className="btn-secondary mt-5">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back to search
        </Link>
      </div>
    );
  }
  if (!anchor || !selected) return <Loading />;

  const reading = readingFor(selected, points, family.gradedFetchedAt, now);
  const index = siblings.findIndex((s) => s.key === selected.key);
  const name = family.isOnePiece ? onePieceBaseName(selected.card.name) : selected.card.name;
  const select = (key: string) => {
    const next = new URLSearchParams(params);
    next.set('frame', key);
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const toSeller = () => {
    const el = document.getElementById('seller');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'start' });
    el?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
  };
  const counts = {
    finish: siblings.filter((s) => s.kind === 'finish').length,
    grade: siblings.filter((s) => s.kind === 'grade').length,
    print: siblings.filter((s) => s.kind === 'print').length,
  };
  const set = sets.get(selected.band.id.toLowerCase());
  const lastSource = points.length ? points[points.length - 1].source : undefined;

  return (
    <div
      className="mx-auto w-full max-w-[1440px] pb-32 md:pb-16"
      data-c-state={family.pending || seriesLoading ? 'loading' : 'ready'}
    >
      <SpineBand band={selected.band} set={set} isOnePiece={family.isOnePiece} now={now}>
        <Link
          to={HOME}
          className="inline-flex h-9 items-center gap-1.5 text-[13px] text-ink-secondary hover:text-ink-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Search
        </Link>
      </SpineBand>

      <div className="px-4 pt-5 sm:px-6 lg:grid lg:grid-cols-[minmax(0,21rem)_minmax(0,1fr)] lg:gap-12 lg:px-8 lg:pt-7">
        <aside className="lg:sticky lg:top-[calc(var(--header-h)+1.25rem)] lg:self-start">
          <div className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] gap-4 lg:block">
            <Frame
              card={selected.card}
              printName={selected.label}
              size="large"
              priority
              className="lg:max-w-[min(21rem,calc((100vh-19rem)*0.716))]"
            />
            <div className="min-w-0 lg:mt-4">
              <p className="font-mono text-[11.5px] text-ink-muted">
                Frame {frameNo(index)} of {frameNo(siblings.length - 1)} · {selected.label}
              </p>
              <h1 className="mt-1 break-words font-display text-[26px] font-medium leading-[1.1] lg:text-[34px]">
                {name}
              </h1>
              <p className="mt-1.5 text-[13px] leading-snug text-ink-secondary">
                {selected.printLine}
              </p>
              <div className="mt-3 lg:hidden">
                <PriceHead reading={reading} stats={stats} loading={seriesLoading} now={now} />
              </div>
              <button
                type="button"
                onClick={toSeller}
                className="mt-4 hidden h-10 items-center gap-2 rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base hover:opacity-90 lg:inline-flex"
              >
                Check a seller’s price
              </button>
            </div>
          </div>
        </aside>

        <div className="mt-5 min-w-0 lg:mt-0">
          <div className="hidden lg:block">
            <PriceHead reading={reading} stats={stats} loading={seriesLoading} now={now} large />
          </div>
          <div className="mt-3">
            <Receipt
              key={selected.key}
              sibling={selected}
              reading={reading}
              stats={stats}
              lastSource={lastSource}
              rawGuide={selected.card.id === anchor.id ? family.rawGuide : null}
              now={now}
            />
          </div>

          <Block
            title="The sheet"
            note={`${siblings.length} frame${siblings.length === 1 ? '' : 's'}: ${[
              counts.finish ? `${counts.finish} raw finish${counts.finish === 1 ? '' : 'es'}` : '',
              counts.grade ? `${counts.grade} graded holder${counts.grade === 1 ? '' : 's'}` : '',
              counts.print
                ? `${counts.print} ${family.isOnePiece ? 'print' : 'other print'}${counts.print === 1 ? '' : 's'}`
                : '',
            ]
              .filter(Boolean)
              .join(', ')}. Choose one to swap the whole reading.`}
          >
            <Strip
              siblings={siblings}
              selectedKey={selected.key}
              onSelect={select}
              sets={sets}
              pending={family.pending}
              label={`Prints and graded holders of ${name}`}
            />
          </Block>

          <Block title="On one scale" note="Every priced frame, by its number on the sheet.">
            <OneScale siblings={siblings} selectedKey={selected.key} onSelect={select} />
          </Block>

          <Block
            id="seller"
            title="Is the seller’s price good for this copy?"
            note="Set a quote against the evidence on file for exactly this frame."
          >
            <SellerCheck
              key={selected.card.id}
              siblings={siblings}
              selected={selected}
              onSelect={select}
              reading={reading}
              stats={stats}
              rawGuide={selected.card.id === anchor.id ? family.rawGuide : null}
              now={now}
              onLogPaid={(cents) => setMarks({ paid: (cents / 100).toFixed(2) })}
            />
          </Block>

          <Block
            title="Where this price sits"
            note="Current, observed low and high, what you paid and your target."
          >
            <RangeMarker
              reading={reading}
              stats={stats}
              marks={marks}
              onMarks={setMarks}
              now={now}
            />
          </Block>

          <Block
            title="Observed prices"
            note={
              stats.n > 0 && stats.first && stats.last
                ? `${selected.label} · ${stats.n} observation${stats.n === 1 ? '' : 's'}, ${formatDay(stats.first.date, now)} to ${formatDay(stats.last.date, now)} · USD`
                : selected.label
            }
          >
            <Observed
              selected={selected}
              points={points}
              loading={seriesLoading}
              stats={stats}
              now={now}
            />
          </Block>

          <p className="mt-10 border-t border-rule pt-3 text-meta text-ink-muted">
            <Link
              to={cardPath(selected.card.id)}
              className="inline-flex items-center gap-1 text-ink-secondary underline-offset-2 hover:text-ink-primary hover:underline"
            >
              Grading economics, population and alerts for this print
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </p>
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-[calc(3.6rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-3 border-t border-rule-strong bg-surface-base px-4 py-2 md:hidden">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[11.5px] text-ink-muted">
            {frameNo(index)} · {selected.label}
          </span>
          <Price value={reading.value} size="md" unavailableLabel="No price on file" />
        </span>
        <button
          type="button"
          onClick={toSeller}
          className="inline-flex h-11 shrink-0 items-center rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base"
        >
          Check a seller’s price
        </button>
      </div>
    </div>
  );
}

function PriceHead({
  reading,
  stats,
  loading,
  now,
  large = false,
}: {
  reading: Reading;
  stats: ReturnType<typeof seriesStats>;
  loading: boolean;
  now: Date;
  large?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      {reading.value != null ? (
        <Price value={reading.value} size={large ? 'xl' : 'lg'} />
      ) : (
        <span
          className={cn('font-display text-ink-secondary', large ? 'text-[28px]' : 'text-[20px]')}
        >
          {loading ? 'Reading the price' : 'No price on file'}
        </span>
      )}
      {stats.flat ? (
        <span className="text-[13px] text-ink-muted">unchanged across {stats.n} observations</span>
      ) : (
        <Move
          cents={stats.changeCents}
          pct={stats.changePct}
          since={stats.first ? formatDay(stats.first.date, now) : null}
        />
      )}
      {reading.value == null && !loading ? (
        <p className="basis-full text-[13px] text-ink-muted">
          Unknown is not zero: this frame is left off the price scale until a source reports it.
        </p>
      ) : null}
    </div>
  );
}

function Observed({
  selected,
  points,
  loading,
  stats,
  now,
}: {
  selected: Sibling;
  points: Array<{ date: string; price: number }>;
  loading: boolean;
  stats: ReturnType<typeof seriesStats>;
  now: Date;
}) {
  if (loading)
    return <div className="skeleton h-40 rounded" aria-label="Loading observed prices" />;
  if (stats.n === 0) {
    return (
      <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
        Nothing dated has been observed for this frame, so there is no line to draw.
        {selected.price != null
          ? ` The only figure on file is an undated quote of ${formatCurrency(selected.price)}.`
          : ' No price is on file either.'}
      </p>
    );
  }
  if (stats.n === 1 && stats.first) {
    return (
      <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
        One observation: {formatCurrency(stats.first.price)} on {formatDay(stats.first.date, now)}.
        A single point is not a history.
      </p>
    );
  }
  if (stats.flat && stats.first && stats.last) {
    return (
      <div>
        <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
          Flat. All {stats.n} observations between {formatDay(stats.first.date, now)} and{' '}
          {formatDay(stats.last.date, now)} were{' '}
          <span className="font-mono text-ink-primary">{formatCurrency(stats.first.price)}</span>.
          That is what was observed; it more likely means one quote was repeated than that the card
          changed hands at this price every day.
        </p>
        <div className="mt-3 max-w-[36rem]">
          <ProofChart points={points} now={now} height={72} />
        </div>
      </div>
    );
  }
  return (
    <StepPriceChart
      title={`Observed prices, ${selected.label}`}
      series={[{ key: selected.key, label: selected.label, color: 'var(--ink-primary)', points }]}
      height={250}
    />
  );
}

function Block({
  id,
  title,
  note,
  children,
}: {
  id?: string;
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="mt-9 scroll-mt-[calc(var(--header-h)+1rem)]">
      <div className="border-b border-rule-strong pb-2">
        <h2 className="text-h2">{title}</h2>
        {note ? <p className="mt-0.5 max-w-[70ch] text-meta text-ink-muted">{note}</p> : null}
      </div>
      <div className="pt-4">{children}</div>
    </section>
  );
}

function Loading() {
  return (
    <div className="mx-auto w-full max-w-[1440px] px-4 pt-6 sm:px-6 lg:px-8" aria-busy="true">
      <p className="sr-only" role="status">
        Loading the card and its prints
      </p>
      <div className="grid grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)] gap-4 lg:grid-cols-[21rem_minmax(0,1fr)] lg:gap-12">
        <div className="skeleton aspect-[63/88] w-full rounded-lg" />
        <div className="space-y-3">
          <div className="skeleton h-9 w-2/3 rounded" />
          <div className="skeleton h-5 w-1/2 rounded" />
          <div className="skeleton h-28 w-full rounded" />
        </div>
      </div>
    </div>
  );
}
