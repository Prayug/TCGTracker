import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import type { PokemonSet } from '../../../types/pokemon';
import { cardImageCandidates } from '../../../utils/cardImage';
import { formatCurrency, formatPercent } from '../../../utils/cardDisplay';
import { Price } from '../../../components/exchange/Price';
import { useElementWidth } from '../../../components/exchange/useElementWidth';
import { cn } from '@/lib/utils';
import {
  assignLanes,
  bandRuns,
  dayMs,
  formatDay,
  frameNo,
  logScale,
  seriesStats,
  type AnyCard,
  type Obs,
  type Sibling,
} from './model';

/** `?art=off` on a composition URL forces every frame to its fallback plate, for review. */
function artOff(): boolean {
  return (
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('art') === 'off'
  );
}

/* ───────────────────────── Art ───────────────────────── */

/**
 * Card art at true 63×88 proportions. The image is contained, never cropped
 * or stretched, and nothing is drawn over it. When no artwork loads, the
 * frame becomes a plate drawn from the print's own number, set code and name.
 */
export function Frame({
  card,
  printName,
  size = 'small',
  priority = false,
  className,
}: {
  card: AnyCard;
  /** What this print is called on the plate when there is no art. */
  printName?: string;
  size?: 'small' | 'large';
  priority?: boolean;
  className?: string;
}) {
  const key = `${card.id}|${size}`;
  const [state, setState] = useState({ key, tries: 0, loaded: false });
  if (state.key !== key) setState({ key, tries: 0, loaded: false });
  const candidates = artOff() ? [] : cardImageCandidates(card, size);
  const src = candidates[state.key === key ? state.tries : 0];
  return (
    <div
      className={cn(
        'card-art relative aspect-[63/88] w-full overflow-hidden [container-type:inline-size]',
        className
      )}
    >
      {src ? (
        <img
          key={src}
          src={src}
          alt={`${card.name}, ${card.set?.name ?? ''} ${card.number ?? ''}`.trim()}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          width={size === 'large' ? 734 : 245}
          height={size === 'large' ? 1024 : 342}
          className={cn(
            'h-full w-full object-contain transition-opacity duration-200',
            state.loaded ? 'opacity-100' : 'opacity-0'
          )}
          onLoad={() => setState((p) => (p.key === key ? { ...p, loaded: true } : p))}
          onError={() =>
            setState((p) => (p.key === key ? { ...p, tries: p.tries + 1, loaded: false } : p))
          }
        />
      ) : (
        <Plate card={card} printName={printName} />
      )}
    </div>
  );
}

/**
 * The fallback: a printer's proof plate. Safe-margin rule, registration
 * cross and rings counted from the card number, so two prints never share a
 * plate, with the real number, set code and print name set on it.
 */
function Plate({ card, printName }: { card: AnyCard; printName?: string }) {
  const digits = (card.number ?? '').replace(/\D/g, '');
  const rings = 2 + (Number(digits.slice(-2) || 0) % 3);
  const turn = (Number(digits || 0) * 37) % 90;
  const code = (card.set?.id ?? '').toUpperCase();
  return (
    <div
      role="img"
      aria-label={`${card.name}, ${code} ${card.number ?? ''}: no artwork on file`}
      className="relative h-full w-full border border-border-strong bg-surface-inset text-ink-secondary [border-radius:inherit]"
    >
      <svg viewBox="0 0 63 88" className="absolute inset-0 h-full w-full" aria-hidden>
        <g fill="none" stroke="currentColor" strokeWidth=".35">
          <rect x="4" y="4" width="55" height="80" rx="1.6" strokeDasharray="1.4 1.4" />
          <path d="M4 4L59 84M59 4L4 84" opacity=".28" />
          {Array.from({ length: rings }, (_, i) => (
            <circle key={i} cx="31.5" cy="40" r={7 + i * 5} opacity={0.9 - i * 0.2} />
          ))}
          <g transform={`rotate(${turn} 31.5 40)`}>
            <path d="M31.5 16v48M7.5 40h48" opacity=".55" />
          </g>
          <path d="M31.5 1v5M31.5 82v5M1 44h5M57 44h5" />
        </g>
      </svg>
      <div className="absolute inset-0 flex flex-col justify-between p-[9cqw]">
        <span className="flex items-baseline justify-between font-mono leading-none [font-size:clamp(7px,8.5cqw,15px)]">
          <span>{code}</span>
          <span>{card.number}</span>
        </span>
        <span className="hidden text-center font-mono font-medium leading-none text-ink-primary [@container(min-width:120px)]:block [font-size:19cqw]">
          {card.number}
        </span>
        <span className="hidden [@container(min-width:120px)]:block">
          <span className="block font-display leading-tight text-ink-primary [font-size:clamp(11px,8.5cqw,22px)]">
            {printName ?? card.name}
          </span>
          <span className="mt-[2cqw] block text-ink-muted [font-size:clamp(9px,5cqw,12px)]">
            No artwork on file
          </span>
        </span>
      </div>
    </div>
  );
}

/* ───────────────────────── Set marks and spines ───────────────────────── */

const eraYear = (date: string | null | undefined) => (date ? date.slice(0, 4) : null);

/** The set's own mark: its logo when the catalog has one, its code set in type when not. */
export function SetMark({
  setId,
  set,
  className,
}: {
  setId: string;
  set?: PokemonSet;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const logo = set?.images?.logo;
  if (logo && failed !== logo) {
    return (
      <img
        src={logo}
        alt=""
        loading="lazy"
        className={cn('h-8 w-auto max-w-[9rem] object-contain', className)}
        onError={() => setFailed(logo)}
      />
    );
  }
  return (
    <span
      className={cn(
        'inline-flex h-8 items-center border-y-2 border-rule-strong px-2 font-mono text-[13px] font-medium leading-none text-ink-primary',
        className
      )}
    >
      {setId.toUpperCase()}
    </span>
  );
}

/**
 * A spine label across the page: set mark, set, code, era and release, the
 * way a box in an archive is labelled before you open it.
 */
export function SpineBand({
  band,
  set,
  isOnePiece,
  now,
  children,
  className,
}: {
  band: Sibling['band'];
  set?: PokemonSet;
  isOnePiece: boolean;
  now: Date;
  children?: ReactNode;
  className?: string;
}) {
  const release = formatDay((set?.releaseDate ?? band.releaseDate)?.replace(/\//g, '-'), now);
  const year = eraYear(set?.releaseDate ?? band.releaseDate);
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-rule-strong bg-surface-inset px-3 py-1.5',
        className
      )}
    >
      <SetMark setId={band.id} set={set} />
      <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-secondary">
        <span className="font-display text-[17px] text-ink-primary">{band.name}</span>
        <span className="ml-2 font-mono text-[12px]">{band.id.toUpperCase()}</span>
        {set?.eraLabel ? <span> · {set.eraLabel} era</span> : null}
        {isOnePiece ? <span> · One Piece Card Game</span> : null}
        {release ? (
          <span>
            {' '}
            · released {release}
            {year && !release.includes(year) ? `, ${year}` : ''}
          </span>
        ) : null}
      </p>
      {children}
    </div>
  );
}

/* ───────────────────────── The strip ───────────────────────── */

/**
 * The contact sheet: every sibling as a numbered frame, filed by set behind
 * an upright spine. Choosing a frame swaps the whole reading. ←/→ walk the
 * frames; the frame numbers are the same ones the price scale uses.
 */
export function Strip({
  siblings,
  selectedKey,
  onSelect,
  sets,
  pending,
  label,
  dense = false,
}: {
  siblings: Sibling[];
  selectedKey: string;
  onSelect: (key: string) => void;
  sets: Map<string, PokemonSet>;
  pending: boolean;
  label: string;
  /** Smaller frames, for the Home strip. */
  dense?: boolean;
}) {
  const runs = bandRuns(siblings);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const i = siblings.findIndex((s) => s.key === selectedKey);
    const next = siblings[i + (e.key === 'ArrowRight' ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    onSelect(next.key);
    e.currentTarget
      .closest('[role="group"]')
      ?.querySelector<HTMLElement>(`[data-frame="${CSS.escape(next.key)}"]`)
      ?.focus();
  };
  let n = 0;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-x-5 gap-y-4">
      {runs.map((run, r) => {
        const set = sets.get(run.band.id.toLowerCase());
        const year = eraYear(set?.releaseDate ?? run.band.releaseDate);
        return (
          <div key={`${run.band.id}-${r}`} className="flex min-w-0 items-stretch gap-2">
            <div
              className="flex shrink-0 items-center gap-1.5 border-x border-rule-strong bg-surface-inset px-[3px] py-1.5 text-[11px] leading-none text-ink-secondary [writing-mode:vertical-rl]"
              title={run.band.name}
            >
              {set?.images?.symbol ? (
                <img
                  src={set.images.symbol}
                  alt=""
                  loading="lazy"
                  className="h-3.5 w-3.5 rotate-90 object-contain"
                />
              ) : null}
              <span className="font-mono text-ink-primary">{run.band.id.toUpperCase()}</span>
              <span className={cn('truncate', dense ? 'max-h-[5.5rem]' : 'max-h-[7rem]')}>
                {run.band.name}
              </span>
              {year ? <span className="font-mono">{year}</span> : null}
            </div>
            <ul className="flex flex-wrap gap-x-2.5 gap-y-3">
              {run.items.map((s) => {
                const no = frameNo(n);
                n += 1;
                const on = s.key === selectedKey;
                return (
                  <li
                    key={s.key}
                    className={dense ? 'w-[58px] sm:w-[64px]' : 'w-[66px] sm:w-[78px]'}
                  >
                    <button
                      type="button"
                      data-frame={s.key}
                      aria-pressed={on}
                      onClick={() => onSelect(s.key)}
                      onKeyDown={onKeyDown}
                      title={s.printLine}
                      className="group block w-full text-left focus-visible:outline-none"
                    >
                      <span
                        className={cn(
                          'mb-1 flex items-center justify-between font-mono text-[10px] leading-none',
                          on ? 'font-semibold text-ink-primary' : 'text-ink-muted'
                        )}
                      >
                        <span>{no}</span>
                        <span aria-hidden>{on ? '●' : '▸'}</span>
                      </span>
                      <span
                        className={cn(
                          'block rounded-[5px] outline-offset-[3px] group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-accent',
                          on && 'outline outline-2 outline-ink-primary',
                          s.kind === 'grade' &&
                            'border border-border-strong bg-surface-raised px-[3px] pb-[3px]'
                        )}
                      >
                        {s.kind === 'grade' ? (
                          <span className="block truncate py-[2px] text-center font-mono text-[9px] leading-none text-ink-secondary">
                            {s.label}
                          </span>
                        ) : null}
                        <Frame card={s.card} className="shadow-none" />
                      </span>
                      <span
                        className={cn(
                          'mt-1.5 line-clamp-2 text-[11px] leading-[1.25]',
                          on ? 'text-ink-primary' : 'text-ink-secondary'
                        )}
                      >
                        {s.kind === 'grade' && s.graded ? `${s.graded.soldListings} sold` : s.label}
                      </span>
                      <Price
                        value={s.price}
                        size="sm"
                        unavailableLabel="No price"
                        className="mt-0.5 block text-[12px]"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {pending ? (
        <p className="self-center text-meta text-ink-muted" aria-live="polite">
          Looking for more prints and graded holders
        </p>
      ) : null}
    </div>
  );
}

/* ───────────────────────── One scale ───────────────────────── */

function decadeLabel(v: number): string {
  if (v >= 1000) return `$${v / 1000}k`;
  return `$${v}`;
}

/**
 * Every priced frame on one log axis, labelled with its frame number. A raw
 * copy, a slab and a parallel can be thousands of dollars apart; equal
 * distances here are equal ratios, so all of them stay readable.
 */
export function OneScale({
  siblings,
  selectedKey,
  onSelect,
}: {
  siblings: Sibling[];
  selectedKey: string;
  onSelect: (key: string) => void;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(640);
  const numbered = siblings.map((s, i) => ({ s, no: frameNo(i) }));
  const priced = numbered.filter((x) => x.s.price != null);
  const unpriced = numbered.filter((x) => x.s.price == null);
  const scale = logScale(priced.map((x) => x.s.price as number));
  const selected = numbered.find((x) => x.s.key === selectedKey);

  if (priced.length === 0) {
    return (
      <p className="text-[13.5px] text-ink-secondary">
        No frame in this family has a price on file, so there is nothing to line up.
      </p>
    );
  }
  if (scale.collapsed) {
    return (
      <p className="text-[13.5px] text-ink-secondary">
        {priced.length === 1 ? 'Only one frame has a price' : 'Every priced frame reads the same'}:{' '}
        <span className="font-mono text-ink-primary">
          {formatCurrency(priced[0].s.price as number)}
        </span>
        . A scale needs two different values, so none is drawn.
        {unpriced.length ? ` ${unpriced.length} without a price.` : ''}
      </p>
    );
  }

  const padX = 16;
  const inner = Math.max(40, width - padX * 2);
  const xs = priced.map((x) => padX + scale.pos(x.s.price as number) * inner);
  const lanes = assignLanes(xs, 26);
  const laneCount = Math.max(...lanes) + 1;
  const laneH = 24;
  const axisY = laneCount * laneH + 8;
  const cheaper = selected?.s.price
    ? priced.filter((x) => (x.s.price as number) < (selected.s.price as number)).length
    : null;

  return (
    <div>
      <div ref={ref} className="relative" style={{ height: axisY + 26 }}>
        {scale.decades.map((d) => {
          const x = padX + scale.pos(d) * inner;
          return (
            <span key={d} aria-hidden>
              <span className="absolute top-0 w-px bg-rule" style={{ left: x, height: axisY }} />
              <span
                className="absolute -translate-x-1/2 font-mono text-[10.5px] text-ink-muted"
                style={{ left: x, top: axisY + 7 }}
              >
                {decadeLabel(d)}
              </span>
            </span>
          );
        })}
        <span
          aria-hidden
          className="absolute inset-x-0 h-px bg-rule-strong"
          style={{ top: axisY }}
        />
        {priced.map((x, i) => {
          const on = x.s.key === selectedKey;
          const top = (laneCount - 1 - lanes[i]) * laneH;
          return (
            <span key={x.s.key}>
              <span
                aria-hidden
                className={cn('absolute w-px', on ? 'bg-ink-primary' : 'bg-border-strong')}
                style={{ left: xs[i], top: top + 20, height: axisY - top - 20 + (on ? 5 : 0) }}
              />
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(x.s.key)}
                title={`${x.no} · ${x.s.label} · ${formatCurrency(x.s.price as number)}`}
                aria-label={`Frame ${x.no}, ${x.s.label}, ${formatCurrency(x.s.price as number)}`}
                className={cn(
                  'absolute h-5 w-6 -translate-x-1/2 rounded-[3px] border text-center font-mono text-[11px] leading-[18px]',
                  on
                    ? 'border-ink-primary bg-ink-primary font-semibold text-surface-base'
                    : 'border-border-strong bg-surface-base text-ink-secondary hover:border-ink-primary hover:text-ink-primary'
                )}
                style={{ left: xs[i], top }}
              >
                {x.no}
              </button>
            </span>
          );
        })}
      </div>
      <p className="mt-2 max-w-[68ch] text-meta text-ink-muted">
        {selected?.s.price != null && cheaper != null ? (
          <>
            Frame {selected.no} at{' '}
            <span className="font-mono text-ink-secondary">{formatCurrency(selected.s.price)}</span>{' '}
            sits above {cheaper} of the other {priced.length - 1} priced frames.{' '}
          </>
        ) : selected ? (
          <>Frame {selected.no} has no price on file, so it is not on the scale. </>
        ) : null}
        The family runs from{' '}
        <span className="font-mono text-ink-secondary">
          {formatCurrency(Math.min(...priced.map((x) => x.s.price as number)))}
        </span>{' '}
        to{' '}
        <span className="font-mono text-ink-secondary">
          {formatCurrency(Math.max(...priced.map((x) => x.s.price as number)))}
        </span>
        ,{' '}
        {scale.spread >= 10
          ? `${Math.round(scale.spread).toLocaleString('en-US')}×`
          : `${scale.spread.toFixed(1)}×`}{' '}
        apart. Log scale: each gridline is ten times the last.
        {unpriced.length
          ? ` Not on the scale, no price on file: ${unpriced.map((x) => x.no).join(', ')}.`
          : ''}
      </p>
    </div>
  );
}

/* ───────────────────────── Compact observed history ───────────────────────── */

/**
 * A small proof of the observed series: a step line (a price holds until the
 * next observation), a dot per observation, and a dashed carry across any
 * stretch with no data. A flat series is drawn flat and said to be flat.
 */
export function ProofChart({
  points,
  now,
  height = 92,
  gapDays = 21,
}: {
  points: Obs[];
  now: Date;
  height?: number;
  gapDays?: number;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(360);
  const stats = seriesStats(points, gapDays);
  if (stats.n === 0 || !stats.first || !stats.last || !stats.low || !stats.high) return null;
  const pts = points
    .filter((p) => p.price > 0)
    .map((p) => ({ t: dayMs(p.date), v: p.price }))
    .filter((p) => Number.isFinite(p.t))
    .sort((a, b) => a.t - b.t);
  const m = { l: 4, r: 4, t: 8, b: 18 };
  const iw = Math.max(20, width - m.l - m.r);
  const ih = height - m.t - m.b;
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  const lo = stats.low.price;
  const hi = stats.high.price;
  const x = (t: number) => m.l + (t1 > t0 ? ((t - t0) / (t1 - t0)) * iw : iw / 2);
  const y = (v: number) => m.t + (hi > lo ? ih - ((v - lo) / (hi - lo)) * ih : ih / 2);
  let solid = '';
  let carried = '';
  pts.forEach((p, i) => {
    if (i === 0) {
      solid += `M${x(p.t)},${y(p.v)}`;
      return;
    }
    const prev = pts[i - 1];
    if ((p.t - prev.t) / 86_400_000 > gapDays) {
      carried += `M${x(prev.t)},${y(prev.v)}H${x(p.t)}V${y(p.v)}`;
      solid += `M${x(p.t)},${y(p.v)}`;
    } else {
      solid += `H${x(p.t)}V${y(p.v)}`;
    }
  });
  const dots = pts.length <= 70;
  const summary = stats.flat
    ? `Flat: all ${stats.n} observations were ${formatCurrency(lo)}.`
    : `${stats.n} observations, low ${formatCurrency(lo)}, high ${formatCurrency(hi)}.`;
  return (
    <div ref={ref}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`Observed prices ${formatDay(stats.first.date, now)} to ${formatDay(stats.last.date, now)}. ${summary}`}
        className="block text-ink-primary"
      >
        <line x1={m.l} x2={m.l + iw} y1={m.t + ih + 4} y2={m.t + ih + 4} className="stroke-rule" />
        {carried ? (
          <path
            d={carried}
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="2 3"
            opacity=".45"
          />
        ) : null}
        <path
          d={solid}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {dots
          ? pts.map((p, i) => (
              <circle key={i} cx={x(p.t)} cy={y(p.v)} r="1.4" fill="currentColor" />
            ))
          : null}
        <circle
          cx={x(t1)}
          cy={y(pts[pts.length - 1].v)}
          r="3"
          className="fill-surface-base"
          stroke="currentColor"
          strokeWidth="1.5"
        />
        <text x={m.l} y={height - 3} className="fill-ink-muted font-mono text-[10px]">
          {formatDay(stats.first.date, now)}
        </text>
        <text
          x={m.l + iw}
          y={height - 3}
          textAnchor="end"
          className="fill-ink-muted font-mono text-[10px]"
        >
          {formatDay(stats.last.date, now)}
        </text>
      </svg>
    </div>
  );
}

/* ───────────────────────── Movement, in ink ───────────────────────── */

/** A signed change with its window. Direction is carried by the sign and arrow, not by colour. */
export function Move({
  cents,
  pct,
  since,
  className,
}: {
  cents: number | null;
  pct: number | null;
  since?: string | null;
  className?: string;
}) {
  if (cents == null || pct == null) return null;
  const Icon = cents === 0 ? Minus : cents > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 font-mono text-[13px] tabular-nums text-ink-primary',
        className
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden strokeWidth={2} />
      {cents === 0
        ? 'unchanged'
        : `${formatCurrency(cents / 100, { signed: true })} (${formatPercent(pct, { signed: true })})`}
      {since ? <span className="font-sans text-ink-muted">since {since}</span> : null}
    </span>
  );
}
