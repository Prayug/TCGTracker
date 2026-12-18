import {
  useId,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { cardImageCandidates } from '../../../utils/cardImage';
import { useElementWidth } from '../../../components/exchange/useElementWidth';
import { cn } from '@/lib/utils';
import {
  CONDITIONS,
  axisMoney,
  buildScale,
  dayNumber,
  money,
  scalePct,
  shortDate,
  stackLabels,
  toCents,
  type Condition,
  type Mark,
  type MarkTone,
  type Obs,
} from './counter';
import { composeCardPath, printCode, setCode, sourceName, type AnyCard } from './data';

/* ───────────────────────────── Art on the mat ───────────────────────────── */

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Stand-in for a print whose art cannot be shown. It is drawn, not borrowed:
 * a plate of arcs seeded by the print's own id, with the number, set code and
 * print name set as type. It never resembles a card face.
 */
function ArtStandIn({ card, isOP }: { card: AnyCard; isOP: boolean }) {
  const seed = hash(card.id);
  const cells = Array.from({ length: 20 }, (_, i) => (seed >>> (i * 3) % 29) & 3);
  const arcs = cells
    .map((turn, i) => {
      const x = 6.5 + (i % 5) * 10;
      const y = 14 + Math.floor(i / 5) * 10;
      const [sx, sy, ex, ey] = [
        [x, y + 10, x + 10, y],
        [x, y, x + 10, y + 10],
        [x + 10, y, x, y + 10],
        [x + 10, y + 10, x, y],
      ][turn];
      return `M${sx} ${sy}A10 10 0 0 ${turn % 2} ${ex} ${ey}`;
    })
    .join('');
  const number = isOP ? card.number : `${card.number}`;
  return (
    <div
      role="img"
      aria-label={`${card.name}, ${setCode(card)} ${number}: artwork not on file`}
      className="relative h-full w-full border border-rule-strong bg-surface-raised text-ink-primary [border-radius:inherit] [container-type:inline-size]"
    >
      <svg
        viewBox="0 0 63 88"
        className="absolute inset-0 h-full w-full text-ink-muted"
        aria-hidden
      >
        <rect
          x="3"
          y="3"
          width="57"
          height="82"
          rx="2"
          fill="none"
          stroke="currentColor"
          strokeWidth=".3"
        />
        <path d={arcs} fill="none" stroke="currentColor" strokeWidth=".45" opacity=".55" />
        <path d="M6.5 14h50v40h-50z" fill="none" stroke="currentColor" strokeWidth=".3" />
      </svg>
      <span className="absolute left-[10%] right-[10%] top-[6.5%] flex items-baseline justify-between font-mono text-[4.6cqw] leading-none text-ink-secondary">
        <span>{setCode(card)}</span>
        <span>Art not on file</span>
      </span>
      <span className="absolute bottom-[8%] left-[10%] right-[10%]">
        <span className="block font-mono text-[11cqw] font-medium leading-none tabular-nums">
          {number}
        </span>
        <span className="mt-[3cqw] line-clamp-3 block font-display text-[7.4cqw] leading-[1.12]">
          {card.name}
        </span>
      </span>
    </div>
  );
}

/**
 * One print's art at true 63:88, never stretched or cropped. Walks the print's
 * own image URLs before giving up, then shows the drawn stand-in.
 */
export function PrintArt({
  card,
  isOP,
  size = 'large',
  priority = false,
  broken = false,
  className,
}: {
  card: AnyCard;
  isOP: boolean;
  size?: 'small' | 'large';
  priority?: boolean;
  /** Study control: show the stand-in without waiting for a failure. */
  broken?: boolean;
  className?: string;
}) {
  const candidates = useMemo(() => cardImageCandidates(card, size), [card, size]);
  const key = `${card.id}|${size}`;
  const [state, setState] = useState({ key, tries: 0, loaded: false });
  const live = state.key === key ? state : { key, tries: 0, loaded: false };
  const src = broken ? undefined : candidates[live.tries];
  return (
    <div className={cn('card-art relative aspect-[63/88] w-full overflow-hidden', className)}>
      {src ? (
        <img
          key={src}
          src={src}
          alt={`${card.name}, ${card.set?.name ?? ''} ${printCode(card, isOP)}`}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          className={cn(
            'h-full w-full object-contain transition-opacity duration-200',
            live.loaded ? 'opacity-100' : 'opacity-0'
          )}
          onLoad={() => setState({ key, tries: live.tries, loaded: true })}
          onError={() => setState({ key, tries: live.tries + 1, loaded: false })}
        />
      ) : (
        <ArtStandIn card={card} isOP={isOP} />
      )}
    </div>
  );
}

/** What distinguishes a One Piece parallel: the bracketed part of its catalog name. */
function parallelLabel(name: string): string {
  const tags = [...name.matchAll(/\(([^)]+)\)/g)].map((m) => m[1]).filter((t) => !/^\d+$/.test(t));
  return tags.length > 0 ? tags.join(', ') : 'Base print';
}

/**
 * Sibling prints side by side: thumbnail, number, what sets each apart, price.
 * With `onPick` a print is swapped onto the counter in place; without it each
 * one links to its research page.
 */
export function PrintStrip({
  prints,
  currentId,
  isOP,
  currentCents,
  onPick,
  className,
}: {
  prints: AnyCard[];
  currentId: string | null;
  isOP: boolean;
  /** The basis of the print on the counter, so the page never states two prices for it. */
  currentCents?: number | null;
  onPick?: (card: AnyCard) => void;
  className?: string;
}) {
  return (
    <ul className={cn('flex snap-x gap-2 overflow-x-auto pb-2', className)}>
      {prints.map((p) => {
        const current = p.id === currentId;
        const cents = current && currentCents != null ? currentCents : toCents(p.marketPrice);
        const frame = cn(
          'block w-full rounded-md border p-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
          current
            ? 'border-ink-primary bg-surface-raised'
            : 'border-transparent hover:border-rule-strong'
        );
        const body = (
          <>
            <PrintArt card={p} isOP={isOP} size="small" className="shadow-none" />
            <span className="mt-1.5 block truncate font-mono text-[11.5px] text-ink-secondary">
              {isOP ? printCode(p, true) : `No. ${p.number}`}
            </span>
            <span className="block truncate text-[11.5px] text-ink-muted">
              {isOP ? parallelLabel(p.name) : (p.rarity ?? 'Rarity not on file')}
            </span>
            <span className="mt-0.5 block font-mono text-[12.5px] tabular-nums text-ink-primary">
              {cents != null ? money(cents) : <span className="text-ink-muted">No price</span>}
            </span>
          </>
        );
        return (
          <li key={p.id} className="w-[104px] shrink-0 snap-start">
            {onPick ? (
              <button
                type="button"
                aria-pressed={current}
                aria-label={`Put ${p.name}, ${printCode(p, isOP)} on the counter`}
                onClick={() => onPick(p)}
                className={frame}
              >
                {body}
              </button>
            ) : (
              <Link
                to={composeCardPath(p.id)}
                aria-current={current ? 'true' : undefined}
                className={frame}
              >
                {body}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const RULER_X = Array.from({ length: 13 }, (_, i) => `M${i * 5} ${i % 2 ? 5 : 0}V10`).join('');
const RULER_Y = Array.from({ length: 18 }, (_, i) => `M${i % 2 ? 5 : 0} ${i * 5}H10`).join('');

/**
 * The counter mat: a ruled surface with the card laid on it and a millimetre
 * rule along two edges. The grid is true to the card (one square is 10 mm),
 * so the proportions are checkable, not decorative.
 */
export function Mat({
  width,
  children,
  className,
  caption = '63 × 88 mm',
}: {
  /** Card width as a CSS length. */
  width: string;
  children: ReactNode;
  className?: string;
  caption?: string;
}) {
  const style = {
    '--w': width,
    '--cm': 'calc(var(--w) / 6.3)',
    backgroundImage:
      'linear-gradient(var(--rule) 1px, transparent 1px), linear-gradient(90deg, var(--rule) 1px, transparent 1px)',
    backgroundSize: 'var(--cm) var(--cm)',
    backgroundPosition: '28px 28px',
  } as CSSProperties;
  return (
    <div className={cn('relative bg-surface-inset pb-7 pl-7 pr-5 pt-7', className)} style={style}>
      <svg
        aria-hidden
        viewBox="0 0 63 10"
        preserveAspectRatio="none"
        className="absolute left-7 top-[14px] h-[10px] w-[var(--w)] text-ink-muted"
      >
        <path d={RULER_X} stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1" />
      </svg>
      <svg
        aria-hidden
        viewBox="0 0 10 88"
        preserveAspectRatio="none"
        className="absolute left-[14px] top-7 w-[10px] text-ink-muted"
        style={{ height: 'calc(var(--w) * 88 / 63)' }}
      >
        <path d={RULER_Y} stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1" />
      </svg>
      <span
        aria-hidden
        className="absolute left-7 top-[1px] font-mono text-[9.5px] leading-[13px] text-ink-muted"
      >
        0
      </span>
      <span
        aria-hidden
        className="absolute top-[1px] -translate-x-1/2 font-mono text-[9.5px] leading-[13px] text-ink-muted"
        style={{ left: 'calc(28px + var(--w) * 60 / 63)' }}
      >
        60
      </span>
      <div className="w-[var(--w)]">{children}</div>
      <p className="absolute bottom-1.5 left-7 font-mono text-[10.5px] text-ink-muted">{caption}</p>
    </div>
  );
}

/* ───────────────────────────── The range scale ───────────────────────────── */

const FLAG: Record<MarkTone, string> = {
  basis: 'bg-ink-primary text-surface-base',
  ask: 'bg-accent text-accent-foreground',
  paid: 'border border-gold bg-surface-base text-gold',
  target: 'border border-dashed border-ink-muted bg-surface-base text-ink-secondary',
  comp: 'border border-rule-strong bg-surface-base text-ink-muted',
};

const STEM: Record<MarkTone, string> = {
  basis: 'border-l-2 border-ink-primary',
  ask: 'border-l-2 border-accent',
  paid: 'border-l-2 border-gold',
  target: 'border-l border-dashed border-ink-muted',
  comp: 'border-l border-rule-strong',
};

const ROW = 24;

/**
 * One rule, every number that matters on it: the observed low-to-high band and
 * a flag for each of basis, seller, paid and target. Flags stack instead of
 * overlapping. With a single unique value there is no range to draw, so the
 * rule says what was observed instead.
 */
export function RangeScale({
  marks,
  low,
  high,
  observedDays,
  since,
  onTarget,
  emptyText = 'No price on file for this print.',
  note,
  className,
}: {
  marks: Mark[];
  low: Obs | null;
  high: Obs | null;
  observedDays: number;
  since: string | null;
  /** When given, clicking or dragging on the rule sets a target. */
  onTarget?: (cents: number) => void;
  emptyText?: string;
  /** The resting line under the rule, when the rule carries something other than an observed band. */
  note?: ReactNode;
  className?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(560);
  const [active, setActive] = useState<string | null>(null);
  const lowC = low ? toCents(low.price) : null;
  const highC = high ? toCents(high.price) : null;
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

  if (scale.collapsed) {
    const only = marks.find((m) => m.tone === 'basis') ?? marks[0];
    return (
      <div className={className}>
        <div className="relative h-7 border-b border-rule-strong" aria-hidden>
          <span className="absolute bottom-0 left-1/2 h-full border-l-2 border-ink-primary" />
        </div>
        <p className="mt-2 text-center font-mono text-[12.5px] tabular-nums text-ink-primary">
          {money(scale.min)}
        </p>
        <p className="mt-1 text-center text-meta text-ink-muted">
          {observedDays > 1 && since
            ? `One price on all ${observedDays} observed days since ${shortDate(since)}. There is no range to draw.`
            : observedDays === 1 && since
              ? `Observed once, on ${shortDate(since)}. There is no range yet.`
              : (only?.detail ?? 'One value, no range.')}
        </p>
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

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    if (!onTarget) return;
    const box = e.currentTarget.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const raw = scale.min + share * (scale.max - scale.min);
    const step = Math.max(1, scale.minor / 2);
    onTarget(Math.round(raw / step) * step);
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
                className={cn('absolute bottom-0 w-0', STEM[m.tone])}
                style={{
                  left: px(m.cents) - (m.tone === 'target' || m.tone === 'comp' ? 0.5 : 1),
                  top: (depth - row) * ROW - 2,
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
                        onTarget(Math.max(1, m.cents + dir * Math.max(1, scale.minor / 2)));
                      }
                    : undefined
                }
                aria-label={m.detail}
                className={cn(
                  'absolute z-10 h-[20px] whitespace-nowrap rounded-[3px] px-1.5 font-mono text-[11.5px] leading-[20px] tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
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
            'relative h-8 border-b-2 border-ink-primary',
            onTarget && 'cursor-crosshair'
          )}
          style={{
            backgroundImage:
              'repeating-linear-gradient(90deg, var(--rule-strong) 0 1px, transparent 1px 100%)',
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
        className="mt-1.5 min-h-[2.6em] text-meta text-ink-muted sm:min-h-[1.4em]"
        aria-live="polite"
      >
        {shown ? (
          <span className="text-ink-secondary">{shown.detail}</span>
        ) : note != null ? (
          note
        ) : low && high && lowC != null && highC != null ? (
          <>
            The band is what was observed: {money(lowC)} on {shortDate(low.date)} to {money(highC)}{' '}
            on {shortDate(high.date)}, over {observedDays} days
            {since ? ` since ${shortDate(since)}` : ''}.
            {onTarget ? ' Click the rule to set a target.' : ''}
          </>
        ) : (
          'No observed prices on file; the rule shows only what you entered.'
        )}
      </p>
    </div>
  );
}

/* ───────────────────────────── Observed prices ───────────────────────────── */

const REF_STROKE: Record<MarkTone, string> = {
  basis: 'text-ink-primary',
  ask: 'text-accent',
  paid: 'text-gold',
  target: 'text-ink-muted',
  comp: 'text-ink-muted',
};

/**
 * Observed prices as steps with a point per observation. A price holds until
 * the next observation; a stretch with nothing observed is drawn as a hatched
 * gap and the line does not cross it. Arrow keys walk the observations.
 */
export function Trace({
  series,
  refs = [],
  height = 220,
  gapDays = 7,
  compact = false,
  title,
  className,
}: {
  series: Obs[];
  refs?: Mark[];
  height?: number;
  gapDays?: number;
  compact?: boolean;
  title: string;
  className?: string;
}) {
  const id = useId();
  const [ref, width] = useElementWidth<HTMLDivElement>(compact ? 320 : 720);
  const [cursor, setCursor] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const pts = useMemo(
    () => series.map((o) => ({ ...o, day: dayNumber(o.date), cents: toCents(o.price) as number })),
    [series]
  );
  const scale = useMemo(() => {
    const own = pts.map((p) => p.cents);
    if (own.length === 0) return null;
    const lo = Math.min(...own);
    const hi = Math.max(...own);
    // A reference far outside the observed prices would flatten the trace; it is named at the edge instead.
    const near = refs.filter((r) => r.cents >= lo * 0.6 && r.cents <= hi * 1.4).map((r) => r.cents);
    const s = buildScale([...own, ...near], compact ? 2 : 4);
    if (!s || !s.collapsed) return s;
    return buildScale([Math.round(lo * 0.9), Math.round(lo * 1.1)], 2);
  }, [pts, refs, compact]);

  if (!scale || pts.length === 0) {
    return (
      <div className={className}>
        <div className="border-y border-dashed border-rule-strong py-6 text-center text-meta text-ink-muted">
          No prices have been observed for this print yet.
        </div>
      </div>
    );
  }

  const m = compact ? { t: 6, r: 6, b: 4, l: 6 } : { t: 10, r: 10, b: 22, l: 46 };
  const iw = Math.max(10, width - m.l - m.r);
  const ih = Math.max(10, height - m.t - m.b);
  const d0 = pts[0].day;
  const d1 = pts[pts.length - 1].day;
  const x = (day: number) => m.l + (d1 > d0 ? ((day - d0) / (d1 - d0)) * iw : iw / 2);
  const y = (cents: number) => m.t + ih - ((cents - scale.min) / (scale.max - scale.min)) * ih;

  let line = '';
  let dots = '';
  const gaps: Array<{ from: number; to: number; days: number }> = [];
  pts.forEach((p, i) => {
    const prev = pts[i - 1];
    const px = x(p.day).toFixed(1);
    const py = y(p.cents).toFixed(1);
    dots += `M${px} ${py}h.01`;
    if (!prev || p.day - prev.day > gapDays) {
      if (prev) gaps.push({ from: x(prev.day), to: x(p.day), days: p.day - prev.day });
      line += `M${px} ${py}`;
    } else {
      line += `H${px}V${py}`;
    }
  });
  const flat = new Set(pts.map((p) => p.cents)).size === 1;
  const at = cursor != null ? pts[Math.min(pts.length - 1, cursor)] : pts[pts.length - 1];
  const dense = pts.length > 160;

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const day = d0 + ((e.clientX - box.left - m.l) / iw) * (d1 - d0);
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(p.day - day) < Math.abs(pts[best].day - day)) best = i;
    });
    setCursor(best);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const last = pts.length - 1;
    const now = cursor ?? last;
    const next =
      e.key === 'ArrowLeft'
        ? Math.max(0, now - 1)
        : e.key === 'ArrowRight'
          ? Math.min(last, now + 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next == null) return;
    e.preventDefault();
    setCursor(next);
  };

  return (
    <figure className={className}>
      <figcaption className="sr-only">{title}</figcaption>
      <p
        className="flex flex-wrap items-baseline gap-x-2 font-mono text-[12px] tabular-nums text-ink-secondary"
        aria-live="polite"
      >
        <span className="text-ink-primary">{money(at.cents)}</span>
        <span>{shortDate(at.date, !compact)}</span>
        {sourceName(at.source) ? (
          <span className="font-sans text-ink-muted">{sourceName(at.source)}</span>
        ) : null}
        {cursor == null ? (
          <span className="font-sans text-ink-muted">latest observation</span>
        ) : null}
      </p>
      <div ref={ref} className="mt-1">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-labelledby={`${id}-d`}
          tabIndex={0}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={(e) => e.pointerType === 'mouse' && setCursor(null)}
          onKeyDown={onKey}
          onBlur={() => setCursor(null)}
          className="block touch-pan-y select-none overflow-visible focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <desc id={`${id}-d`}>
            {`${title}. ${pts.length} observations from ${shortDate(pts[0].date, true)} to ${shortDate(at.date, true)}. Use the left and right arrow keys to read each one.`}
          </desc>
          {compact
            ? null
            : scale.ticks.map((t) => (
                <g key={t} className="text-ink-muted">
                  <line x1={m.l} x2={width - m.r} y1={y(t)} y2={y(t)} stroke="var(--rule)" />
                  <text
                    x={m.l - 8}
                    y={y(t) + 3.5}
                    textAnchor="end"
                    className="fill-current font-mono text-[10.5px]"
                  >
                    {axisMoney(t)}
                  </text>
                </g>
              ))}
          {gaps.map((g) => (
            <g key={g.from} className="text-ink-muted">
              <rect
                x={g.from + 2}
                y={m.t}
                width={Math.max(0, g.to - g.from - 4)}
                height={ih}
                fill="currentColor"
                opacity=".07"
              />
              <line
                x1={g.from + 2}
                x2={g.from + 2}
                y1={m.t}
                y2={m.t + ih}
                stroke="currentColor"
                strokeDasharray="2 3"
              />
              <line
                x1={g.to - 2}
                x2={g.to - 2}
                y1={m.t}
                y2={m.t + ih}
                stroke="currentColor"
                strokeDasharray="2 3"
              />
              {!compact && g.to - g.from > 96 ? (
                <text
                  x={(g.from + g.to) / 2}
                  y={m.t + 12}
                  textAnchor="middle"
                  className="fill-current text-[10.5px]"
                >
                  {g.days} days, nothing observed
                </text>
              ) : null}
            </g>
          ))}
          {refs.map((r) => {
            const inside = r.cents >= scale.min && r.cents <= scale.max;
            if (!inside) return null;
            return (
              <line
                key={r.key}
                x1={m.l}
                x2={width - m.r}
                y1={y(r.cents)}
                y2={y(r.cents)}
                stroke="currentColor"
                strokeWidth={r.tone === 'target' ? 1 : 1.25}
                strokeDasharray={
                  r.tone === 'target' ? '3 3' : r.tone === 'paid' ? '6 3' : undefined
                }
                className={REF_STROKE[r.tone]}
              />
            );
          })}
          <path
            d={line}
            fill="none"
            stroke="var(--ink-primary)"
            strokeWidth={compact ? 1.25 : 1.5}
            strokeLinejoin="miter"
          />
          <path
            d={dots}
            fill="none"
            stroke="var(--ink-primary)"
            strokeWidth={dense ? 2.4 : compact ? 3 : 4}
            strokeLinecap="round"
          />
          <circle
            cx={x(at.day)}
            cy={y(at.cents)}
            r={compact ? 3 : 4}
            fill="var(--surface-base)"
            stroke="var(--ink-primary)"
            strokeWidth="1.5"
          />
          {cursor != null ? (
            <line
              x1={x(at.day)}
              x2={x(at.day)}
              y1={m.t}
              y2={m.t + ih}
              stroke="var(--ink-muted)"
              strokeDasharray="2 2"
            />
          ) : null}
          {compact ? null : (
            <g className="fill-current font-mono text-[10.5px] text-ink-muted">
              <text x={m.l} y={height - 6}>
                {shortDate(pts[0].date, true)}
              </text>
              <text x={width - m.r} y={height - 6} textAnchor="end">
                {shortDate(pts[pts.length - 1].date, true)}
              </text>
            </g>
          )}
        </svg>
      </div>
      {refs.length > 0 && !compact ? (
        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-meta text-ink-muted">
          {refs.map((r) => {
            const inside = r.cents >= scale.min && r.cents <= scale.max;
            return (
              <li key={r.key} className="flex items-center gap-1.5">
                <svg width="18" height="6" aria-hidden className={REF_STROKE[r.tone]}>
                  <line
                    x1="0"
                    x2="18"
                    y1="3"
                    y2="3"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeDasharray={
                      r.tone === 'target' ? '3 3' : r.tone === 'paid' ? '6 3' : undefined
                    }
                  />
                </svg>
                {r.label} {money(r.cents)}
                {inside ? '' : r.cents > scale.max ? ', above this chart' : ', below this chart'}
              </li>
            );
          })}
        </ul>
      ) : null}
      {flat ? (
        <p className="mt-1.5 text-meta text-ink-secondary">
          Flat: {money(pts[0].cents)} on{' '}
          {pts.length === 1
            ? `the one observed day, ${shortDate(pts[0].date, true)}`
            : `all ${pts.length} observed days, ${shortDate(pts[0].date)} to ${shortDate(pts[pts.length - 1].date, true)}`}
          . Nothing else was observed, so no trend is drawn.
        </p>
      ) : null}
      {compact ? (
        <p className="mt-1 flex justify-between font-mono text-[10.5px] text-ink-muted">
          <span>{shortDate(pts[0].date)}</span>
          <span>
            {pts.length} observed days
            {gaps.length ? `, ${gaps.length} gap${gaps.length > 1 ? 's' : ''}` : ''}
          </span>
          <span>{shortDate(pts[pts.length - 1].date)}</span>
        </p>
      ) : (
        <div className="mt-2">
          <button
            type="button"
            className="text-[12.5px] text-accent hover:underline"
            aria-expanded={table}
            onClick={() => setTable((v) => !v)}
          >
            {table ? 'Hide' : 'Show'} the {pts.length} observations as a table
          </button>
          {table ? (
            <div className="mt-2 max-h-64 overflow-auto border-y border-rule">
              <table className="ledger w-full text-[12.5px]">
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col" className="num">
                      Price (USD)
                    </th>
                    <th scope="col">Source</th>
                  </tr>
                </thead>
                <tbody>
                  {[...pts].reverse().map((p) => (
                    <tr key={p.date}>
                      <td>{shortDate(p.date, true)}</td>
                      <td className="num">{money(p.cents)}</td>
                      <td>{sourceName(p.source) ?? 'not recorded'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      )}
    </figure>
  );
}

/* ───────────────────────────── Slips and fields ───────────────────────────── */

/**
 * A receipt slip: one line at rest, opens in place. The perforated edges are
 * the only decoration; the content is a plain list of facts.
 */
export function Slip({
  summary,
  children,
  label,
  open: controlled,
  onOpenChange,
  className,
}: {
  summary: ReactNode;
  children: ReactNode;
  /** What this slip is: the quiet word at its left edge. */
  label: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const id = useId();
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const toggle = () => {
    setOwn(!open);
    onOpenChange?.(!open);
  };
  return (
    <div className={cn('border-b border-dashed border-rule-strong', className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        className="flex min-h-[44px] w-full items-center gap-2 py-1.5 text-left hover:bg-surface-hover/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span className="w-[4.5rem] shrink-0 text-meta text-ink-muted">{label}</span>
        <span className="min-w-0 flex-1 font-mono text-[12.5px] tabular-nums text-ink-primary">
          {summary}
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            'h-4 w-4 shrink-0 text-ink-muted transition-transform duration-150',
            open && 'rotate-180'
          )}
        />
      </button>
      {open ? (
        <div id={id} className="pb-3 pt-1">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** Rows inside a slip: a quiet label and the fact beside it. */
export function SlipRows({ rows }: { rows: Array<[string, ReactNode] | null> }) {
  return (
    <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-[12.5px] leading-snug">
      {rows.map((row) =>
        row ? (
          <div key={row[0]} className="contents">
            <dt className="text-ink-muted">{row[0]}</dt>
            <dd className="min-w-0 text-ink-secondary">{row[1]}</dd>
          </div>
        ) : null
      )}
    </dl>
  );
}

/** A dollar field sized for a thumb: 44px tall, numeric keypad, mono figures. */
export function MoneyField({
  label,
  value,
  onChange,
  placeholder = '0.00',
  invalid = false,
  className,
  inputRef,
  hint,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  invalid?: boolean;
  className?: string;
  inputRef?: (el: HTMLInputElement | null) => void;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-meta text-ink-secondary">
        {label}
      </label>
      <div className="relative mt-1">
        <span
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[15px] text-ink-muted"
        >
          $
        </span>
        <input
          id={id}
          ref={inputRef}
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? `${id}-h` : undefined}
          className={cn(
            'h-11 w-full rounded-md border bg-surface-raised pl-7 pr-2 font-mono text-[16px] tabular-nums text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]',
            invalid ? 'border-loss' : 'border-border-strong'
          )}
        />
      </div>
      {hint ? (
        <p
          id={`${id}-h`}
          className={cn('mt-1 text-[11.5px]', invalid ? 'text-loss' : 'text-ink-muted')}
        >
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function ConditionPicker({
  value,
  onChange,
  label = 'Condition of this copy',
  className,
}: {
  value: Condition;
  onChange: (c: Condition) => void;
  label?: string;
  className?: string;
}) {
  // Two pickers can be mounted for one entry (desk and phone placements); each needs its own group.
  const name = useId();
  return (
    <fieldset className={className}>
      <legend className="text-meta text-ink-secondary">{label}</legend>
      <div className="mt-1 grid h-11 grid-cols-5 overflow-hidden rounded-md border border-border-strong">
        {CONDITIONS.map((c) => (
          <label
            key={c.key}
            title={c.label}
            className={cn(
              'flex cursor-pointer items-center justify-center border-l border-border-strong font-mono text-[13px] first:border-l-0 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-accent',
              value === c.key
                ? 'bg-ink-primary text-surface-base'
                : 'bg-surface-raised text-ink-secondary hover:bg-surface-hover'
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === c.key}
              onChange={() => onChange(c.key)}
              aria-label={c.label}
            />
            {c.key}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
