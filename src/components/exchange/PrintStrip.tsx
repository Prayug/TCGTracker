import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatCurrency } from '../../utils/cardDisplay';
import { cn } from '@/lib/utils';
import { Artwork, type ArtworkSource } from './Artwork';
import { prefersReducedMotion } from './motion';
import { Price } from './Price';
import { assignLanes, frameNo, logScale, revealScroll } from './rangeMath';
import { useElementWidth } from './useElementWidth';

/** One frame on the sheet: a finish, a graded holder, or another print of the same card. */
export interface PrintFrame {
  key: string;
  kind: 'finish' | 'grade' | 'print';
  art: ArtworkSource;
  /** Caption under the frame: "Holofoil, raw", "PSA 10", "No. 95", "Japanese". */
  label: string;
  /** Second caption line: "32 sold", "1st Edition". */
  detail?: string | null;
  /** Dollars; null when no price is on file (never 0). */
  price: number | null;
  /** The set the frame is filed under. Consecutive frames with the same id share a spine. */
  band: { id: string; name: string; year?: string | null; symbol?: string | null };
  /** Full print line for the tooltip and the accessible name. */
  title?: string;
}

function bandRuns(frames: PrintFrame[]): Array<{ band: PrintFrame['band']; items: PrintFrame[] }> {
  const runs: Array<{ band: PrintFrame['band']; items: PrintFrame[] }> = [];
  for (const f of frames) {
    const last = runs[runs.length - 1];
    if (last && last.band.id === f.band.id) last.items.push(f);
    else runs.push({ band: f.band, items: [f] });
  }
  return runs;
}

const KIND_WORD: Record<PrintFrame['kind'], string> = {
  finish: 'finish',
  grade: 'graded holder',
  print: 'print',
};

/**
 * The contact sheet: every sibling of a print as a numbered frame, filed by
 * set behind an upright spine. Choosing a frame swaps the whole reading, so
 * the parent owns `selectedKey`. ←/→ walk the frames. The frame numbers are
 * the ones `FamilyScale` uses. On a narrow screen the sheet is one row that
 * scrolls sideways inside itself (never the page): at rest it starts at the
 * first spine and frame, the count line says "swipe for more", and 44px arrows
 * page through to the last frame. It never snaps, so nothing can shift the
 * resting position. When the selection changes (from the strip, the scale or
 * a swipe across the featured art) the strip scrolls just enough to show the
 * selected frame, with its spine when it opens a run. From `sm` up it wraps.
 * A graded holder says its grader and grade in its caption.
 */
export function PrintStrip({
  frames,
  selectedKey,
  onSelect,
  onPreview,
  label,
  dense = false,
  pending = false,
  className,
}: {
  frames: PrintFrame[];
  selectedKey: string;
  onSelect: (key: string) => void;
  /** Hover or focus on a frame (mouse and keyboard only); null when it ends. */
  onPreview?: (key: string | null) => void;
  /** Accessible name: "Prints and holders of Umbreon VMAX". */
  label: string;
  /** Smaller frames, for a featured print or a list row. */
  dense?: boolean;
  /** More frames are still being looked up. */
  pending?: boolean;
  className?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const runs = bandRuns(frames);
  const selectedIndex = frames.findIndex((f) => f.key === selectedKey);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () =>
      setEdges({
        left: el.scrollLeft > 4,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
      });
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      ro?.disconnect();
    };
  }, [frames.length]);

  // Keep the selected frame in view inside the strip (the page never scrolls
  // sideways). The first frame of a run brings its spine with it, so at rest
  // the strip shows the first spine and frame.
  const revealed = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    const first = !revealed.current;
    revealed.current = true;
    if (!el || el.scrollWidth <= el.clientWidth + 1) return;
    const li = Array.from(el.querySelectorAll<HTMLElement>('[data-frame]'))
      .find((node) => node.dataset.frame === selectedKey)
      ?.closest('li');
    if (!li) return;
    const origin = el.getBoundingClientRect().left - el.scrollLeft;
    const spine = li.previousElementSibling
      ? null
      : li.closest('[data-run]')?.querySelector<HTMLElement>('[data-spine]');
    const next = revealScroll(
      { scrollLeft: el.scrollLeft, width: el.clientWidth },
      {
        start: (spine ?? li).getBoundingClientRect().left - origin,
        end: li.getBoundingClientRect().right - origin,
      },
      el.scrollWidth - el.clientWidth
    );
    if (next == null) return;
    el.scrollTo?.({ left: next, behavior: first || prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [selectedKey]);

  const focusFrame = (key: string) =>
    scroller.current?.querySelectorAll<HTMLElement>('[data-frame]').forEach((node) => {
      if (node.dataset.frame === key) node.focus();
    });
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, key: string) => {
    const i = frames.findIndex((f) => f.key === key);
    const next =
      e.key === 'ArrowRight'
        ? frames[i + 1]
        : e.key === 'ArrowLeft'
          ? frames[i - 1]
          : e.key === 'Home'
            ? frames[0]
            : e.key === 'End'
              ? frames[frames.length - 1]
              : undefined;
    if (!next || next.key === key) return;
    e.preventDefault();
    onSelect(next.key);
    focusFrame(next.key);
  };
  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollBy({
      left: dir * el.clientWidth * 0.8,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  };

  const overflowing = edges.left || edges.right;
  let n = 0;
  return (
    <div className={className}>
      <div className="mb-1.5 flex min-h-[28px] items-center justify-between gap-2 text-meta text-ink-muted">
        <span className="font-mono tabular-nums">
          {selectedIndex >= 0
            ? `Frame ${frameNo(selectedIndex)} of ${frameNo(frames.length - 1)}`
            : `${frames.length} frames`}
          {overflowing ? <span className="font-sans"> · swipe for more</span> : null}
        </span>
        {overflowing ? (
          <span className="flex gap-1">
            <button
              type="button"
              onClick={() => page(-1)}
              disabled={!edges.left}
              aria-label="Earlier frames"
              className="grid h-11 w-11 place-items-center rounded-md border border-border-strong text-ink-primary disabled:border-border disabled:text-ink-disabled"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => page(1)}
              disabled={!edges.right}
              aria-label="More frames"
              className="grid h-11 w-11 place-items-center rounded-md border border-border-strong text-ink-primary disabled:border-border disabled:text-ink-disabled"
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </span>
        ) : null}
      </div>
      <div className="relative">
        <div
          ref={scroller}
          role="group"
          aria-label={label}
          className="kit-scroll flex gap-x-5 gap-y-4 overflow-x-auto overscroll-x-contain pb-2 pt-1 sm:flex-wrap sm:overflow-visible sm:pb-0"
        >
          {runs.map((run, r) => (
            <div
              key={`${run.band.id}-${r}`}
              data-run={run.band.id}
              className="flex shrink-0 items-stretch gap-2 sm:shrink"
            >
              <div
                data-spine={run.band.id}
                className="flex shrink-0 items-center gap-1.5 border-x border-rule-strong bg-surface-inset px-1 py-1.5 text-[11.5px] leading-none text-ink-primary [writing-mode:vertical-rl]"
                title={run.band.name}
              >
                {run.band.symbol ? (
                  <img
                    src={run.band.symbol}
                    alt=""
                    loading="lazy"
                    className="h-3.5 w-3.5 rotate-90 object-contain"
                  />
                ) : null}
                <span className="font-mono font-medium">{run.band.id.toUpperCase()}</span>
                <span
                  className={cn(
                    'truncate text-ink-secondary',
                    dense ? 'max-h-[5.5rem]' : 'max-h-[7rem]'
                  )}
                >
                  {run.band.name}
                </span>
                {run.band.year ? <span className="font-mono">{run.band.year}</span> : null}
              </div>
              <ul className="flex gap-x-2.5 gap-y-3 sm:flex-wrap">
                {run.items.map((f) => {
                  const no = frameNo(n);
                  n += 1;
                  const on = f.key === selectedKey;
                  const priceWords = f.price != null ? formatCurrency(f.price) : 'no price on file';
                  return (
                    <li
                      key={f.key}
                      className={cn('shrink-0', dense ? 'w-[64px]' : 'w-[72px] sm:w-[78px]')}
                    >
                      <button
                        type="button"
                        data-frame={f.key}
                        aria-pressed={on}
                        aria-label={`Frame ${no}, ${f.label} ${KIND_WORD[f.kind]}${f.detail ? `, ${f.detail}` : ''}, ${priceWords}`}
                        title={f.title ?? f.label}
                        onClick={() => onSelect(f.key)}
                        onKeyDown={(e) => onKeyDown(e, f.key)}
                        onFocus={() => onPreview?.(f.key)}
                        onBlur={() => onPreview?.(null)}
                        onPointerEnter={(e) => e.pointerType === 'mouse' && onPreview?.(f.key)}
                        onPointerLeave={(e) => e.pointerType === 'mouse' && onPreview?.(null)}
                        className="group block w-full text-left focus-visible:outline-none"
                      >
                        <span
                          className={cn(
                            'mb-1 flex items-center justify-between font-mono text-[10.5px] leading-none',
                            on ? 'font-semibold text-ink-primary' : 'text-ink-muted'
                          )}
                        >
                          <span>{no}</span>
                          <span aria-hidden>{on ? '●' : '▸'}</span>
                        </span>
                        <span
                          className={cn(
                            'block rounded-[5px] outline-offset-[3px] group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-[var(--focus-ring)]',
                            on && 'outline outline-2 outline-ink-primary',
                            f.kind === 'grade' &&
                              'border border-border-strong bg-surface-raised px-[3px] pb-[3px]'
                          )}
                        >
                          {f.kind === 'grade' ? (
                            <span className="block truncate py-[2px] text-center font-mono text-[9.5px] leading-none text-ink-primary">
                              {f.label}
                            </span>
                          ) : null}
                          <Artwork card={f.art} printName={f.label} flat />
                        </span>
                        <span
                          className={cn(
                            'mt-1.5 line-clamp-2 text-[11.5px] leading-[1.25]',
                            on ? 'text-ink-primary' : 'text-ink-secondary'
                          )}
                        >
                          {f.label}
                        </span>
                        {f.detail ? (
                          <span className="block truncate text-[11px] leading-[1.25] text-ink-muted">
                            {f.detail}
                          </span>
                        ) : null}
                        <Price
                          value={f.price}
                          size="sm"
                          unavailableLabel="No price"
                          className={cn('mt-0.5 block', dense ? 'text-[11px]' : 'text-[12px]')}
                        />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {pending ? (
            <p className="shrink-0 self-center text-meta text-ink-muted" aria-live="polite">
              Looking for more prints and graded holders
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function decadeLabel(v: number): string {
  if (v >= 1000) return `$${v / 1000}k`;
  return `$${v}`;
}

/**
 * Every priced frame on one log axis, labelled with its frame number. A raw
 * copy, a slab and a parallel can be thousands of dollars apart; equal
 * distances here are equal ratios, so all of them stay readable. One distinct
 * value draws no axis and says so.
 */
export function FamilyScale({
  frames,
  selectedKey,
  onSelect,
  className,
}: {
  frames: PrintFrame[];
  selectedKey: string;
  onSelect: (key: string) => void;
  className?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(640);
  const numbered = frames.map((f, i) => ({ f, no: frameNo(i) }));
  const priced = numbered.filter((x) => x.f.price != null && x.f.price > 0);
  const unpriced = numbered.filter((x) => !(x.f.price != null && x.f.price > 0));
  const scale = logScale(priced.map((x) => x.f.price as number));
  const selected = numbered.find((x) => x.f.key === selectedKey);

  if (priced.length === 0) {
    return (
      <p className={cn('text-[13.5px] text-ink-secondary', className)}>
        No frame in this family has a price on file, so there is nothing to line up.
      </p>
    );
  }
  if (scale.collapsed) {
    return (
      <p className={cn('text-[13.5px] text-ink-secondary', className)}>
        {priced.length === 1 ? 'Only one frame has a price' : 'Every priced frame reads the same'}:{' '}
        <span className="font-mono text-ink-primary">
          {formatCurrency(priced[0].f.price as number)}
        </span>
        . A scale needs two different values, so none is drawn.
        {unpriced.length ? ` ${unpriced.length} without a price.` : ''}
      </p>
    );
  }

  const padX = 16;
  const inner = Math.max(40, width - padX * 2);
  const xs = priced.map((x) => padX + scale.pos(x.f.price as number) * inner);
  const lanes = assignLanes(xs, 28);
  const laneCount = Math.max(...lanes) + 1;
  const laneH = 26;
  const axisY = laneCount * laneH + 8;
  const selectedPrice = selected?.f.price ?? null;
  const cheaper =
    selectedPrice != null && selectedPrice > 0
      ? priced.filter((x) => (x.f.price as number) < selectedPrice).length
      : null;
  const prices = priced.map((x) => x.f.price as number);

  return (
    <div className={className}>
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
          const on = x.f.key === selectedKey;
          const top = (laneCount - 1 - lanes[i]) * laneH;
          return (
            <span key={x.f.key}>
              <span
                aria-hidden
                className={cn('absolute w-px', on ? 'bg-ink-primary' : 'bg-border-strong')}
                style={{ left: xs[i], top: top + 22, height: axisY - top - 22 + (on ? 5 : 0) }}
              />
              <button
                type="button"
                aria-pressed={on}
                onClick={() => onSelect(x.f.key)}
                title={`${x.no} · ${x.f.label} · ${formatCurrency(x.f.price as number)}`}
                aria-label={`Frame ${x.no}, ${x.f.label}, ${formatCurrency(x.f.price as number)}`}
                className={cn(
                  'absolute h-[22px] w-[26px] -translate-x-1/2 rounded-[3px] border text-center font-mono text-[11px] leading-[20px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]',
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
        {selected && selectedPrice != null && cheaper != null ? (
          <>
            Frame {selected.no} at{' '}
            <span className="font-mono text-ink-secondary">{formatCurrency(selectedPrice)}</span>{' '}
            sits above {cheaper} of the other {priced.length - 1} priced frames.{' '}
          </>
        ) : selected ? (
          <>Frame {selected.no} has no price on file, so it is not on the scale. </>
        ) : null}
        The family runs from{' '}
        <span className="font-mono text-ink-secondary">{formatCurrency(Math.min(...prices))}</span>{' '}
        to{' '}
        <span className="font-mono text-ink-secondary">{formatCurrency(Math.max(...prices))}</span>,{' '}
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

/**
 * The archive label that heads a page: the set's mark (its logo when one
 * loads, its code set in type when not), set name, code, era and release.
 */
export function SpineBand({
  code,
  name,
  era,
  released,
  game,
  logo,
  children,
  className,
}: {
  /** Set code as catalogued: "swsh7", "OP-05". Shown upper-cased. */
  code: string;
  name: string;
  /** "Sword & Shield" */
  era?: string | null;
  /** Already formatted: "Aug 27, 2021". */
  released?: string | null;
  /** "One Piece Card Game" when the game is not obvious from the set. */
  game?: string | null;
  logo?: string | null;
  /** Right-hand slot: a back link or a count. */
  children?: ReactNode;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-rule-strong bg-surface-inset px-3 py-1.5',
        className
      )}
    >
      {logo && failed !== logo ? (
        <img
          src={logo}
          alt=""
          loading="lazy"
          className="h-8 w-auto max-w-[9rem] object-contain"
          onError={() => setFailed(logo)}
        />
      ) : (
        <span className="inline-flex h-8 items-center border-y-2 border-rule-strong px-2 font-mono text-[13px] font-medium leading-none text-ink-primary">
          {code.toUpperCase()}
        </span>
      )}
      <p className="min-w-0 flex-1 text-[13px] leading-snug text-ink-secondary">
        <span className="font-display text-[17px] text-ink-primary">{name}</span>
        {/* The code box already names the set when there is no logo. Each
            separator stays with its words, so a narrow line breaks between parts. */}
        {logo && failed !== logo ? (
          <span className="ml-2 font-mono text-[12px]">{code.toUpperCase()}</span>
        ) : null}
        {era ? (
          <>
            {' '}
            <span className="whitespace-nowrap">· {era} era</span>
          </>
        ) : null}
        {game ? (
          <>
            {' '}
            <span className="whitespace-nowrap">· {game}</span>
          </>
        ) : null}
        {released ? (
          <>
            {' '}
            <span className="whitespace-nowrap">· released {released}</span>
          </>
        ) : null}
      </p>
      {children}
    </div>
  );
}
