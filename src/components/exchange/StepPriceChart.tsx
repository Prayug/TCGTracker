import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatCurrency } from '../../utils/cardDisplay';
import { toIsoDate } from '../../utils/priceHistory';
import { cn } from '@/lib/utils';
import { timeTicks } from './timeAxis';
import { useElementWidth } from './useElementWidth';

export interface PricePoint {
  date: string;
  price: number;
}

export interface PriceSeries {
  key: string;
  label: string;
  color: string;
  points: PricePoint[];
  /**
   * Asking prices are not sales. An `ask` series is drawn dashed with hollow
   * square points so it reads apart from observed prices without colour.
   */
  kind?: 'observed' | 'ask';
}

/** A dated vertical marker: a source change, a reprint, a cutoff. */
export interface ChartMarker {
  /** ISO day. */
  date: string;
  /** Short words printed at the top of the line: "Source changed". */
  label: string;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

const DAY = 86_400_000;

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!(max > min)) return [min];
  const span = max - min;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const norm = step0 / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + 1e-9; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

function axisMoney(v: number): string {
  if (v >= 10_000) return `$${(v / 1000).toFixed(v >= 100_000 ? 0 : 1)}k`;
  if (v >= 100) return `$${Math.round(v).toLocaleString()}`;
  if (v >= 10) return `$${v.toFixed(0)}`;
  return `$${v.toFixed(2)}`;
}

function fmtDate(t: number): string {
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * What a screen reader hears about the series: the count, the dates and the
 * spread. A flat series holds at one price; it does not range from a price to
 * the same price.
 */
function observationSummary(
  count: number,
  firstT: number,
  lastT: number,
  low: number,
  high: number
): string {
  if (count === 1) return `One observation, on ${fmtDate(firstT)}, at ${formatCurrency(low)}`;
  const span = `${count} observations from ${fmtDate(firstT)} to ${fmtDate(lastT)}`;
  if (low === high) return `${span}, holding at ${formatCurrency(low)}`;
  return `${span}, ranging ${formatCurrency(low)} to ${formatCurrency(high)}`;
}

/**
 * Honest price chart. Observations are drawn as a step line (a price holds
 * until the next observation; nothing is interpolated between trades), with
 * a dot per observation. Gaps longer than `gapDays` break the line and are
 * shown as a dashed hairline so a stale stretch reads as stale.
 *
 * Keyboard: focus the chart and use ←/→ to move between observations.
 * A data table is available for screen readers and anyone who wants numbers.
 *
 * `cursorDay` with `onCursorDay` shares one time cursor between charts;
 * `markers` draws dated vertical lines; `emptyText` replaces the chart with
 * an explanation when there is nothing to draw (without it the chart renders
 * nothing, as before).
 */
export function StepPriceChart({
  series,
  height = 240,
  gapDays = 21,
  unitLabel = 'USD',
  title,
  className,
  cursorDay,
  onCursorDay,
  markers,
  emptyText,
  domain,
}: {
  series: PriceSeries[];
  height?: number;
  gapDays?: number;
  unitLabel?: string;
  title: string;
  className?: string;
  /** ISO day under a cursor shared with other charts; null for none. Omit for a private cursor. */
  cursorDay?: string | null;
  onCursorDay?: (day: string | null) => void;
  markers?: ChartMarker[];
  /** Said in place of the chart when no series has an observation. */
  emptyText?: string;
  /**
   * Hold the axes still while points arrive (a replay reveal): the chart spans
   * at least these days (ISO) and prices, and grows only if a point falls
   * outside them.
   */
  domain?: { from?: string; to?: string; min?: number; max?: number };
}) {
  const id = useId();
  const ref = useRef<SVGSVGElement>(null);
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(720);
  const [hover, setHover] = useState<number | null>(null);
  const [tableOpen, setTableOpen] = useState(false);

  const prepared = useMemo(
    () =>
      series
        .map((s) => ({
          ...s,
          pts: s.points
            .map((p) => ({ t: Date.parse(`${toIsoDate(p.date)}T12:00:00Z`), v: p.price }))
            .filter((p) => Number.isFinite(p.t) && p.v > 0)
            .sort((a, b) => a.t - b.t),
        }))
        .filter((s) => s.pts.length > 0),
    [series]
  );

  const all = prepared.flatMap((s) => s.pts);
  const dayT = (day?: string) => (day ? Date.parse(`${toIsoDate(day)}T12:00:00Z`) : NaN);
  const keep = (v: number | undefined) => (v != null && Number.isFinite(v) && v > 0 ? [v] : []);
  const fixedT = [dayT(domain?.from), dayT(domain?.to)].filter((t) => Number.isFinite(t));
  const fixedV = [...keep(domain?.min), ...keep(domain?.max)];
  const tMin = Math.min(...all.map((p) => p.t), ...fixedT);
  const tMax = Math.max(...all.map((p) => p.t), ...fixedT);
  const vMinRaw = Math.min(...all.map((p) => p.v), ...fixedV);
  const vMaxRaw = Math.max(...all.map((p) => p.v), ...fixedV);
  // The summary speaks of the observations only, never of a fixed axis bound.
  const seenTMin = Math.min(...all.map((p) => p.t));
  const seenTMax = Math.max(...all.map((p) => p.t));
  const seenVMin = Math.min(...all.map((p) => p.v));
  const seenVMax = Math.max(...all.map((p) => p.v));
  const pad = (vMaxRaw - vMinRaw) * 0.12 || vMaxRaw * 0.08 || 1;
  const vMin = Math.max(0, vMinRaw - pad);
  const vMax = vMaxRaw + pad;
  const ticks = niceTicks(vMin, vMax, 4);
  const labelW = Math.max(...ticks.map((t) => axisMoney(t).length)) * 7.2 + 10;

  const m = { top: 10, right: 12, bottom: 26, left: labelW };
  const iw = Math.max(10, width - m.left - m.right);
  const ih = Math.max(10, height - m.top - m.bottom);
  const x = (t: number) => m.left + (tMax > tMin ? ((t - tMin) / (tMax - tMin)) * iw : iw / 2);
  const y = (v: number) => m.top + ih - ((v - vMin) / (vMax - vMin || 1)) * ih;

  const primary = prepared[0];
  const timeline = primary?.pts ?? [];

  // Day labels for short spans, month labels for long ones; see timeAxis.ts.
  const xTicks = useMemo(() => timeTicks(tMin, tMax, width < 420 ? 4 : 5), [tMin, tMax, width]);

  if (prepared.length === 0) {
    return emptyText ? (
      <p className={cn('text-meta text-ink-muted', className)}>{emptyText}</p>
    ) : null;
  }

  // With a shared cursor the inspected point is the one in force on that day.
  let sharedIndex: number | null | undefined;
  if (cursorDay !== undefined) {
    sharedIndex = null;
    if (cursorDay != null) {
      for (let i = 0; i < timeline.length; i += 1) {
        if (isoDay(timeline[i].t) <= cursorDay) sharedIndex = i;
      }
    }
  }
  const active = sharedIndex !== undefined ? sharedIndex : hover;
  const moveCursor = (index: number | null) => {
    setHover(index);
    onCursorDay?.(index == null ? null : isoDay(timeline[index].t));
  };

  const pathFor = (pts: { t: number; v: number }[]) => {
    const solid: string[] = [];
    const gaps: string[] = [];
    pts.forEach((p, i) => {
      if (i === 0) {
        solid.push(`M${x(p.t)},${y(p.v)}`);
        return;
      }
      const prev = pts[i - 1];
      const gap = (p.t - prev.t) / DAY > gapDays;
      if (gap) {
        gaps.push(`M${x(prev.t)},${y(prev.v)}L${x(p.t)},${y(p.v)}`);
        solid.push(`M${x(p.t)},${y(p.v)}`);
      } else {
        solid.push(`H${x(p.t)}V${y(p.v)}`);
      }
    });
    return { solid: solid.join(''), gaps: gaps.join('') };
  };

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const svg = ref.current;
    if (!svg || timeline.length === 0) return;
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    let best = 0;
    let bestD = Infinity;
    timeline.forEach((p, i) => {
      const d = Math.abs(x(p.t) - px);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    moveCursor(best);
  };

  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (timeline.length === 0) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const cur = active ?? timeline.length - 1;
      moveCursor(
        Math.min(timeline.length - 1, Math.max(0, cur + (e.key === 'ArrowRight' ? 1 : -1)))
      );
    } else if (e.key === 'Home') moveCursor(0);
    else if (e.key === 'End') moveCursor(timeline.length - 1);
    else if (e.key === 'Escape') moveCursor(null);
  };

  const hp = active != null ? timeline[active] : null;
  const gapCount = timeline.filter(
    (p, i) => i > 0 && (p.t - timeline[i - 1].t) / DAY > gapDays
  ).length;

  return (
    <figure className={cn('w-full', className)} aria-labelledby={`${id}-cap`}>
      <figcaption id={`${id}-cap`} className="sr-only">
        {`${title}. ${observationSummary(timeline.length, seenTMin, seenTMax, seenVMin, seenVMax)} (${unitLabel}).`}
      </figcaption>
      <div className="relative" ref={wrapRef}>
        <svg
          ref={ref}
          role="img"
          aria-label={`${title}. Use left and right arrow keys to read observations.`}
          tabIndex={0}
          width="100%"
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="block touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          onPointerMove={onMove}
          onPointerLeave={() => moveCursor(null)}
          onKeyDown={onKey}
          onBlur={() => moveCursor(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={m.left}
                x2={width - m.right}
                y1={y(t)}
                y2={y(t)}
                stroke="var(--chart-grid)"
              />
              <text
                x={m.left - 8}
                y={y(t)}
                textAnchor="end"
                dominantBaseline="middle"
                className="fill-[var(--chart-tick)] font-mono text-[11px]"
              >
                {axisMoney(t)}
              </text>
            </g>
          ))}
          {xTicks.map((tick) => {
            const px = x(tick.t);
            // A month label near either edge leans inward so it is never clipped.
            const anchor =
              tick.anchor !== 'middle'
                ? tick.anchor
                : px > width - m.right - 24
                  ? 'end'
                  : px < m.left + 24
                    ? 'start'
                    : 'middle';
            return (
              <text
                key={tick.t}
                x={px}
                y={height - 8}
                textAnchor={anchor}
                className="fill-[var(--chart-tick)] font-mono text-[11px]"
              >
                {tick.label}
              </text>
            );
          })}
          {(markers ?? []).map((mk) => {
            const t = Date.parse(`${toIsoDate(mk.date)}T12:00:00Z`);
            if (!Number.isFinite(t) || t < tMin || t > tMax) return null;
            const px = x(t);
            return (
              <g key={`${mk.date}-${mk.label}`}>
                <line
                  x1={px}
                  x2={px}
                  y1={m.top}
                  y2={m.top + ih}
                  stroke="var(--ink-secondary)"
                  strokeDasharray="1 3"
                />
                <text
                  x={px > width * 0.7 ? px - 4 : px + 4}
                  y={m.top + 9}
                  textAnchor={px > width * 0.7 ? 'end' : 'start'}
                  className="fill-[var(--ink-secondary)] font-sans text-[10.5px]"
                >
                  {mk.label}
                </text>
              </g>
            );
          })}
          <line
            x1={m.left}
            x2={width - m.right}
            y1={m.top + ih}
            y2={m.top + ih}
            stroke="var(--chart-axis, var(--border-strong))"
          />

          {prepared.map((s) => {
            const { solid, gaps } = pathFor(s.pts);
            return (
              <g key={s.key}>
                <path
                  d={gaps}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={1}
                  strokeDasharray="2 4"
                  opacity={0.7}
                />
                <path
                  d={solid}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={1.75}
                  strokeLinejoin="round"
                  strokeDasharray={s.kind === 'ask' ? '6 3' : undefined}
                />
                {s.pts.length <= 120
                  ? s.pts.map((p) =>
                      s.kind === 'ask' ? (
                        <rect
                          key={p.t}
                          x={x(p.t) - 2}
                          y={y(p.v) - 2}
                          width={4}
                          height={4}
                          fill="var(--surface-base)"
                          stroke={s.color}
                        />
                      ) : (
                        <circle key={p.t} cx={x(p.t)} cy={y(p.v)} r={1.8} fill={s.color} />
                      )
                    )
                  : null}
              </g>
            );
          })}

          {hp ? (
            <g pointerEvents="none">
              <line
                x1={x(hp.t)}
                x2={x(hp.t)}
                y1={m.top}
                y2={m.top + ih}
                stroke="var(--ink-muted)"
                strokeDasharray="3 3"
              />
              <circle
                cx={x(hp.t)}
                cy={y(hp.v)}
                r={4}
                fill="var(--surface-raised)"
                stroke={primary.color}
                strokeWidth={2}
              />
            </g>
          ) : null}
        </svg>

        {hp ? (
          <div
            className="pointer-events-none absolute top-1 rounded-md border border-border-default bg-surface-overlay px-2.5 py-1.5 shadow-popover"
            style={{
              left: `${(x(hp.t) / width) * 100}%`,
              transform:
                x(hp.t) > width * 0.6 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
            }}
            aria-live="polite"
          >
            <p className="font-mono text-[11px] text-ink-muted">{fmtDate(hp.t)}</p>
            {prepared.map((s) => {
              const at = [...s.pts].reverse().find((p) => p.t <= hp.t);
              return (
                <p
                  key={s.key}
                  className="flex items-center gap-2 font-mono text-[13px] tabular-nums"
                >
                  {prepared.length > 1 ? (
                    <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
                  ) : null}
                  {prepared.length > 1 ? (
                    <span className="font-sans text-ink-secondary">{s.label}</span>
                  ) : null}
                  {at ? formatCurrency(at.v) : '—'}
                </p>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-meta text-ink-muted">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {prepared.length > 1
            ? prepared.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-0 w-4 border-t-2"
                    style={{
                      borderColor: s.color,
                      borderTopStyle: s.kind === 'ask' ? 'dashed' : 'solid',
                    }}
                  />
                  {s.label}
                  {s.kind === 'ask' ? ' (asking, dashed)' : ''}
                </span>
              ))
            : null}
          <span>
            {timeline.length} observation{timeline.length === 1 ? '' : 's'} · step line, not
            interpolated
            {gapCount > 0
              ? ` · ${gapCount} gap${gapCount === 1 ? '' : 's'} over ${gapDays} days dashed`
              : ''}
          </span>
        </span>
        <details
          className="group open:basis-full"
          onToggle={(e) => setTableOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary className="cursor-pointer select-none text-accent hover:underline">
            Data table
          </summary>
          {/* Rendered only when open: a closed <details> still lays out its content. */}
          {tableOpen ? (
            <div className="mt-2 max-h-56 overflow-auto rounded-md border border-border-default">
              <table className="ledger">
                <thead>
                  <tr>
                    <th>Date</th>
                    {prepared.map((s) => (
                      <th key={s.key} className="num">
                        {s.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...timeline].reverse().map((p) => (
                    <tr key={p.t}>
                      <td className="font-mono">{fmtDate(p.t)}</td>
                      {prepared.map((s) => {
                        const at = s.pts.find((q) => q.t === p.t);
                        return (
                          <td key={s.key} className="num">
                            {at ? formatCurrency(at.v) : ''}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </details>
      </div>
    </figure>
  );
}
