import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '@/lib/utils';
import { useElementWidth } from './useElementWidth';
import {
  cleanSeries,
  dayNumber,
  decimate,
  money,
  seriesStats,
  shortDate,
  toCents,
  type Obs,
} from './rangeMath';

/**
 * A compact proof of an observed series: a step line (a price holds until the
 * next observation, nothing is interpolated), a point per observation, and a
 * dashed carry with end ticks across any stretch longer than `gapDays` with
 * nothing observed. A flat series is drawn flat and said to be flat; an empty
 * one explains itself. Focus it and use ←/→ (Home, End) to walk the
 * observations, or drag on touch; the reading is printed beneath. Pass
 * `cursorDay` and `onCursorDay` from one parent state to several charts to
 * give them a shared time cursor.
 */
export function MiniSeries({
  points,
  label,
  height = 92,
  gapDays = 7,
  unit = 'USD',
  cursorDay,
  onCursorDay,
  emptyText = 'No observed prices on file for this print.',
  showReading = true,
  className,
}: {
  points: Obs[];
  /** What the series is, for the accessible name: "Holofoil, Near Mint". */
  label: string;
  height?: number;
  gapDays?: number;
  unit?: string;
  /** ISO day under the shared cursor, or null. Omit for a chart with its own cursor. */
  cursorDay?: string | null;
  onCursorDay?: (day: string | null) => void;
  emptyText?: string;
  /** Print the summary or the inspected reading under the chart. */
  showReading?: boolean;
  className?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(360);
  const [own, setOwn] = useState<string | null>(null);
  const series = useMemo(() => cleanSeries(points), [points]);
  const stats = useMemo(() => seriesStats(series, gapDays), [series, gapDays]);
  const drawn = useMemo(
    () => decimate(series, Math.max(24, Math.floor(width / 3)), gapDays),
    [series, width, gapDays]
  );
  const day = cursorDay !== undefined ? cursorDay : own;
  const setDay = (next: string | null) => {
    if (cursorDay === undefined) setOwn(next);
    onCursorDay?.(next);
  };

  if (!stats) {
    return <p className={cn('text-meta text-ink-muted', className)}>{emptyText}</p>;
  }

  const m = { l: 4, r: 4, t: 8, b: 18 };
  const iw = Math.max(20, width - m.l - m.r);
  const ih = height - m.t - m.b;
  const t0 = dayNumber(stats.first.date);
  const t1 = dayNumber(stats.last.date);
  const lo = stats.low.price;
  const hi = stats.high.price;
  const x = (date: string) => m.l + (t1 > t0 ? ((dayNumber(date) - t0) / (t1 - t0)) * iw : iw / 2);
  const y = (v: number) => m.t + (hi > lo ? ih - ((v - lo) / (hi - lo)) * ih : ih / 2);

  let solid = '';
  let carried = '';
  const gapTicks: number[] = [];
  drawn.forEach((p, i) => {
    if (i === 0) {
      solid += `M${x(p.date)},${y(p.price)}`;
      return;
    }
    const prev = drawn[i - 1];
    if (dayNumber(p.date) - dayNumber(prev.date) > gapDays) {
      carried += `M${x(prev.date)},${y(prev.price)}H${x(p.date)}`;
      solid += `M${x(p.date)},${y(p.price)}`;
      gapTicks.push(x(prev.date), x(p.date));
    } else {
      solid += `H${x(p.date)}V${y(p.price)}`;
    }
  });

  // The cursor reads the observation in force on that day: the latest one at or before it.
  const at = day ? [...series].reverse().find((p) => dayNumber(p.date) <= dayNumber(day)) : null;
  const flat = stats.unique === 1;
  const summary = flat
    ? stats.count === 1
      ? `Observed once: ${money(toCents(lo) as number)} on ${shortDate(stats.first.date, true)}.`
      : `Flat: all ${stats.count} observations were ${money(toCents(lo) as number)}.`
    : `${stats.count} observations, low ${money(toCents(lo) as number)} on ${shortDate(stats.low.date)}, high ${money(toCents(hi) as number)} on ${shortDate(stats.high.date)}.`;
  const gapNote = stats.gaps.length
    ? ` ${stats.gaps.length} gap${stats.gaps.length === 1 ? '' : 's'} longer than ${gapDays} days, drawn dashed.`
    : '';

  const nearest = (clientX: number, box: DOMRect) => {
    const px = ((clientX - box.left) / box.width) * width;
    let best = series[0];
    for (const p of series) if (Math.abs(x(p.date) - px) < Math.abs(x(best.date) - px)) best = p;
    return best.date;
  };
  const onPointer = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType !== 'mouse' && e.buttons === 0 && e.type === 'pointermove') return;
    setDay(nearest(e.clientX, e.currentTarget.getBoundingClientRect()));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const i = at ? series.findIndex((p) => p.date === at.date) : series.length;
    let next: number | null = null;
    if (e.key === 'ArrowLeft') next = Math.max(0, i - 1);
    else if (e.key === 'ArrowRight') next = Math.min(series.length - 1, i + 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = series.length - 1;
    else if (e.key === 'Escape') {
      setDay(null);
      return;
    }
    if (next == null) return;
    e.preventDefault();
    setDay(series[next].date);
  };

  return (
    <div ref={ref} className={className}>
      <svg
        width={width}
        height={height}
        role="img"
        tabIndex={0}
        aria-label={`${label}: observed prices in ${unit}, ${shortDate(stats.first.date, true)} to ${shortDate(stats.last.date, true)}. ${summary}${gapNote} Left and right arrow keys read each observation.`}
        className="block max-w-full touch-pan-y text-ink-primary outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
        onPointerDown={onPointer}
        onPointerMove={onPointer}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setDay(null)}
        onKeyDown={onKey}
      >
        <line
          x1={m.l}
          x2={m.l + iw}
          y1={m.t + ih + 4}
          y2={m.t + ih + 4}
          stroke="var(--chart-axis)"
        />
        {gapTicks.map((gx, i) => (
          <line
            key={`${gx}-${i}`}
            x1={gx}
            x2={gx}
            y1={m.t}
            y2={m.t + ih + 4}
            stroke="var(--chart-tick)"
            strokeWidth="1"
            strokeDasharray="1 3"
          />
        ))}
        {carried ? (
          <path
            d={carried}
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="2 3"
            opacity=".5"
          />
        ) : null}
        <path
          d={solid}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {drawn.length <= 70
          ? drawn.map((p) => (
              <circle key={p.date} cx={x(p.date)} cy={y(p.price)} r="1.4" fill="currentColor" />
            ))
          : null}
        <circle
          cx={x(stats.last.date)}
          cy={y(stats.last.price)}
          r="3"
          className="fill-surface-base"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        {at ? (
          <g pointerEvents="none">
            <line
              x1={x(at.date)}
              x2={x(at.date)}
              y1={m.t - 4}
              y2={m.t + ih + 4}
              stroke="var(--ink-secondary)"
              strokeWidth="1"
            />
            <rect
              x={x(at.date) - 3.5}
              y={y(at.price) - 3.5}
              width="7"
              height="7"
              className="fill-surface-base"
              stroke="currentColor"
              strokeWidth="1.5"
            />
          </g>
        ) : null}
        <text x={m.l} y={height - 3} className="fill-[var(--chart-tick)] font-mono text-[10px]">
          {shortDate(stats.first.date)}
        </text>
        {stats.last.date !== stats.first.date ? (
          <text
            x={m.l + iw}
            y={height - 3}
            textAnchor="end"
            className="fill-[var(--chart-tick)] font-mono text-[10px]"
          >
            {shortDate(stats.last.date)}
          </text>
        ) : null}
      </svg>
      {showReading ? (
        <p className="mt-1 min-h-[1.4em] text-meta text-ink-muted" aria-live="polite">
          {at ? (
            <span className="font-mono tabular-nums text-ink-secondary">
              {money(toCents(at.price) as number)} · {shortDate(at.date, true)}
              {at.source ? ` · ${at.source}` : ''}
            </span>
          ) : (
            `${summary}${gapNote}`
          )}
        </p>
      ) : null}
    </div>
  );
}
