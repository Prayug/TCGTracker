import { useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useElementWidth } from './useElementWidth';
import {
  axisMoney,
  buildScale,
  money,
  scalePct,
  shortDate,
  stackLabels,
  type Mark,
  type MarkTone,
} from './rangeMath';

export type RangeMark = Mark;
export type RangeMarkTone = MarkTone;

/** One end of the observed band: the price in cents and the day it was observed. */
export interface RangeObserved {
  low: { cents: number; day: string };
  high: { cents: number; day: string };
  /** Observed days behind the band. */
  days: number;
  /** First observed day. */
  since: string | null;
}

const FLAG: Record<MarkTone, string> = {
  basis: 'bg-ink-primary text-surface-base',
  ask: 'bg-accent text-accent-foreground',
  paid: 'border border-gold bg-surface-base text-gold',
  target: 'border border-dashed border-ink-secondary bg-surface-base text-ink-secondary',
  comp: 'border border-ink-muted bg-surface-base text-ink-secondary',
};

const STEM: Record<MarkTone, string> = {
  basis: 'border-l-2 border-ink-primary',
  ask: 'border-l-2 border-accent',
  paid: 'border-l-2 border-gold',
  target: 'border-l border-dashed border-ink-secondary',
  comp: 'border-l border-ink-muted',
};

const TONE_WORD: Record<MarkTone, string> = {
  basis: 'Basis',
  ask: 'Seller',
  paid: 'Paid',
  target: 'Target',
  comp: 'Comparable',
};

const ROW = 24;

/**
 * One ruled axis with every number that matters on it: the observed
 * low-to-high band and a flag for each of the basis, the lowest ask, the
 * seller's ask, the price paid, a target and any comparable. Flags stack
 * instead of overlapping, each is a focusable button that reads its sentence,
 * and the same values are listed in a table below. With one unique value
 * there is no range to draw, so the rule says what was actually observed.
 */
export function RangeMarker({
  marks,
  observed,
  onTarget,
  note,
  emptyText = 'No price on file for this print.',
  tableLabel = 'Values on this rule',
  className,
}: {
  marks: RangeMark[];
  observed?: RangeObserved | null;
  /** When given, clicking or dragging on the rule, or ←/→ on the target flag, sets a target in cents. */
  onTarget?: (cents: number) => void;
  /** The resting line under the rule, replacing the sentence about the observed band. */
  note?: ReactNode;
  emptyText?: string;
  tableLabel?: string;
  className?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(560);
  const [active, setActive] = useState<string | null>(null);
  const lowC = observed?.low.cents ?? null;
  const highC = observed?.high.cents ?? null;
  const scale = useMemo(
    () => buildScale([lowC, highC, ...marks.map((m) => m.cents)], width < 420 ? 3 : 5),
    [lowC, highC, marks, width]
  );

  if (!scale) {
    return (
      <div className={className}>
        <div className="h-7 border-b border-dashed border-rule-strong" aria-hidden />
        <p className="mt-2 text-meta text-ink-muted">{emptyText}</p>
      </div>
    );
  }

  const table = (
    <details className="mt-1.5 text-meta text-ink-muted">
      <summary className="inline-flex min-h-[28px] cursor-pointer select-none items-center text-accent underline-offset-2 hover:underline">
        {tableLabel}
      </summary>
      <table className="mt-1 w-full max-w-[34rem] border-collapse text-left text-[12.5px]">
        <caption className="sr-only">{tableLabel}</caption>
        <thead>
          <tr className="border-b border-rule-strong">
            <th scope="col" className="py-1 pr-3 font-normal">
              Mark
            </th>
            <th scope="col" className="py-1 pr-3 text-right font-normal">
              Amount
            </th>
            <th scope="col" className="py-1 font-normal">
              What it is
            </th>
          </tr>
        </thead>
        <tbody className="text-ink-secondary">
          {observed ? (
            <>
              <tr className="border-b border-rule">
                <th scope="row" className="py-1 pr-3 font-normal">
                  Observed low
                </th>
                <td className="py-1 pr-3 text-right font-mono tabular-nums text-ink-primary">
                  {money(observed.low.cents)}
                </td>
                <td className="py-1">on {shortDate(observed.low.day, true)}</td>
              </tr>
              <tr className="border-b border-rule">
                <th scope="row" className="py-1 pr-3 font-normal">
                  Observed high
                </th>
                <td className="py-1 pr-3 text-right font-mono tabular-nums text-ink-primary">
                  {money(observed.high.cents)}
                </td>
                <td className="py-1">on {shortDate(observed.high.day, true)}</td>
              </tr>
            </>
          ) : null}
          {marks.map((m) => (
            <tr key={m.key} className="border-b border-rule">
              <th scope="row" className="py-1 pr-3 font-normal">
                {m.label}
              </th>
              <td className="py-1 pr-3 text-right font-mono tabular-nums text-ink-primary">
                {money(m.cents)}
              </td>
              <td className="py-1">{m.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );

  if (scale.collapsed) {
    const only = marks.find((m) => m.tone === 'basis') ?? marks[0];
    const days = observed?.days ?? 0;
    const since = observed?.since ?? null;
    return (
      <div className={className}>
        <div className="relative h-7 border-b-2 border-ink-primary" aria-hidden>
          <span className="absolute bottom-0 left-1/2 h-full border-l-2 border-ink-primary" />
        </div>
        <p className="mt-2 text-center font-mono text-[13px] tabular-nums text-ink-primary">
          {money(scale.min)}
        </p>
        <p className="mt-1 text-center text-meta text-ink-secondary">
          {days > 1 && since
            ? `One price on all ${days} observed days since ${shortDate(since)}. There is no range to draw.`
            : days === 1 && since
              ? `Observed once, on ${shortDate(since)}. There is no range yet.`
              : (only?.detail ?? 'One value, no range.')}
        </p>
        {marks.length > 1 ? table : null}
      </div>
    );
  }

  const px = (cents: number) => (scalePct(scale, cents) / 100) * width;
  const sized = marks.map((m) => {
    const text = `${m.label} ${money(m.cents)}`;
    const w = Math.min(width, text.length * 6.9 + 14);
    const center = Math.min(width - w / 2, Math.max(w / 2, px(m.cents)));
    return { ...m, text, w, center };
  });
  const rows = stackLabels(sized.map((m) => ({ key: m.key, center: m.center, width: m.w })));
  const depth = Math.max(0, ...Object.values(rows)) + 1;
  const minorPx = ((scale.minor / (scale.max - scale.min)) * width).toFixed(3);
  const bandLeft = lowC != null ? scalePct(scale, lowC) : null;
  const bandRight = highC != null ? scalePct(scale, highC) : null;
  const shown = sized.find((m) => m.key === active);
  const step = Math.max(1, Math.round(scale.minor / 2));

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    if (!onTarget) return;
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const raw = scale.min + share * (scale.max - scale.min);
    onTarget(Math.max(1, Math.round(raw / step) * step));
  };

  return (
    <div className={className}>
      <div ref={ref} className="relative" style={{ paddingTop: depth * ROW + 6 }}>
        {sized.map((m) => {
          const row = rows[m.key] ?? 0;
          return (
            <div key={m.key}>
              <span
                aria-hidden
                className={cn('absolute w-0', STEM[m.tone])}
                style={{
                  left: px(m.cents) - (m.tone === 'target' || m.tone === 'comp' ? 0.5 : 1),
                  top: (depth - row) * ROW - 2,
                  // Stop at the rule: the tick labels sit in the 16px row beneath it.
                  bottom: 16,
                }}
              />
              <button
                type="button"
                onFocus={() => setActive(m.key)}
                onBlur={() => setActive((a) => (a === m.key ? null : a))}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setActive(m.key)}
                onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}
                onClick={() => setActive(m.key)}
                onKeyDown={
                  m.tone === 'target' && onTarget
                    ? (e: KeyboardEvent) => {
                        const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
                        if (!dir) return;
                        e.preventDefault();
                        onTarget(Math.max(1, m.cents + dir * step));
                      }
                    : undefined
                }
                aria-label={`${TONE_WORD[m.tone]}: ${m.detail}`}
                className={cn(
                  'absolute z-10 h-[20px] whitespace-nowrap rounded-[3px] px-1.5 font-mono text-[11.5px] leading-[20px] tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]',
                  FLAG[m.tone]
                )}
                style={{ left: m.center - m.w / 2, width: m.w, top: (depth - 1 - row) * ROW }}
              >
                {m.text}
              </button>
            </div>
          );
        })}
        {/* The rule itself: minor marks every fifth of a labelled step. */}
        <div
          className={cn(
            'relative h-8 touch-pan-y border-b-2 border-ink-primary',
            onTarget && 'cursor-crosshair'
          )}
          style={{
            backgroundImage:
              'repeating-linear-gradient(90deg, var(--ink-muted) 0 1px, transparent 1px 100%)',
            backgroundSize: `${minorPx}px 8px`,
            backgroundPosition: 'left bottom',
            backgroundRepeat: 'repeat-x',
          }}
          onClick={pick}
          onPointerMove={(e) => e.pointerType === 'mouse' && e.buttons === 1 && pick(e)}
          role="presentation"
        >
          {scale.ticks.map((t) => (
            <span
              key={t}
              aria-hidden
              className="absolute bottom-0 h-[18px] border-l border-ink-secondary"
              style={{ left: `${scalePct(scale, t)}%` }}
            />
          ))}
          {bandLeft != null && bandRight != null ? (
            <span
              aria-hidden
              className="absolute bottom-0 h-[11px] border-x-2 border-ink-primary"
              style={{
                left: `${bandLeft}%`,
                width: `max(2px, ${bandRight - bandLeft}%)`,
                background: 'color-mix(in srgb, var(--ink-primary) 24%, transparent)',
              }}
            />
          ) : null}
        </div>
        <div className="relative h-4" aria-hidden>
          {scale.ticks.map((t, i) => (
            <span
              key={t}
              className={cn(
                'absolute top-0.5 font-mono text-[10.5px] leading-none tabular-nums text-ink-muted',
                i === 0
                  ? ''
                  : i === scale.ticks.length - 1
                    ? '-translate-x-full'
                    : '-translate-x-1/2'
              )}
              style={{ left: `${scalePct(scale, t)}%` }}
            >
              {axisMoney(t)}
            </span>
          ))}
        </div>
      </div>
      <p
        className="mt-1.5 min-h-[2.8em] text-meta text-ink-muted sm:min-h-[1.4em]"
        aria-live="polite"
      >
        {shown ? (
          <span className="text-ink-secondary">{shown.detail}</span>
        ) : note != null ? (
          note
        ) : observed ? (
          <>
            The band is what was observed: {money(observed.low.cents)} on{' '}
            {shortDate(observed.low.day)} to {money(observed.high.cents)} on{' '}
            {shortDate(observed.high.day)}, over {observed.days} days
            {observed.since ? ` since ${shortDate(observed.since)}` : ''}.
            {onTarget ? ' Click the rule to set a target.' : ''}
          </>
        ) : (
          'No observed prices on file; the rule shows only what was entered.'
        )}
      </p>
      {table}
    </div>
  );
}
