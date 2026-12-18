import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { MoneyFlowCohort } from '@tcgtracker/shared';
import { MONEY_FLOW_PSA10_MIN_PRICE, MONEY_FLOW_RAW_MIN_PRICE } from '@tcgtracker/shared';
import { Artwork } from '../../../components/exchange/Artwork';
import type { MoneyFlowMember, MoneyFlowPayload } from '../../../services/moneyFlowApi';
import {
  MOVE_SIZE_COPY,
  contributionOf,
  formatCents,
  moveSizeOf,
  rankMoves,
  segmentLines,
  shortDay,
  type BasisCoverage,
  type Breadth,
  type Exclusions,
  type MoveScale,
  type RankBy,
  type Scope,
} from '../lib/overview';
import {
  SCOPE_COPY,
  SCOPE_PRINTS,
  artOf,
  canTarget,
  finishText,
  researchPath,
  type ImageIndex,
  type TargetOutcome,
} from '../lib/rows';
import { cn } from '@/lib/utils';

function Pct({ value, className }: { value: number | null; className?: string }) {
  if (value == null || !Number.isFinite(value)) {
    return <span className={cn('font-mono tabular-nums text-ink-muted', className)}>—</span>;
  }
  // Signed and coloured only when the move survives rounding to one decimal.
  const sign = Math.abs(value) < 0.05 ? 0 : Math.sign(value);
  return (
    <span
      className={cn(
        'font-mono tabular-nums',
        sign > 0 ? 'text-gain' : sign < 0 ? 'text-loss' : 'text-ink-secondary',
        className
      )}
    >
      {sign > 0 ? '+' : sign < 0 ? '−' : ''}
      {Math.abs(value).toFixed(1)}%
    </span>
  );
}

/** What the wishlist now holds for a print the user targeted from this page. */
function targetText(outcome: TargetOutcome): string {
  if (outcome.cents == null) return 'On your wishlist';
  const amount =
    outcome.currency === 'USD'
      ? formatCents(outcome.cents, { exact: true })
      : `¥${outcome.cents.toLocaleString('en-US')}`;
  return outcome.kind === 'set' ? `Target set at ${amount}` : `Already targeted at ${amount}`;
}

/* ------------------------------------------------------------------ lead */

type Window = Pick<BasisCoverage, 'baselineDate' | 'asOfDate' | 'elapsedDays'>;

/** "Nov 18 to Dec 18 (30 days)": the actual compared dates, which can differ from the window asked for. */
function spanOf(w: Window | null): string {
  if (!w?.baselineDate || !w.asOfDate) return '';
  const days = w.elapsedDays != null ? ` (${w.elapsedDays} days)` : '';
  return `${shortDay(w.baselineDate)} to ${shortDay(w.asOfDate)}${days}`;
}

export function Lead({
  featured,
  breadth,
  days,
  raw,
  psa10,
  showPsa10Span,
  partial,
  scope,
  images,
  scale,
  onTarget,
  targeted,
}: {
  featured: MoneyFlowMember | null;
  breadth: Breadth;
  days: number;
  /** Each price basis compares its own dates; PSA 10 guides can start on another day. */
  raw: Window | null;
  psa10: Window | null;
  /** The view has PSA 10 rows, so their own span is worth naming when it differs. */
  showPsa10Span: boolean;
  /** A collector view drawn from a list of only the read's largest moves. */
  partial: boolean;
  scope: Scope;
  images: ImageIndex;
  scale: MoveScale;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
}) {
  const primary = raw ?? psa10;
  const psa10Span =
    showPsa10Span && raw && psa10 && spanOf(psa10) !== spanOf(raw) ? spanOf(psa10) : '';
  const span = [spanOf(primary), psa10Span ? `PSA 10 ${psa10Span}` : ''].filter(Boolean).join('; ');
  const who = SCOPE_PRINTS[scope];
  return (
    <section
      aria-labelledby="lead-h"
      className="grid gap-x-10 gap-y-6 border-b border-rule-strong pb-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
    >
      <div className="min-w-0">
        <h1 id="lead-h" className="font-display text-[26px] leading-tight sm:text-[30px]">
          {breadth.total === 0
            ? `No ${who} to compare over ${days} days`
            : `${breadth.rising.toLocaleString()} rose, ${breadth.falling.toLocaleString()} fell`}
        </h1>
        <p className="mt-2 text-[14px] text-ink-secondary">
          {breadth.total > 0
            ? `${breadth.total.toLocaleString()} ${who}, ${span || `last ${days} days`}. Median move `
            : 'Nothing in this view had comparable prices at both ends of the window. '}
          {breadth.total > 0 ? <Pct value={breadth.medianMovePct} /> : null}
          {breadth.total > 0 ? '.' : null}
          {partial
            ? ' Only the read’s largest moves are listed one by one, so smaller moves of yours may be missing here.'
            : null}
        </p>
        <p className="mt-3 max-w-[60ch] text-[12.5px] leading-relaxed text-ink-muted">
          Money Flow measures price changes, not dollars traded: each figure compares a print’s
          market price at the start and end of the window. It cannot tell how many copies sold.{' '}
          <a href="#measures" className="text-accent underline underline-offset-2">
            What this measures
          </a>
        </p>
        <BreadthStrip breadth={breadth} />
      </div>
      {featured ? (
        <Featured
          row={featured}
          images={images}
          scale={scale}
          baselineDate={(featured.finish === 'psa10' ? psa10 : raw)?.baselineDate ?? null}
          onTarget={onTarget}
          targeted={targeted}
        />
      ) : null}
    </section>
  );
}

function Featured({
  row,
  images,
  scale,
  baselineDate,
  onTarget,
  targeted,
}: {
  row: MoneyFlowMember;
  images: ImageIndex;
  scale: MoveScale;
  baselineDate: string | null;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
}) {
  const up = row.moveCents > 0;
  const size = MOVE_SIZE_COPY[moveSizeOf(row, scale)];
  return (
    <figure className="grid grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-x-5 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <Artwork card={artOf(row, images)} printName={finishText(row)} />
      <figcaption className="min-w-0">
        <p className="text-[12.5px] text-ink-muted">
          Largest dollar {up ? 'rise' : 'fall'} in this view
        </p>
        <p className="mt-1 font-display text-[22px] leading-tight">{row.name}</p>
        <p className="mt-0.5 text-[12.5px] text-ink-muted">
          {[row.setName, finishText(row)].filter(Boolean).join(' · ')}
        </p>
        <p
          className={cn(
            'mt-3 font-mono text-[24px] font-medium tabular-nums leading-none',
            up ? 'text-gain' : 'text-loss'
          )}
        >
          {up ? '↗' : '↘'} {formatCents(row.moveCents, { signed: true })}
        </p>
        <p className="mt-1.5 font-mono text-[12.5px] tabular-nums text-ink-secondary">
          {formatCents(row.previousCents)}
          {baselineDate ? ` on ${shortDay(baselineDate)}` : ''} → {formatCents(row.currentCents)} ·{' '}
          <Pct value={row.changePercent} />
        </p>
        {size ? <p className="mt-1 text-[12.5px] text-ink-muted">{size}</p> : null}
        <RowActions row={row} onTarget={onTarget} targeted={targeted} className="mt-4" />
      </figcaption>
    </figure>
  );
}

/* --------------------------------------------------------------- breadth */

/** Diverging fill for a breadth bucket; the labels and table carry the meaning without colour. */
const BUCKET_FILL: Record<string, string> = {
  lt_n10: 'var(--loss)',
  n10_n5: 'color-mix(in srgb, var(--loss) 66%, var(--surface-base))',
  n5_0: 'color-mix(in srgb, var(--loss) 36%, var(--surface-base))',
  flat: 'var(--rule-strong)',
  '0_5': 'color-mix(in srgb, var(--gain) 36%, var(--surface-base))',
  '5_10': 'color-mix(in srgb, var(--gain) 66%, var(--surface-base))',
  gt_10: 'var(--gain)',
};

export function BreadthStrip({ breadth }: { breadth: Breadth }) {
  if (breadth.total === 0) return null;
  return (
    <figure className="mt-6" aria-labelledby="breadth-cap">
      <div className="flex h-8 w-full overflow-hidden rounded-sm" aria-hidden>
        {breadth.buckets.map((b) =>
          b.count > 0 ? (
            <span
              key={b.key}
              className="h-full border-r border-surface-base last:border-r-0"
              style={{ width: `${b.sharePct ?? 0}%`, background: BUCKET_FILL[b.key] }}
              title={`${b.label}: ${b.count}`}
            />
          ) : null
        )}
      </div>
      <div className="mt-1.5 flex justify-between text-[12px] text-ink-muted" aria-hidden>
        <span>↘ Down 10%+</span>
        <span>Unchanged</span>
        <span>Up 10%+ ↗</span>
      </div>
      <figcaption id="breadth-cap" className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
        <span>
          <span className="font-mono tabular-nums text-gain">↗ {breadth.rising}</span> rose
          {breadth.risingPct != null ? ` (${breadth.risingPct}%)` : ''}
        </span>
        <span>
          <span className="font-mono tabular-nums">{breadth.flat}</span> unchanged
        </span>
        <span>
          <span className="font-mono tabular-nums text-loss">↘ {breadth.falling}</span> fell
          {breadth.fallingPct != null ? ` (${breadth.fallingPct}%)` : ''}
        </span>
      </figcaption>
      <details className="mt-2 text-[12.5px]">
        <summary className="cursor-pointer text-ink-muted hover:text-ink-primary">
          Breadth as a table
        </summary>
        <table className="ledger ledger-tight mt-2 max-w-sm">
          <thead>
            <tr>
              <th scope="col">Move</th>
              <th scope="col" className="num">
                Prints
              </th>
              <th scope="col" className="num">
                Share
              </th>
            </tr>
          </thead>
          <tbody>
            {breadth.buckets.map((b) => (
              <tr key={b.key}>
                <th scope="row" className="text-left font-normal">
                  {b.label}
                </th>
                <td className="num">{b.count}</td>
                <td className="num">{b.sharePct == null ? '—' : `${b.sharePct}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/* --------------------------------------------------------------- actions */

export function RowActions({
  row,
  onTarget,
  targeted,
  className,
}: {
  row: MoneyFlowMember;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
  className?: string;
}) {
  if (!row.cardId) return null;
  const done = targeted.get(row.key);
  return (
    <div className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]', className)}>
      <Link
        to={researchPath({ ...row, cardId: row.cardId })}
        className="inline-flex min-h-[44px] items-center text-accent hover:underline sm:min-h-0"
      >
        Research {row.name}
        <span className="sr-only"> ({finishText(row)})</span>
      </Link>
      {canTarget(row) ? (
        <button
          type="button"
          onClick={() => onTarget(row)}
          disabled={Boolean(done)}
          className="inline-flex min-h-[44px] items-center text-accent hover:underline disabled:text-ink-muted disabled:no-underline sm:min-h-0"
        >
          {done
            ? targetText(done)
            : `Target ${formatCents(row.previousCents, { exact: true })}, the start price`}
        </button>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------- segments */

/**
 * Era-and-finish segments and special groups as ranked bars of their summed
 * price change, each opening onto the exact prints behind it.
 */
export function SegmentBars({
  data,
  rows,
  serverTotals,
  images,
  scale,
  onTarget,
  targeted,
  days,
}: {
  data: MoneyFlowPayload;
  rows: MoneyFlowMember[];
  /** The rows are only the largest moves of the whole read: size the bars from the server's totals. */
  serverTotals: boolean;
  images: ImageIndex;
  scale: MoveScale;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
  days: number;
}) {
  const lines = useMemo(
    () => segmentLines([...data.eraFinishes, ...data.specials], rows, serverTotals),
    [data, rows, serverTotals]
  );
  const [open, setOpen] = useState<string | null>(null);
  const max = Math.max(1, ...lines.map((l) => Math.abs(l.netCents)));

  return (
    <section aria-labelledby="seg-h">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-rule-strong pb-2">
        <h2 id="seg-h" className="text-h2">
          Where prices moved
        </h2>
        <p className="text-meta text-ink-muted">
          Summed {days}-day price change of each segment’s prints
        </p>
      </div>
      {lines.length === 0 ? (
        <p className="mt-3 text-meta text-ink-muted">No segment has prints in this view.</p>
      ) : (
        <ul className="mt-1">
          {lines.map((l) => {
            const expanded = open === l.cohort.id;
            const up = l.netCents > 0;
            const down = l.netCents < 0;
            const width = (Math.abs(l.netCents) / max) * 50;
            return (
              <li key={l.cohort.id} className="border-b border-rule">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : l.cohort.id)}
                  className="grid min-h-[44px] w-full grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)_5.5rem] items-center gap-x-3 py-2 text-left hover:bg-surface-hover sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_7rem]"
                >
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-medium">
                      {l.cohort.label}
                    </span>
                    <span className="block text-[12px] text-ink-muted">
                      {l.count} {l.count === 1 ? 'print' : 'prints'} · median{' '}
                      <span className="font-mono tabular-nums">
                        {l.medianPct == null
                          ? '—'
                          : `${l.medianPct > 0 ? '+' : l.medianPct < 0 ? '−' : ''}${Math.abs(l.medianPct).toFixed(1)}%`}
                      </span>
                    </span>
                  </span>
                  <span className="relative block h-4" aria-hidden>
                    <span className="absolute inset-y-0 left-1/2 w-px bg-rule-strong" />
                    <span
                      className={cn(
                        'absolute inset-y-0.5 rounded-[2px]',
                        down ? 'right-1/2 bg-loss' : 'left-1/2 bg-gain'
                      )}
                      style={{ width: `${width}%` }}
                    />
                  </span>
                  <span
                    className={cn(
                      'text-right font-mono text-[12.5px] tabular-nums',
                      up ? 'text-gain' : down ? 'text-loss' : 'text-ink-secondary'
                    )}
                  >
                    {up ? '↗ ' : down ? '↘ ' : ''}
                    {formatCents(l.netCents, { signed: true })}
                  </span>
                </button>
                {expanded ? (
                  <Contributors
                    rows={rows}
                    total={l.count}
                    cohort={l.cohort}
                    images={images}
                    scale={scale}
                    onTarget={onTarget}
                    targeted={targeted}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-3 max-w-[80ch] text-[12px] text-ink-muted">
        A bar is the sum of its prints’ price changes, so one expensive card can carry a segment:
        open it to see each print’s share. It is not money spent.
      </p>
    </section>
  );
}

function Contributors({
  rows,
  total,
  cohort,
  images,
  scale,
  onTarget,
  targeted,
}: {
  rows: MoneyFlowMember[];
  /** Prints in the whole segment; more than the listed rows when the list is partial. */
  total: number;
  cohort: MoneyFlowCohort;
  images: ImageIndex;
  scale: MoveScale;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
}) {
  const c = useMemo(() => contributionOf(rows, cohort), [rows, cohort]);
  const [limit, setLimit] = useState(6);
  return (
    <div className="pb-4 pt-1">
      <p className="text-[12.5px] text-ink-secondary">
        Rises{' '}
        <span className="font-mono tabular-nums text-gain">
          {formatCents(c.upCents, { signed: true })}
        </span>
        , falls{' '}
        <span className="font-mono tabular-nums text-loss">
          {formatCents(c.downCents, { signed: true })}
        </span>
        , net{' '}
        <span className="font-mono tabular-nums">{formatCents(c.netCents, { signed: true })}</span>{' '}
        across {c.count} {c.count === 1 ? 'print' : 'prints'}
        {total > c.count
          ? `, the largest moves of its ${total.toLocaleString()}; shares are of these listed prints.`
          : '.'}
      </p>
      <ol className="mt-2">
        {c.rows.slice(0, limit).map((r) => (
          <MoveRow
            key={r.key}
            row={r}
            images={images}
            scale={scale}
            share={r.sharePct}
            onTarget={onTarget}
            targeted={targeted}
          />
        ))}
      </ol>
      {c.rows.length > limit ? (
        <button
          type="button"
          onClick={() => setLimit(c.rows.length)}
          className="btn-secondary mt-3"
        >
          Show all {c.rows.length} prints
        </button>
      ) : null}
    </div>
  );
}

/* ----------------------------------------------------------------- moves */

function TargetButton({
  row,
  onTarget,
  targeted,
}: {
  row: MoneyFlowMember;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
}) {
  if (!canTarget(row)) return null;
  const done = targeted.get(row.key);
  return (
    <button
      type="button"
      onClick={() => onTarget(row)}
      disabled={Boolean(done)}
      aria-label={
        done
          ? `${row.name}, ${finishText(row)}: ${targetText(done)}`
          : `Set a wishlist target for ${row.name}, ${finishText(row)}, at ${formatCents(row.previousCents, { exact: true })}, its start-of-window price`
      }
      className="inline-flex min-h-[44px] items-center text-[12.5px] text-accent hover:underline disabled:text-ink-muted disabled:no-underline sm:min-h-0"
    >
      {done
        ? done.kind === 'set'
          ? 'Target set'
          : 'Already targeted'
        : `Target ${formatCents(row.previousCents, { exact: true })}`}
    </button>
  );
}

export function MoveRow({
  row,
  images,
  scale,
  share,
  onTarget,
  targeted,
}: {
  row: MoneyFlowMember;
  images: ImageIndex;
  scale: MoveScale;
  share?: number;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
}) {
  const up = row.moveCents > 0;
  const size = MOVE_SIZE_COPY[moveSizeOf(row, scale)];
  const identity = (
    <>
      <Artwork card={artOf(row, images)} printName={finishText(row)} flat />
      <span className="min-w-0">
        <span className="block truncate font-display text-[16px] leading-tight">{row.name}</span>
        <span className="block truncate text-[12.5px] text-ink-muted">
          {[row.setName, finishText(row)].filter(Boolean).join(' · ')}
        </span>
        <span className="mt-0.5 block font-mono text-[12px] tabular-nums text-ink-secondary">
          {formatCents(row.previousCents)} → {formatCents(row.currentCents)}
          {share != null ? (
            <span className="text-ink-muted"> · {share}% of the movement</span>
          ) : null}
        </span>
      </span>
    </>
  );
  const identityClass =
    'grid min-w-0 flex-1 grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-x-3 rounded-sm';
  return (
    <li className="flex items-start gap-3 border-t border-rule py-2.5 first:border-t-0">
      {row.cardId ? (
        <Link
          to={researchPath({ ...row, cardId: row.cardId })}
          className={cn(identityClass, 'hover:bg-surface-hover')}
          aria-label={`Research ${row.name}, ${finishText(row)}`}
        >
          {identity}
        </Link>
      ) : (
        <div className={identityClass}>{identity}</div>
      )}
      <div className="shrink-0 text-right">
        <p
          className={cn(
            'font-mono text-[14px] font-medium tabular-nums',
            up ? 'text-gain' : row.moveCents < 0 ? 'text-loss' : 'text-ink-secondary'
          )}
        >
          {up ? '↗ ' : row.moveCents < 0 ? '↘ ' : ''}
          {formatCents(row.moveCents, { signed: true })}
        </p>
        <Pct value={row.changePercent} className="block text-[12.5px]" />
        {size ? (
          <p className="mt-0.5 max-w-[8.5rem] text-[11.5px] leading-tight text-ink-muted">{size}</p>
        ) : null}
        <TargetButton row={row} onTarget={onTarget} targeted={targeted} />
      </div>
    </li>
  );
}

function MoveColumn({
  side,
  rows,
  total,
  by,
  images,
  scale,
  onTarget,
  targeted,
  className,
}: {
  side: 'up' | 'down';
  rows: MoneyFlowMember[];
  /** Risers (or fallers) in the whole read when only part of it is listed. */
  total?: number;
  by: RankBy;
  images: ImageIndex;
  scale: MoveScale;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
  className?: string;
}) {
  const [limit, setLimit] = useState(10);
  const ranked = useMemo(() => rankMoves(rows, side, by), [rows, side, by]);
  const title = side === 'up' ? 'Risers' : 'Fallers';
  return (
    <div className={className}>
      <h3 className="hidden border-b border-rule pb-1.5 text-[15px] font-medium lg:block">
        {title}{' '}
        <span className="font-normal text-ink-muted">
          ·{' '}
          {total != null && total > ranked.length
            ? `${ranked.length.toLocaleString()} listed of ${total.toLocaleString()}`
            : ranked.length.toLocaleString()}
        </span>
      </h3>
      {ranked.length === 0 ? (
        <p className="mt-3 text-meta text-ink-muted">
          No {side === 'up' ? 'rising' : 'falling'} prints in this view.
        </p>
      ) : (
        <>
          <ol className="mt-1" aria-label={title}>
            {ranked.slice(0, limit).map((r) => (
              <MoveRow
                key={r.key}
                row={r}
                images={images}
                scale={scale}
                onTarget={onTarget}
                targeted={targeted}
              />
            ))}
          </ol>
          {ranked.length > limit ? (
            <button
              type="button"
              onClick={() => setLimit((n) => n + 20)}
              className="btn-secondary mt-3"
            >
              Show {Math.min(20, ranked.length - limit)} more of {ranked.length}
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Ranked risers and fallers: side by side on wide screens, one at a time on a phone. */
export function MoveList({
  rows,
  totals,
  images,
  scale,
  onTarget,
  targeted,
  days,
  scope,
}: {
  rows: MoneyFlowMember[];
  /** The whole read's risers and fallers, when the rows are only part of it. */
  totals?: { up: number; down: number };
  images: ImageIndex;
  scale: MoveScale;
  onTarget: (row: MoneyFlowMember) => void;
  targeted: ReadonlyMap<string, TargetOutcome>;
  days: number;
  scope: Scope;
}) {
  const [side, setSide] = useState<'up' | 'down'>('up');
  const [by, setBy] = useState<RankBy>('dollars');
  const column = { rows, by, images, scale, onTarget, targeted };
  return (
    <section
      id="movers"
      aria-labelledby="moves-h"
      className="scroll-mt-[calc(var(--header-h)+16px)]"
    >
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-rule-strong pb-2">
        <div>
          <h2 id="moves-h" className="text-h2">
            Risers and fallers
          </h2>
          <p className="text-meta text-ink-muted">
            {by === 'dollars'
              ? `Ranked by ${days}-day change in dollars`
              : `Ranked by ${days}-day change in percent; a cheap card can double on a few dollars`}
            {scope === 'all' ? '' : ` · ${SCOPE_COPY[scope]}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="segmented lg:hidden" role="radiogroup" aria-label="Direction">
            {(['up', 'down'] as const).map((s) => (
              <button
                key={s}
                type="button"
                role="radio"
                aria-checked={side === s}
                onClick={() => setSide(s)}
              >
                {s === 'up' ? 'Risers' : 'Fallers'}
              </button>
            ))}
          </div>
          <div className="segmented" role="radiogroup" aria-label="Rank by">
            {(['dollars', 'percent'] as const).map((b) => (
              <button
                key={b}
                type="button"
                role="radio"
                aria-checked={by === b}
                onClick={() => setBy(b)}
              >
                {b === 'dollars' ? 'By dollars' : 'By percent'}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-3 grid gap-x-10 lg:grid-cols-2">
        <MoveColumn
          side="up"
          total={totals?.up}
          {...column}
          className={side === 'up' ? '' : 'hidden lg:block'}
        />
        <MoveColumn
          side="down"
          total={totals?.down}
          {...column}
          className={side === 'down' ? '' : 'hidden lg:block'}
        />
      </div>
    </section>
  );
}

/* -------------------------------------------------------------- measures */

export function MeasureNote({
  exclusions,
  total,
  listed,
  complete,
}: {
  exclusions: Exclusions;
  total: number;
  listed: number;
  complete: boolean;
}) {
  return (
    <section
      id="measures"
      aria-labelledby="measures-h"
      className="scroll-mt-[calc(var(--header-h)+16px)]"
    >
      <h2 id="measures-h" className="border-b border-rule-strong pb-2 text-h2">
        What this measures
      </h2>
      <div className="mt-3 grid gap-x-10 gap-y-5 lg:grid-cols-2">
        <div className="max-w-[62ch] space-y-2 text-[13.5px] text-ink-secondary">
          <p>
            Each print’s market price at the end of the window is compared with its price near the
            start. A rise of $40 on one card and $2 on twenty cards both add $40 to a segment. That
            is a proxy for where prices are moving; it does not show how many copies sold or how
            much money changed hands, and the number of price quotes is not trading volume.
          </p>
          <p>
            Large in dollars means a move of $25 or more; high percent means 10% or more either way.
            A cheap card can double on a few dollars, and a small percent on an expensive card can
            be real money, so the lists rank by either.
          </p>
          <p>
            Tracked: {exclusions.tracked.toLocaleString()} prints (raw at $
            {MONEY_FLOW_RAW_MIN_PRICE} or more, PSA 10 at ${MONEY_FLOW_PSA10_MIN_PRICE} or more).{' '}
            {complete
              ? ''
              : `${listed.toLocaleString()} of the ${total.toLocaleString()} prints are listed here, largest moves first. Breadth and segment totals cover all ${total.toLocaleString()}; your collector views, opened segments and the ranked lists use the listed prints.`}
          </p>
        </div>
        <dl className="space-y-4 text-[13px]">
          {exclusions.bases.map((b) => (
            <div key={b.basis}>
              <dt className="font-medium text-ink-primary">{b.label}</dt>
              <dd className="mt-1 space-y-1 text-ink-secondary">
                <p className="font-mono text-[12.5px] tabular-nums">
                  {shortDay(b.baselineDate)} → {shortDay(b.asOfDate)}
                  {b.elapsedDays != null ? ` · ${b.elapsedDays} days elapsed` : ''}
                  {b.coverage === 'partial' ? ' · partial day' : ''}
                  {b.freshness === 'stale' ? ' · stale' : ''}
                </p>
                <p>
                  {b.universe != null
                    ? `${b.universe.toLocaleString()} prints on file`
                    : 'Prints on file unknown'}
                  {b.compared != null
                    ? `, ${b.compared.toLocaleString()} with comparable prices at both ends`
                    : ''}
                  .
                </p>
                {b.exclusions.length > 0 ? (
                  <ul className="text-[12.5px]">
                    {b.exclusions.map((x) => (
                      <li
                        key={x.reason}
                        className="flex justify-between gap-3 border-b border-rule py-1"
                      >
                        <span>{x.label}</span>
                        <span className="font-mono tabular-nums">{x.count.toLocaleString()}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12.5px] text-ink-muted">Nothing left out.</p>
                )}
              </dd>
            </div>
          ))}
          <div>
            <dt className="font-medium text-ink-primary">Overview floors</dt>
            <dd className="mt-1 text-ink-secondary">
              {exclusions.exact
                ? `${exclusions.exact.belowFloorRaw.toLocaleString()} raw ${exclusions.exact.belowFloorRaw === 1 ? 'print' : 'prints'} under $${MONEY_FLOW_RAW_MIN_PRICE} and ${exclusions.exact.belowFloorPsa10.toLocaleString()} PSA 10 series under $${MONEY_FLOW_PSA10_MIN_PRICE} had comparable prices but are not in the read. `
                : exclusions.belowOverviewFloor != null
                  ? `${exclusions.belowOverviewFloor.toLocaleString()} compared prints are under $${MONEY_FLOW_RAW_MIN_PRICE} raw or $${MONEY_FLOW_PSA10_MIN_PRICE} PSA 10, or repeat a print already counted, and are not in the read. `
                  : 'How many compared prints sit under the overview floors is not known for this read. '}
              {exclusions.exact && exclusions.exact.slabFinishesMerged > 0
                ? `${exclusions.exact.slabFinishesMerged.toLocaleString()} more PSA 10 ${exclusions.exact.slabFinishesMerged === 1 ? 'series was' : 'series were'} another finish of a card already counted; each card keeps its largest move. `
                : ''}
              {exclusions.exact && exclusions.exact.duplicates > 0
                ? `${exclusions.exact.duplicates.toLocaleString()} repeated ${exclusions.exact.duplicates === 1 ? 'series was' : 'series were'} counted once. `
                : ''}
              {exclusions.bulkDropped > 0
                ? `${exclusions.bulkDropped.toLocaleString()} bulk or low-rarity prints were also left out. `
                : ''}
              {exclusions.otherGame > 0
                ? `${exclusions.otherGame.toLocaleString()} One Piece slab series on the graded feed ${exclusions.otherGame === 1 ? 'was' : 'were'} set aside from this Pokémon read.`
                : ''}
            </dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
