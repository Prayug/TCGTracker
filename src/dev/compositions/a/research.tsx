import { useId, useState, type ReactNode } from 'react';
import type { GradedPriceEntry, GradedPriceResult } from '../../../services/gradedPricesApi';
import { gradeLabel } from '../../../features/card-research/useCardResearch';
import { Basis } from '../../../components/exchange/Price';
import { cn } from '@/lib/utils';
import {
  CONDITIONS,
  judgeOffer,
  money,
  parseMoney,
  rangeScale,
  shortDate,
  sourceLabel,
  type Condition,
  type MarkKey,
  type OfferVerdict,
  type SeriesFacts,
} from './model';
import { StepLine } from './plate';

/** Article section heading: the serif italic on a hairline, like a chapter head. */
export function Chapter({
  id,
  title,
  children,
  className,
}: {
  id: string;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-h`}
      className={cn('scroll-mt-24 border-t border-rule pt-5', className)}
    >
      <h2 id={`${id}-h`} className="font-display text-[21px] font-medium italic leading-snug">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function MoneyField({
  label,
  value,
  onChange,
  hint,
  inputId,
  placeholder = '0.00',
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  hint?: string;
  inputId?: string;
  placeholder?: string;
}) {
  const auto = useId();
  const id = inputId ?? auto;
  const invalid = value.trim() !== '' && parseMoney(value) == null;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-[12.5px] font-medium text-ink-secondary">
        {label}
      </label>
      <div className="relative">
        <span
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[14px] text-ink-muted"
        >
          $
        </span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid || hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.value)}
          className="input h-10 pl-7 font-mono text-[16px] tabular-nums sm:text-[14px]"
        />
      </div>
      {invalid ? (
        <p id={`${id}-hint`} className="mt-1 text-[12px] text-loss">
          Enter an amount such as 1850 or 1,850.50.
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-[12px] text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/* ───────────────────────── Range marker ───────────────────────── */

const MARK_LABEL: Record<MarkKey, string> = {
  low: 'Observed low',
  high: 'Observed high',
  current: 'Current estimate',
  paid: 'You paid',
  target: 'Your target',
  offer: 'Seller, all in',
};

/** Each figure has its own shape, so the marker never depends on colour alone. */
function Glyph({ mark, className }: { mark: MarkKey; className?: string }) {
  const shape: Record<MarkKey, string> = {
    low: 'h-[14px] w-[2px] bg-ink-primary',
    high: 'h-[14px] w-[2px] bg-ink-primary',
    current: 'h-[12px] w-[12px] rounded-full bg-accent',
    paid: 'h-[9px] w-[9px] rotate-45 bg-gold',
    target: 'h-[12px] w-[12px] rounded-full border-2 border-accent bg-surface-base',
    offer: 'h-[10px] w-[10px] bg-ink-primary',
  };
  return <span aria-hidden className={cn('inline-block shrink-0', shape[mark], className)} />;
}

function relation(cents: number, current: number | null): string {
  if (current == null || current <= 0) return '';
  const diff = cents - current;
  if (diff === 0) return 'the same as the current estimate';
  return `${money(diff)} (${Math.abs((diff / current) * 100).toFixed(1)}%) ${diff < 0 ? 'under' : 'over'} the current estimate`;
}

export function RangeMarker({
  facts,
  currentCents,
  paidCents,
  targetCents,
  offerCents,
  paidNote,
  targetNote,
}: {
  facts: SeriesFacts;
  currentCents: number | null;
  paidCents: number | null;
  targetCents: number | null;
  offerCents: number | null;
  paidNote?: string;
  targetNote?: string;
}) {
  const [active, setActive] = useState<MarkKey | null>(null);
  const scale = rangeScale({
    lowCents: facts.low?.cents ?? null,
    highCents: facts.high?.cents ?? null,
    currentCents,
    paidCents,
    targetCents,
    offerCents,
  });

  if (scale.kind === 'empty') {
    return (
      <p className="mt-3 max-w-[60ch] text-[14px] text-ink-secondary">
        No price has been observed for this print, so there is no range to draw. Add what you paid
        or a target below and they will be placed here.
      </p>
    );
  }

  if (scale.kind === 'single') {
    const seen = facts.points.length;
    return (
      <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <Glyph mark="current" className="translate-y-px" />
        <p className="max-w-[60ch] text-[14px] text-ink-secondary">
          <span className="font-mono tabular-nums text-ink-primary">{money(scale.cents)}</span> is
          the only value on file
          {seen > 1
            ? `, unchanged across ${seen} observations`
            : seen === 1
              ? ', from a single observation'
              : ''}
          . There is no range to draw until a second figure exists.
        </p>
      </div>
    );
  }

  const note = (key: MarkKey) =>
    key === 'low' && facts.low
      ? `on ${shortDate(facts.low.t, true)}`
      : key === 'high' && facts.high
        ? `on ${shortDate(facts.high.t, true)}`
        : key === 'paid'
          ? (paidNote ?? relation(paidCents ?? 0, currentCents))
          : key === 'target'
            ? (targetNote ?? relation(targetCents ?? 0, currentCents))
            : key === 'offer'
              ? relation(offerCents ?? 0, currentCents)
              : '';
  const shown = active ? scale.marks.find((m) => m.key === active) : undefined;

  return (
    <div className="mt-4">
      <div className="relative mx-2 h-14" onPointerLeave={() => setActive(null)}>
        <div className="absolute inset-x-0 top-8 border-t border-rule-strong" aria-hidden />
        {scale.band ? (
          <div
            aria-hidden
            className="absolute top-[29px] h-[7px] bg-[var(--border-strong)]"
            style={{
              left: `${scale.band.from * 100}%`,
              width: `${Math.max(0, scale.band.to - scale.band.from) * 100}%`,
            }}
          />
        ) : null}
        {scale.marks.map((m) => (
          <button
            key={m.key}
            type="button"
            aria-label={`${MARK_LABEL[m.key]}: ${money(m.cents)}`}
            aria-pressed={active === m.key}
            className="absolute top-8 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
            style={{ left: `${m.pos * 100}%`, zIndex: m.key === 'current' ? 2 : 1 }}
            onPointerEnter={() => setActive(m.key)}
            onFocus={() => setActive(m.key)}
            onBlur={() => setActive(null)}
            onClick={() => setActive(m.key)}
          >
            <Glyph mark={m.key} />
          </button>
        ))}
        {shown ? (
          <span
            className="pointer-events-none absolute top-0 whitespace-nowrap font-mono text-[12px] tabular-nums text-ink-primary"
            style={{
              left: `${shown.pos * 100}%`,
              transform: `translateX(${shown.pos > 0.8 ? '-100%' : shown.pos < 0.2 ? '0' : '-50%'})`,
            }}
          >
            {money(shown.cents)}
          </span>
        ) : null}
        <span className="absolute bottom-0 left-0 font-mono text-[10.5px] leading-none text-ink-muted">
          {money(scale.minCents)}
        </span>
        <span className="absolute bottom-0 right-0 font-mono text-[10.5px] leading-none text-ink-muted">
          {money(scale.maxCents)}
        </span>
      </div>

      <ul className="mt-3 grid gap-x-8 sm:grid-cols-2">
        {scale.marks.map((m) => (
          <li
            key={m.key}
            onPointerEnter={() => setActive(m.key)}
            onPointerLeave={() => setActive(null)}
            className={cn(
              'grid grid-cols-[1rem_minmax(0,1fr)_auto] items-baseline gap-x-2 border-b border-rule py-1.5',
              active === m.key && 'bg-surface-hover'
            )}
          >
            <span className="flex justify-center self-center">
              <Glyph mark={m.key} />
            </span>
            <span className="min-w-0 text-[13px]">
              {MARK_LABEL[m.key]}
              {note(m.key) ? <span className="text-ink-muted"> · {note(m.key)}</span> : null}
            </span>
            <span className="font-mono text-[13px] tabular-nums">{money(m.cents)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ───────────────────────── Seller's price ───────────────────────── */

export function SellerVerdict({ verdict }: { verdict: OfferVerdict }) {
  if (verdict.kind === 'need-quote') {
    return <p className="mt-4 text-[13.5px] text-ink-muted">{verdict.headline}</p>;
  }
  const tone =
    !verdict.decided || verdict.kind === 'near'
      ? 'border-rule-strong'
      : verdict.kind === 'under'
        ? 'border-gain'
        : 'border-loss';
  return (
    <div className={cn('mt-5 border-l-2 pl-4', tone)} role="status" aria-live="polite">
      <p className="max-w-[40ch] font-display text-[21px] font-medium leading-[1.25]">
        {verdict.headline}
      </p>
      {verdict.notes.length > 0 ? (
        <ul className="mt-2.5 max-w-[60ch] space-y-1 text-[13.5px] text-ink-secondary">
          {verdict.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SellerCheck({
  ask,
  shipping,
  condition,
  onAsk,
  onShipping,
  onCondition,
  basisCents,
  basisStale,
  facts,
  anyConditionCents,
}: {
  ask: string;
  shipping: string;
  condition: Condition;
  onAsk: (v: string) => void;
  onShipping: (v: string) => void;
  onCondition: (v: Condition) => void;
  basisCents: number | null;
  basisStale: boolean;
  facts: SeriesFacts;
  anyConditionCents: number | null;
}) {
  const id = useId();
  const askCents = parseMoney(ask);
  const shippingCents = parseMoney(shipping) ?? 0;
  const verdict = judgeOffer({
    askCents,
    shippingCents,
    condition,
    basisCents,
    basisStale,
    lowCents: facts.low?.cents ?? null,
    highCents: facts.high?.cents ?? null,
    observations: facts.points.length,
    anyConditionCents,
  });
  return (
    <>
      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]">
        <MoneyField label="Seller’s price" value={ask} onChange={onAsk} inputId="seller-price" />
        <div className="order-last col-span-2 min-w-0 sm:order-none sm:col-span-1">
          <label
            htmlFor={`${id}-cond`}
            className="mb-1 block text-[12.5px] font-medium text-ink-secondary"
          >
            Condition of this copy
          </label>
          <select
            id={`${id}-cond`}
            value={condition}
            onChange={(e) => onCondition(e.target.value as Condition)}
            className="input h-10 text-[16px] sm:text-[14px]"
          >
            {CONDITIONS.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
        <MoneyField label="Shipping" value={shipping} onChange={onShipping} />
      </div>
      {verdict.allInCents != null && askCents != null && shippingCents > 0 ? (
        <p className="mt-3 font-mono text-[12.5px] tabular-nums text-ink-muted">
          {money(askCents)} + {money(shippingCents)} shipping = {money(verdict.allInCents)} all in
        </p>
      ) : null}
      <SellerVerdict verdict={verdict} />
    </>
  );
}

/* ───────────────────────── Evidence ───────────────────────── */

export function ObservedFigure({
  facts,
  loading,
  title,
  finishNote,
}: {
  facts: SeriesFacts;
  loading: boolean;
  title: string;
  finishNote: string;
}) {
  const [tableOpen, setTableOpen] = useState(false);
  const { points, first, last, low, high } = facts;

  if (loading && points.length === 0) {
    return <p className="mt-3 text-[13.5px] text-ink-muted">Reading the observed prices…</p>;
  }
  if (!first || !last || !low || !high) {
    return (
      <p className="mt-3 max-w-[60ch] text-[14px] text-ink-secondary">
        No dated observations are on file for this print, so there is nothing to chart. Any price
        shown above comes from the catalog record alone.
      </p>
    );
  }

  return (
    <figure className="m-0 mt-3">
      <figcaption className="text-[13px] text-ink-secondary">
        <span className="font-display italic">Fig. 1.</span> Observed price, {finishNote}. Each step
        is one dated observation; a price holds until the next.
      </figcaption>
      {points.length > 1 ? (
        <StepLine
          facts={facts}
          height={176}
          inspect
          label={`Observed price of ${title}`}
          className="mt-4"
        />
      ) : null}
      <p className="mt-3 max-w-[64ch] text-[13.5px] text-ink-secondary">
        {points.length === 1 ? (
          <>
            A single observation: {money(last.cents)} on {shortDate(last.t, true)}
            {last.source ? ` (${sourceLabel(last.source)})` : ''}. A line needs at least two.
          </>
        ) : facts.flat ? (
          <>
            The price did not move: {money(low.cents)} on each of {points.length} observations
            between {shortDate(first.t, true)} and {shortDate(last.t, true)}. That is what was
            recorded, not a smoothed average.
          </>
        ) : (
          <>
            {points.length} observations from {shortDate(first.t, true)} to{' '}
            {shortDate(last.t, true)}. Low {money(low.cents)} on {shortDate(low.t, true)}, high{' '}
            {money(high.cents)} on {shortDate(high.t, true)}.
          </>
        )}{' '}
        {facts.gaps.length > 0
          ? `${facts.gaps.length} stretch${facts.gaps.length === 1 ? '' : 'es'} longer than ${facts.gapDays} days had no observation; ${facts.gaps.length === 1 ? 'it is' : 'they are'} left blank and marked on the baseline.`
          : points.length > 1
            ? `No gap longer than ${facts.gapDays} days.`
            : ''}
      </p>
      {facts.sources.length > 0 ? (
        <p className="mt-1 text-meta text-ink-muted">
          Feeds: {facts.sources.map((s) => `${sourceLabel(s.source)} ${s.count}`).join(' · ')}
        </p>
      ) : null}
      <details
        className="mt-3"
        onToggle={(e) => setTableOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="cursor-pointer select-none text-[13px] text-accent hover:underline">
          All {points.length} observation{points.length === 1 ? '' : 's'} as a table
        </summary>
        {tableOpen ? (
          <div className="mt-2 max-h-64 overflow-auto border-y border-rule">
            <table className="ledger">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Feed</th>
                  <th className="num">Price (USD)</th>
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().map((p) => (
                  <tr key={p.t}>
                    <td className="font-mono">{shortDate(p.t, true)}</td>
                    <td className="text-ink-secondary">{sourceLabel(p.source)}</td>
                    <td className="num">{money(p.cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </details>
    </figure>
  );
}

export function GradedCopies({
  graded,
  rows,
  loading,
  rawCents,
}: {
  graded: GradedPriceResult | null;
  rows: GradedPriceEntry[];
  loading: boolean;
  rawCents: number | null;
}) {
  if (loading) return <p className="mt-2 text-[13.5px] text-ink-muted">Reading graded sales…</p>;
  if (rows.length === 0) {
    return (
      <p className="mt-2 text-[13.5px] text-ink-secondary">
        No graded sales are on file for this print.
      </p>
    );
  }
  return (
    <>
      <table className="ledger mt-2">
        <thead>
          <tr>
            <th>Grade</th>
            <th className="num">Sold guide</th>
            <th className="num hidden sm:table-cell">Last sold</th>
            <th className="num">Against raw</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => {
            const cents = Math.round((g.price ?? 0) * 100);
            return (
              <tr key={`${g.grader}-${g.grade}`}>
                <td>{gradeLabel(g)}</td>
                <td className="num">{money(cents)}</td>
                <td className="num hidden text-ink-secondary sm:table-cell">
                  {g.lastSoldPrice && g.lastSoldDate
                    ? `${money(Math.round(g.lastSoldPrice * 100))} · ${shortDate(g.lastSoldDate)}`
                    : 'not recorded'}
                </td>
                <td className="num text-ink-secondary">
                  {rawCents && rawCents > 0 ? `${(cents / rawCents).toFixed(1)}×` : 'unknown'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {graded?.fetchedAt ? (
        <Basis
          className="mt-2"
          kind="Sold guide"
          source="PriceCharting"
          asOf={graded.fetchedAt}
          stale={graded.stale}
        />
      ) : null}
    </>
  );
}
