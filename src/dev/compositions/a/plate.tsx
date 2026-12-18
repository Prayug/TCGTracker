// The annual sets its plate labels and asides in Newsreader italic; the app ships only the roman.
import '@fontsource-variable/newsreader/wght-italic.css';
import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cardImageCandidates } from '../../../utils/cardImage';
import { Price } from '../../../components/exchange/Price';
import { cn } from '@/lib/utils';
import {
  fromCents,
  hashOf,
  money,
  nearestIndex,
  shortDate,
  sourceLabel,
  stepGeometry,
  type SeriesFacts,
} from './model';

const CARD_RATIO = 63 / 88;

export interface PlateSource {
  id?: string | null;
  name: string;
  number?: string | null;
  images?: { small?: string; large?: string } | null;
  set?: { id?: string | null; name?: string | null } | null;
  tcgplayer?: { productId?: string | number } | null;
}

/**
 * The print itself. The frame takes the scan's own proportions once it has
 * loaded, so nothing is stretched and no edge (the number sits on one) is
 * cropped. Nothing is ever drawn over it. When no scan loads, the geometric
 * plate stands in; it is never another card's art.
 */
export function PlateArt({
  card,
  title,
  size = 'large',
  priority = false,
  broken = false,
  compact = false,
  className,
}: {
  card: PlateSource;
  /** Print name as captioned (One Piece names carry bracketed treatments). */
  title?: string;
  size?: 'small' | 'large';
  priority?: boolean;
  /** Skip the scan and show the fallback plate. */
  broken?: boolean;
  /** Thumbnail: the fallback shows the number only. */
  compact?: boolean;
  className?: string;
}) {
  const key = `${card.id ?? ''}|${card.images?.small ?? ''}|${card.images?.large ?? ''}|${size}`;
  const [state, setState] = useState({ key, tries: 0, ratio: null as number | null });
  if (state.key !== key) setState({ key, tries: 0, ratio: null });
  const candidates = broken ? [] : cardImageCandidates(card, size);
  const src = candidates[state.key === key ? state.tries : 0];
  const name = title ?? card.name;

  if (!src)
    return <FallbackPlate card={card} title={name} compact={compact} className={className} />;

  const loaded = state.ratio != null;
  return (
    <div
      className={cn('card-art relative w-full overflow-hidden', className)}
      style={{ aspectRatio: state.ratio ?? CARD_RATIO }}
    >
      <img
        key={src}
        src={src}
        alt={`${name}${card.set?.name ? `, ${card.set.name}` : ''}${card.number ? `, number ${card.number}` : ''}`}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        draggable={false}
        className={cn(
          'block h-full w-full object-contain transition-opacity duration-200',
          loaded ? 'opacity-100' : 'opacity-0'
        )}
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          const ratio = w > 0 && h > 0 ? w / h : CARD_RATIO;
          // Portrait scans set the frame; anything odd is letterboxed inside a card-shaped frame.
          const fitted = ratio > 0.62 && ratio < 0.8 ? ratio : CARD_RATIO;
          setState((p) => (p.key === key ? { ...p, ratio: fitted } : p));
        }}
        onError={() =>
          setState((p) => (p.key === key ? { ...p, tries: p.tries + 1, ratio: null } : p))
        }
      />
      {!loaded ? <span aria-hidden className="skeleton absolute inset-0" /> : null}
    </div>
  );
}

/**
 * Stand-in when a print has no scan on file: a registration figure whose
 * rings and turn come from the print's id, lettered with the real set code,
 * number and name. It reads as a proof awaiting its photograph.
 */
function FallbackPlate({
  card,
  title,
  compact,
  className,
}: {
  card: PlateSource;
  title: string;
  compact: boolean;
  className?: string;
}) {
  const seed = hashOf(card.id ?? card.name);
  const rings = 2 + (seed % 3);
  const turn = ((seed >>> 3) % 6) * 15;
  const setCode = card.set?.id ? card.set.id.toUpperCase() : null;
  return (
    <div
      role="img"
      aria-label={`${title}${card.number ? `, number ${card.number}` : ''}: artwork not on file`}
      className={cn(
        'card-art relative w-full overflow-hidden border border-rule-strong bg-surface-raised text-ink-primary',
        className
      )}
      style={{ aspectRatio: CARD_RATIO, containerType: 'inline-size' }}
    >
      <svg
        viewBox="0 0 63 88"
        className="absolute inset-0 h-full w-full text-ink-muted"
        aria-hidden
      >
        <rect
          x="3.5"
          y="3.5"
          width="56"
          height="81"
          fill="none"
          stroke="currentColor"
          strokeWidth="0.2"
        />
        <g transform="translate(31.5 37)" fill="none" stroke="currentColor" strokeWidth="0.22">
          {Array.from({ length: rings }, (_, i) => (
            <circle key={i} r={8 + i * 4.5} />
          ))}
          <rect x="-12" y="-12" width="24" height="24" transform={`rotate(${turn})`} />
          <line x1="-26" x2="26" />
          <line y1="-26" y2="26" />
        </g>
      </svg>
      {compact ? (
        <span
          className="absolute inset-0 flex items-center justify-center font-mono font-medium"
          style={{ fontSize: 'max(9px, 17cqw)', paddingBottom: '16%' }}
        >
          <span className="bg-surface-raised px-[0.2em]">{card.number ?? '?'}</span>
        </span>
      ) : (
        <span
          className="absolute inset-0 flex flex-col justify-between"
          style={{ padding: '9cqw' }}
        >
          <span
            className="flex items-baseline justify-between font-mono text-ink-secondary"
            style={{ fontSize: 'max(9px, 5cqw)' }}
          >
            <span>{setCode ?? ''}</span>
            <span>{card.number ? `No. ${card.number}` : ''}</span>
          </span>
          <span
            className="self-center bg-surface-raised px-[0.25em] font-mono font-medium leading-none"
            style={{ fontSize: 'max(14px, 13cqw)', marginTop: '-22cqw' }}
          >
            {card.number ?? '?'}
          </span>
          <span className="min-w-0">
            <span
              className="line-clamp-3 font-display font-medium leading-[1.12]"
              style={{ fontSize: 'max(12px, 8.4cqw)' }}
            >
              {title}
            </span>
            <span
              className="mt-[0.3em] block truncate text-ink-secondary"
              style={{ fontSize: 'max(9.5px, 4.6cqw)' }}
            >
              {card.set?.name ?? ''}
            </span>
            <span className="block text-ink-muted" style={{ fontSize: 'max(9.5px, 4.6cqw)' }}>
              Artwork not on file
            </span>
          </span>
        </span>
      )}
    </div>
  );
}

/**
 * The important number, set as typography. A missing price is said in
 * words; it is never a zero.
 */
export function PriceFigure({
  cents,
  loading = false,
  className,
  unknownLabel = 'Price unknown',
}: {
  cents: number | null;
  loading?: boolean;
  className?: string;
  unknownLabel?: string;
}) {
  if (cents == null || cents <= 0) {
    return loading ? (
      <span
        aria-hidden
        className={cn('skeleton inline-block h-[1em] w-[5.5ch] rounded', className)}
      />
    ) : (
      <span className="font-display text-[22px] italic leading-tight text-ink-secondary">
        {unknownLabel}
      </span>
    );
  }
  return <Price value={fromCents(cents)} size="xl" className={className} />;
}

const VB_W = 1000;
const VB_H = 100;

/**
 * Observed prices as a thin step line. In the margin it is a still figure;
 * with `inspect` it becomes a slider over the observations (pointer, touch,
 * arrow keys) with the reading printed beneath. Gaps are left empty and
 * marked on the baseline. A flat record is drawn flat.
 */
export function StepLine({
  facts,
  height = 56,
  inspect = false,
  label,
  className,
}: {
  facts: SeriesFacts;
  height?: number;
  inspect?: boolean;
  /** What the line shows, for assistive tech. */
  label: string;
  className?: string;
}) {
  const id = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const geometry = useMemo(
    () => stepGeometry(facts, { width: VB_W, height: VB_H, padY: 6 }),
    [facts]
  );
  const { points, first, last, low, high } = facts;
  if (!first || !last || !low || !high) return null;

  const at = cursor != null && cursor < points.length ? cursor : points.length - 1;
  const reading = points[at];
  const dot = geometry.dots[at];
  const summary = `${label}. ${points.length} observation${points.length === 1 ? '' : 's'} from ${shortDate(first.t, true)} to ${shortDate(last.t, true)}, low ${money(low.cents)}, high ${money(high.cents)}.`;

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const rect = plot.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    setCursor(nearestIndex(facts, (e.clientX - rect.left) / rect.width));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step) {
      e.preventDefault();
      setCursor(Math.min(points.length - 1, Math.max(0, at + step)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setCursor(0);
    } else if (e.key === 'End' || e.key === 'Escape') {
      e.preventDefault();
      setCursor(null);
    }
  };

  const svg = (
    <svg
      viewBox={`0 0 ${VB_W} ${VB_H}`}
      preserveAspectRatio="none"
      className="absolute inset-0 h-full w-full overflow-visible text-ink-primary"
      aria-hidden
    >
      {geometry.gaps.map((g) => (
        <line
          key={g.x1}
          x1={g.x1}
          x2={g.x2}
          y1={VB_H}
          y2={VB_H}
          stroke="var(--ink-muted)"
          strokeWidth={1}
          strokeDasharray="1 3"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {geometry.runs.map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={inspect ? 1.5 : 1.25}
          strokeLinejoin="miter"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );

  const marks = (
    <>
      {geometry.dots.map((d, i) =>
        d.lone && i !== at ? (
          <span
            key={d.x}
            aria-hidden
            className="absolute h-[4px] w-[4px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink-primary"
            style={{ left: `${d.x / 10}%`, top: `${d.y}%` }}
          />
        ) : null
      )}
      {inspect && cursor != null ? (
        <span
          aria-hidden
          className="absolute inset-y-0 w-px bg-ink-muted"
          style={{ left: `${dot.x / 10}%` }}
        />
      ) : null}
      <span
        aria-hidden
        className="absolute h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-surface-base bg-accent"
        style={{ left: `${dot.x / 10}%`, top: `${dot.y}%` }}
      />
    </>
  );

  if (!inspect) {
    return (
      <div className={className}>
        <div role="img" aria-label={summary} className="relative" style={{ height }}>
          {svg}
          {marks}
        </div>
        <p className="mt-1.5 flex justify-between font-mono text-[10.5px] leading-none text-ink-muted">
          <span>{shortDate(first.t)}</span>
          {points.length > 1 ? <span>{shortDate(last.t)}</span> : null}
        </p>
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
        <div
          className="flex flex-col justify-between py-[3px] text-right font-mono text-[11px] leading-none text-ink-muted"
          aria-hidden
        >
          {high.cents === low.cents ? (
            <span className="my-auto">{money(high.cents)}</span>
          ) : (
            <>
              <span>{money(high.cents)}</span>
              <span>{money(low.cents)}</span>
            </>
          )}
        </div>
        <div
          ref={plot}
          role="slider"
          tabIndex={0}
          aria-label={`${label}. Arrow keys step through observations.`}
          aria-describedby={`${id}-reading`}
          aria-valuemin={0}
          aria-valuemax={points.length - 1}
          aria-valuenow={at}
          aria-valuetext={`${shortDate(reading.t, true)}: ${money(reading.cents)}`}
          className="relative cursor-crosshair touch-pan-y border-y border-rule outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
          style={{ height }}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse') setCursor(null);
          }}
          onKeyDown={onKey}
        >
          {svg}
          {marks}
        </div>
        <span />
        <p className="mt-1.5 flex justify-between font-mono text-[10.5px] leading-none text-ink-muted">
          <span>{shortDate(first.t, true)}</span>
          {points.length > 1 ? <span>{shortDate(last.t, true)}</span> : null}
        </p>
      </div>
      <p id={`${id}-reading`} className="mt-3 text-[13px] text-ink-secondary" aria-live="polite">
        <span className="font-mono tabular-nums text-ink-primary">{money(reading.cents)}</span>
        {' on '}
        {shortDate(reading.t, true)}
        {reading.source ? ` · ${sourceLabel(reading.source)}` : ''}
        {cursor == null ? ' · latest observation' : ''}
      </p>
    </div>
  );
}

/**
 * A catalogue caption line: set, number, finish, edition, separated by thin
 * dots. Short parts (a number, a finish) never break across lines; a long set
 * name may.
 */
export function EntryLine({ parts, className }: { parts: string[]; className?: string }) {
  return (
    <p className={cn('text-[13.5px] text-ink-secondary', className)}>
      {parts.map((part, i) => (
        <span key={`${i}-${part}`}>
          {i > 0 ? ' · ' : null}
          <span className={part.length <= 24 ? 'whitespace-nowrap' : undefined}>{part}</span>
        </span>
      ))}
    </p>
  );
}
