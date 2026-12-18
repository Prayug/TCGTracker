import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Check, ChevronLeft, ChevronRight, Lock, MoreHorizontal } from 'lucide-react';
import { CardArt } from '../../../components/exchange/CardArt';
import type { Binder } from '../types';
import {
  type Pocket,
  dimsOf,
  layoutPages,
  moveWithin,
  pocketCard,
  pocketKind,
  pocketLabel,
  pocketPlace,
} from '../binderLayout';
import { coverFor, type BinderCover } from '../binderCovers';
import { usePrefersReducedMotion } from '../../../hooks/useMotionPreferences';
import { cn } from '@/lib/utils';

/** The short caption under a pocket: what kind of pocket it is, in words. */
function PocketCaption({ pocket }: { pocket: Pocket }) {
  const kind = pocketKind(pocket.slot);
  if (kind === 'empty') return <span className="text-ink-faint">Empty</span>;
  const locked = pocket.slot?.locked;
  const text =
    kind === 'owned'
      ? pocket.slot?.mirror
        ? 'Mirror'
        : 'Owned'
      : kind === 'vacant'
        ? pocket.slot?.vacancyReason === 'sold'
          ? 'Sold, kept open'
          : 'Open'
        : 'Planned';
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-1',
        kind === 'owned' && !pocket.slot?.mirror && 'text-gold',
        kind === 'vacant' && 'text-warn',
        kind === 'planned' && 'text-ink-muted',
        pocket.slot?.mirror && 'text-ink-secondary'
      )}
    >
      {locked ? <Lock className="h-3 w-3 shrink-0" aria-hidden /> : null}
      <span className="truncate">{text}</span>
    </span>
  );
}

/** A pocket: the card behind a clear sleeve, a planned print (faded), a vacancy, or an empty sleeve. */
export function PocketFace({
  pocket,
  small = false,
  caption = false,
  selected = false,
}: {
  pocket: Pocket;
  small?: boolean;
  caption?: boolean;
  selected?: boolean;
}) {
  const kind = pocketKind(pocket.slot);
  return (
    <span className="block">
      <span
        className={cn(
          'sleeve relative block aspect-[63/88] w-full',
          (kind === 'empty' || kind === 'vacant') && 'sleeve-empty',
          kind === 'planned' &&
            'outline-dashed outline-1 -outline-offset-2 outline-[var(--rule-strong)]'
        )}
      >
        {pocket.card && kind !== 'empty' ? (
          <span
            className={cn(
              'block h-full w-full',
              kind === 'planned' && 'opacity-60',
              kind === 'vacant' && 'opacity-[0.18] grayscale'
            )}
          >
            <CardArt card={pocketCard(pocket)} flat className="rounded-[3.5%/2.5%]" />
          </span>
        ) : null}
        {!small ? <span aria-hidden className="sleeve-gloss" /> : null}
      </span>
      {caption ? (
        <span className="mt-1 flex h-4 items-center text-[11px] leading-none">
          {selected ? (
            <span className="inline-flex items-center gap-1 font-medium text-accent">
              <Check className="h-3 w-3" aria-hidden />
              Selected
            </span>
          ) : (
            <PocketCaption pocket={pocket} />
          )}
        </span>
      ) : null}
    </span>
  );
}

/** Small read-only first page used on album covers. */
export function PagePreview({ binder, page = 0 }: { binder: Binder; page?: number }) {
  const pages = layoutPages(binder);
  const dims = dimsOf(binder);
  return (
    <div
      className="grid gap-1"
      style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
    >
      {(pages[page] ?? pages[0]).map((p) => (
        <PocketFace key={p.index} pocket={p} small />
      ))}
    </div>
  );
}

export interface BinderPagesProps {
  binder: Binder;
  /** Pages shown at once: 2 facing pages on wide screens, 1 on phones. */
  per: 1 | 2;
  spread: number;
  onSpread: (spread: number) => void;
  busy: boolean;
  /** Drop, tap-to-tap or keyboard move of a card onto another pocket. Returns an error or null. */
  onMove: (from: Pocket, to: Pocket) => Promise<string | null>;
  /** Open the pocket's actions (move to, lock, fill with a copy, remove). */
  onOpenPocket?: (p: Pocket) => void;
  onZoom?: (p: Pocket) => void;
  onToggleLock?: (p: Pocket) => void;
  selectMode?: boolean;
  selected?: ReadonlySet<number>;
  onToggleSelect?: (p: Pocket) => void;
}

/**
 * The binder: an open album. On wide screens two pages face each other
 * across a ringed spine; on phones it is one page with thumb-reach page
 * buttons. Rearrange by dragging a card onto another pocket, by tapping a
 * card then a pocket, or with the keyboard: Enter picks a card up, arrows
 * move, Enter puts it down (swapping with what is there), Escape cancels,
 * L locks, M opens the pocket's actions.
 */
export function BinderPages({
  binder,
  per,
  spread,
  onSpread,
  busy,
  onMove,
  onOpenPocket,
  onZoom,
  onToggleLock,
  selectMode = false,
  selected,
  onToggleSelect,
}: BinderPagesProps) {
  const reduced = usePrefersReducedMotion();
  const dims = dimsOf(binder);
  const pages = layoutPages(binder);
  const spreads = Math.max(1, Math.ceil(pages.length / per));
  const [turn, setTurn] = useState<{ from: number; to: number } | null>(null);
  const [focus, setFocus] = useState(0);
  const [held, setHeld] = useState<Pocket | null>(null);
  const [dragFrom, setDragFrom] = useState<Pocket | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [announce, setAnnounce] = useState('');
  // The album's stored cover wins; this browser's choice covers albums saved before covers were stored.
  const [cover, setCoverState] = useState<BinderCover>(() => coverFor(binder.id, binder.cover));
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // Touch swipe to turn pages (thumb navigation).
  const swipe = useRef<{ x: number; y: number; id: number } | null>(null);
  const swipedAt = useRef(-Infinity);

  useEffect(() => {
    const sync = () => setCoverState(coverFor(binder.id, binder.cover));
    sync();
    window.addEventListener('tcg:binder-cover', sync);
    return () => window.removeEventListener('tcg:binder-cover', sync);
  }, [binder.id, binder.cover]);
  useEffect(() => {
    if (spread > spreads - 1) onSpread(spreads - 1);
  }, [spread, spreads, onSpread]);
  useEffect(() => {
    if (selectMode) setHeld(null);
  }, [selectMode]);

  const current = Math.min(spread, spreads - 1);
  const pagesOf = (s: number) => pages.slice(s * per, s * per + per);
  const visible = pagesOf(current);
  const cols = dims.cols * per;
  // Flatten the visible spread to a cols x rows grid for keyboard movement.
  const grid: Pocket[] = [];
  for (let r = 0; r < dims.rows; r++)
    for (let pg = 0; pg < per; pg++)
      for (let c = 0; c < dims.cols; c++) {
        const p = visible[pg]?.[r * dims.cols + c];
        if (p) grid.push(p);
      }

  const goSpread = (n: number) => {
    const next = Math.max(0, Math.min(spreads - 1, n));
    if (next === current || turn) return;
    setAnnounce(
      `Page ${next * per + 1}${per === 2 && pages[next * per + 1] ? ` and ${next * per + 2}` : ''} of ${pages.length}${held ? `. Holding ${held.card?.cardName}` : ''}`
    );
    if (reduced) {
      onSpread(next);
      return;
    }
    setTurn({ from: current, to: next });
  };

  const drop = async (from: Pocket, to: Pocket) => {
    if (from.index === to.index) return;
    const err = await onMove(from, to);
    const place = pocketPlace(to.index, dims.perPage);
    setAnnounce(
      err ??
        `Moved ${from.card?.cardName ?? 'card'} to page ${place.page}, pocket ${place.pocket}. Saved.`
    );
  };

  const activate = (p: Pocket) => {
    if (selectMode) {
      if (p.slot) onToggleSelect?.(p);
      return;
    }
    if (held) {
      const from = held;
      setHeld(null);
      void drop(from, p);
      return;
    }
    if (p.slot && p.card && pocketKind(p.slot) !== 'vacant') {
      if (p.slot.locked) {
        setAnnounce('That pocket is locked. Unlock it to move the card.');
        onOpenPocket?.(p);
        return;
      }
      setHeld(p);
      setAnnounce(
        `Picked up ${p.card.cardName}. Choose a pocket to put it in, or press Escape to cancel.`
      );
      return;
    }
    onOpenPocket?.(p);
  };

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, pos: number) => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const next = moveWithin(pos, e.key, cols, dims.rows);
      if (
        next === pos &&
        e.key === 'ArrowRight' &&
        pos % cols === cols - 1 &&
        current < spreads - 1
      ) {
        goSpread(current + 1);
        setFocus(pos - (cols - 1));
        return;
      }
      if (next === pos && e.key === 'ArrowLeft' && pos % cols === 0 && current > 0) {
        goSpread(current - 1);
        setFocus(pos + (cols - 1));
        return;
      }
      setFocus(next);
      refs.current[next]?.focus();
      return;
    }
    const pocket = grid[pos];
    if (e.key === 'Escape' && held) {
      e.preventDefault();
      setHeld(null);
      setAnnounce('Move cancelled.');
      return;
    }
    if ((e.key === 'l' || e.key === 'L') && pocket?.slot && onToggleLock) {
      e.preventDefault();
      onToggleLock(pocket);
      return;
    }
    if ((e.key === 'm' || e.key === 'M') && pocket && onOpenPocket) {
      e.preventDefault();
      onOpenPocket(pocket);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (pocket) activate(pocket);
    }
  };

  const dragProps = (p: Pocket) => ({
    draggable:
      Boolean(p.card) && !busy && !selectMode && !p.slot?.locked && pocketKind(p.slot) !== 'vacant',
    onDragStart: (e: DragEvent) => {
      setDragFrom(p);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(p.index));
    },
    onDragEnd: () => {
      setDragFrom(null);
      setOverIndex(null);
    },
    onDragOver: (e: DragEvent) => {
      if (!dragFrom) return;
      e.preventDefault();
      setOverIndex(p.index);
    },
    onDragLeave: () => setOverIndex((i) => (i === p.index ? null : i)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      const from = dragFrom;
      setDragFrom(null);
      setOverIndex(null);
      if (from) void drop(from, p);
    },
  });

  const renderPage = (
    page: Pocket[] | undefined,
    side: 'left' | 'right' | 'single',
    interactive: boolean
  ): ReactNode => (
    <div
      className={cn(
        'binder-page relative h-full p-3 pb-7 sm:p-5 sm:pb-8',
        side === 'left' && 'rounded-l-xl',
        side === 'right' && 'rounded-r-xl',
        side === 'single' && 'rounded-xl'
      )}
    >
      {page ? (
        <div
          className="grid gap-x-2.5 gap-y-1.5 sm:gap-x-3.5 sm:gap-y-2"
          style={{ gridTemplateColumns: `repeat(${dims.cols}, minmax(0, 1fr))` }}
          role="row"
        >
          {page.map((p) => {
            const gridPos = grid.indexOf(p);
            const isHeld = held?.index === p.index;
            const isOver = overIndex === p.index && dragFrom?.index !== p.index;
            const isSelected = Boolean(selected?.has(p.index));
            if (!interactive) return <PocketFace key={p.index} pocket={p} caption />;
            return (
              <div key={p.index} role="gridcell" className="group/pocket relative min-w-0">
                <motion.div
                  animate={isHeld && !reduced ? { y: -8, scale: 1.04 } : { y: 0, scale: 1 }}
                  transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
                >
                  <button
                    ref={(el) => {
                      refs.current[gridPos] = el;
                    }}
                    type="button"
                    tabIndex={gridPos === focus ? 0 : -1}
                    onFocus={() => setFocus(gridPos)}
                    onKeyDown={(e) => onKey(e, gridPos)}
                    onDoubleClick={() => p.card && onZoom?.(p)}
                    onClick={(e) => {
                      // A swipe that ends on a card turns the page; it does not pick the card up.
                      if (e.timeStamp - swipedAt.current < 450) return;
                      activate(p);
                    }}
                    aria-pressed={selectMode ? isSelected : isHeld}
                    aria-label={`${pocketLabel(p, dims.perPage)}${isHeld ? ', picked up' : ''}${isSelected ? ', selected' : ''}`}
                    className={cn(
                      'relative block w-full rounded-[4.6%/3.3%] text-left',
                      p.card &&
                        !selectMode &&
                        !p.slot?.locked &&
                        'cursor-grab active:cursor-grabbing',
                      isHeld &&
                        'shadow-[0_18px_30px_-12px_rgba(0,0,0,0.6)] ring-2 ring-accent ring-offset-2 ring-offset-[var(--surface-base)]',
                      isSelected &&
                        'ring-2 ring-accent ring-offset-2 ring-offset-[var(--surface-base)]',
                      isOver &&
                        'ring-2 ring-[var(--gold-line)] ring-offset-2 ring-offset-[var(--surface-base)]',
                      dragFrom?.index === p.index && 'opacity-40'
                    )}
                    {...dragProps(p)}
                  >
                    <PocketFace pocket={p} caption selected={isSelected} />
                  </button>
                </motion.div>
                {onOpenPocket && !selectMode ? (
                  <button
                    type="button"
                    onClick={() => onOpenPocket(p)}
                    tabIndex={-1}
                    className="absolute right-1 top-1 grid h-8 w-8 place-items-center rounded-full bg-black/55 text-white transition-opacity hover:bg-black/75 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/pocket:opacity-100 [@media(hover:hover)]:group-hover/pocket:opacity-100"
                    aria-label={`Actions for page ${pocketPlace(p.index, dims.perPage).page}, pocket ${pocketPlace(p.index, dims.perPage).pocket}`}
                  >
                    <MoreHorizontal className="h-4 w-4" aria-hidden />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid h-full min-h-[12rem] place-items-center text-[13px] text-ink-muted">
          End of the binder
        </div>
      )}
      <span
        className="absolute bottom-2 font-mono text-[10.5px] text-ink-muted"
        style={side === 'left' ? { left: 14 } : { right: 14 }}
      >
        {page ? Math.floor(page[0].index / dims.perPage) + 1 : ''}
      </span>
    </div>
  );

  // While a page turns, the base shows the destination where the leaf has uncovered it.
  const forward = turn ? turn.to > turn.from : true;
  const base = turn
    ? per === 2
      ? forward
        ? [pagesOf(turn.from)[0], pagesOf(turn.to)[1]]
        : [pagesOf(turn.to)[0], pagesOf(turn.from)[1]]
      : [pagesOf(turn.to)[0]]
    : visible;

  const counter =
    per === 2
      ? `Pages ${current * 2 + 1}–${Math.min(pages.length, current * 2 + 2)} of ${pages.length}`
      : `Page ${current + 1} of ${pages.length}`;

  const nav = (where: 'top' | 'thumb') => (
    <div
      className={cn(
        'flex items-center justify-between gap-3',
        where === 'top' && 'mb-4 hidden lg:flex',
        where === 'thumb' &&
          'sticky bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-20 mt-4 md:bottom-[calc(env(safe-area-inset-bottom)+1rem)] rounded-full border border-border-subtle bg-surface-raised p-1.5 shadow-sm lg:hidden'
      )}
    >
      <button
        type="button"
        onClick={() => goSpread(current - 1)}
        disabled={current === 0 || Boolean(turn)}
        className="btn-secondary h-11 min-w-11 rounded-full disabled:opacity-40"
        aria-label="Previous page"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
        <span className="hidden sm:inline">Previous</span>
      </button>
      <p className="font-mono text-[13px] tabular-nums text-ink-secondary" aria-live="polite">
        {counter}
      </p>
      <button
        type="button"
        onClick={() => goSpread(current + 1)}
        disabled={current >= spreads - 1 || Boolean(turn)}
        className="btn-secondary h-11 min-w-11 rounded-full disabled:opacity-40"
        aria-label="Next page"
      >
        <span className="hidden sm:inline">Next</span>
        <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );

  return (
    <div>
      {nav('top')}

      {/* The open album, framed by its cover. */}
      <div
        className="binder-shell mx-auto rounded-[22px] p-2.5 sm:p-3.5"
        style={{
          background: cover.bg,
          // Facing pages fit the window height: width follows the spread's proportions.
          maxWidth:
            per === 2
              ? `min(68rem, max(36rem, calc((100vh - 15rem) * ${((dims.cols * 2) / (dims.rows * 1.55)).toFixed(2)})))`
              : dims.cols === 2
                ? '26rem'
                : '34rem',
        }}
      >
        <div
          role="grid"
          aria-label={`${binder.name}, ${per === 2 ? `pages ${current * 2 + 1} and ${current * 2 + 2}` : `page ${current + 1}`}`}
          aria-busy={busy}
          className="relative grid touch-pan-y touch-pinch-zoom [perspective:2200px]"
          style={{ gridTemplateColumns: per === 2 ? '1fr 1fr' : '1fr' }}
          onPointerDown={(e) => {
            if (e.pointerType === 'touch' && e.isPrimary)
              swipe.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
          }}
          onPointerUp={(e) => {
            const start = swipe.current;
            swipe.current = null;
            if (!start || start.id !== e.pointerId) return;
            const dx = e.clientX - start.x;
            const dy = e.clientY - start.y;
            if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
            swipedAt.current = e.timeStamp;
            goSpread(dx < 0 ? current + 1 : current - 1);
          }}
          onPointerCancel={() => {
            swipe.current = null;
          }}
        >
          {per === 2 ? (
            <>
              {renderPage(base[0], 'left', !turn)}
              {renderPage(base[1], 'right', !turn)}
              <Spine />
            </>
          ) : (
            renderPage(base[0], 'single', !turn)
          )}

          <AnimatePresence>
            {turn ? (
              <motion.div
                key={`${turn.from}-${turn.to}`}
                className="absolute inset-y-0 [transform-style:preserve-3d]"
                style={
                  per === 2
                    ? forward
                      ? { left: '50%', width: '50%', transformOrigin: 'left center' }
                      : { left: 0, width: '50%', transformOrigin: 'right center' }
                    : { left: 0, width: '100%', transformOrigin: 'left center' }
                }
                initial={{ rotateY: 0 }}
                animate={{ rotateY: forward ? -180 : 180 }}
                transition={{ duration: 0.42, ease: [0.645, 0.045, 0.355, 1] }}
                onAnimationComplete={() => {
                  onSpread(turn.to);
                  setTurn(null);
                  requestAnimationFrame(() =>
                    refs.current[Math.min(focus, grid.length - 1)]?.focus()
                  );
                }}
              >
                <div className="absolute inset-0 [backface-visibility:hidden]">
                  {renderPage(
                    per === 2
                      ? forward
                        ? pagesOf(turn.from)[1]
                        : pagesOf(turn.from)[0]
                      : pagesOf(turn.from)[0],
                    per === 2 ? (forward ? 'right' : 'left') : 'single',
                    false
                  )}
                </div>
                <div className="absolute inset-0 [backface-visibility:hidden] [transform:rotateY(180deg)]">
                  {per === 2 ? (
                    renderPage(
                      forward ? pagesOf(turn.to)[0] : pagesOf(turn.to)[1],
                      forward ? 'left' : 'right',
                      false
                    )
                  ) : (
                    <div className="binder-page h-full rounded-xl" />
                  )}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>

      {nav('thumb')}

      <p className="mx-auto mt-4 max-w-[46rem] text-center text-[12.5px] text-ink-muted">
        {selectMode ? (
          'Tap cards to select them, then choose what to do with them.'
        ) : (
          <>
            {per === 1
              ? 'Tap a card and then a pocket to move it. Swipe sideways to turn the page.'
              : 'Drag a card to another pocket, or tap a card and then a pocket.'}
            {/* Touch-only screens have no keyboard to describe. */}
            <span className="[@media(hover:none)]:hidden">
              {' '}
              Keyboard: Enter picks up and puts down, arrows move, L locks, M opens a pocket’s
              actions.
            </span>
          </>
        )}
      </p>
      <div aria-live="polite" className="sr-only">
        {announce}
      </div>
    </div>
  );
}

function Spine() {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-8 -translate-x-1/2"
    >
      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-black/30" />
      <div className="absolute inset-y-0 left-0 w-full bg-[linear-gradient(90deg,transparent,rgba(0,0,0,0.18)_45%,rgba(0,0,0,0.18)_55%,transparent)]" />
      {[0.18, 0.5, 0.82].map((t) => (
        <span
          key={t}
          className="binder-ring absolute left-1/2 h-4 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ top: `${t * 100}%` }}
        />
      ))}
    </div>
  );
}
