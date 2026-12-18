import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Artwork, inkStyle, type PlateInk } from './Artwork';
import { MiniSeries } from './MiniSeries';
import { Delta, Price } from './Price';
import { PrintStrip, type PrintFrame } from './PrintStrip';
import type { Obs } from './rangeMath';

export interface FeaturedPrintItem {
  /** The frame on the strip: key, art, short label, price, set band. */
  frame: PrintFrame;
  /** Card name, set in the display serif. */
  name: string;
  /** The catalogue line after the name: ["Evolving Skies", "No. 215", "Holofoil", "English, 2021"]. */
  caption: string[];
  /** One-line footnote under the number: "TCGplayer market price · Near Mint · Dec 18". */
  basis?: string | null;
  /** Observed history. Leave undefined while it loads; an empty array means none on file. */
  series?: Obs[];
  /** Change over the series: dollars, percent (35.1 is +35.1%) and where it is measured from. */
  change?: { amount: number; pct: number; since: string } | null;
}

/**
 * An editorial catalogue caption: the name in the display serif, then
 * "Set · No. · Finish · Language, year". Short parts never break mid-phrase.
 */
export function EditionCaption({
  name,
  parts,
  as: Tag = 'h2',
  size = 'md',
  className,
}: {
  name: string;
  parts: string[];
  as?: 'h1' | 'h2' | 'h3' | 'p';
  size?: 'md' | 'lg';
  className?: string;
}) {
  return (
    <div className={className}>
      <Tag
        className={cn(
          'font-display font-medium leading-[1.08] text-ink-primary',
          size === 'lg' ? 'text-[34px] sm:text-[40px]' : 'text-[26px] sm:text-[30px]'
        )}
      >
        {name}
      </Tag>
      <p className="mt-1.5 text-[13.5px] leading-snug text-ink-secondary">
        {parts.map((part, i) => (
          <span key={`${i}-${part}`}>
            {i > 0 ? ' · ' : null}
            <span className={part.length <= 24 ? 'whitespace-nowrap' : undefined}>{part}</span>
          </span>
        ))}
      </p>
    </div>
  );
}

/**
 * Remembers which print of a group is selected, per `storageKey`, so a
 * refresh shows the same one. Falls back to `initial` (or the first key) when
 * nothing is stored or the stored key is no longer in the group.
 */
export function useStableSelection(
  storageKey: string,
  keys: string[],
  initial?: string
): [string, (key: string) => void] {
  const read = (): string | null => {
    try {
      return window.localStorage.getItem(storageKey);
    } catch {
      return null;
    }
  };
  const [state, setState] = useState<{ storageKey: string; key: string | null }>(() => ({
    storageKey,
    key: read(),
  }));
  if (state.storageKey !== storageKey) setState({ storageKey, key: read() });
  const stored = state.storageKey === storageKey ? state.key : null;
  const selected = stored && keys.includes(stored) ? stored : (initial ?? keys[0] ?? '');
  const select = (key: string) => {
    setState({ storageKey, key });
    try {
      window.localStorage.setItem(storageKey, key);
    } catch {
      /* storage unavailable: the choice still holds for this visit */
    }
  };
  return [selected, select];
}

/**
 * A featured exact print: full art, an edition caption, one number with its
 * basis, the observed series and one action. A limited group of sibling
 * prints sits beneath as numbered frames: hover or focus previews one, a
 * click, ←/→ or a swipe across the art selects it and swaps the whole reading.
 * Nothing is drawn over the art; pressing it opens it larger.
 */
export function FeaturedPrint({
  items,
  selectedKey,
  onSelect,
  action,
  reason,
  label,
  hideMoney = false,
  headingLevel = 'h2',
  children,
  className,
}: {
  /** The group, at most about eight prints. */
  items: FeaturedPrintItem[];
  selectedKey: string;
  onSelect: (key: string) => void;
  /** The one action: a link (`to`) or a button (`onClick`). */
  action?: { label: string; to?: string; onClick?: () => void };
  /** One line on why this print is featured: "Largest move in your vault this week". */
  reason?: string;
  /** Accessible name for the group of frames. */
  label: string;
  /** Hide the number, change and series; art and caption stay. */
  hideMoney?: boolean;
  headingLevel?: 'h1' | 'h2' | 'h3';
  /** Slot under the basis line, for a `PriceReceipt`. */
  children?: ReactNode;
  className?: string;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [ink, setInk] = useState<{ key: string; ink: PlateInk } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const shownKey = preview && items.some((i) => i.frame.key === preview) ? preview : selectedKey;
  const index = Math.max(
    0,
    items.findIndex((i) => i.frame.key === shownKey)
  );
  const item = items[index];

  useEffect(() => {
    const el = dialog.current;
    return () => {
      if (el?.open) el.close();
    };
  }, []);

  if (!item) return null;

  const step = (dir: 1 | -1) => {
    const at = items.findIndex((i) => i.frame.key === selectedKey);
    const next = items[at + dir];
    if (next) onSelect(next.frame.key);
  };
  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    swipe.current = e.pointerType === 'mouse' ? null : { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const from = swipe.current;
    swipe.current = null;
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    e.preventDefault();
    step(dx < 0 ? 1 : -1);
  };
  const actionClass =
    'inline-flex h-11 items-center rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]';
  const activeInk = ink && ink.key === item.frame.key ? ink.ink : null;

  return (
    <section
      className={cn(
        'grid gap-x-8 gap-y-5 md:grid-cols-[minmax(200px,300px)_minmax(0,1fr)]',
        className
      )}
      style={inkStyle(activeInk)}
    >
      <div className="mx-auto w-full max-w-[260px] md:max-w-none">
        <button
          type="button"
          onClick={() => dialog.current?.showModal()}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          aria-label={`Look closer at ${item.name}, ${item.caption.join(', ')}`}
          className="block w-full touch-pan-y rounded-[4.5%] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--focus-ring)]"
        >
          <Artwork
            card={item.frame.art}
            printName={item.frame.label}
            size="large"
            priority
            onInk={(next) => setInk({ key: item.frame.key, ink: next })}
          />
        </button>
        <p className="mt-2 text-center text-meta text-ink-muted md:text-left">
          <span className="font-mono tabular-nums">
            {String(index + 1).padStart(2, '0')} of {String(items.length).padStart(2, '0')}
          </span>
          {' · '}
          {item.frame.label}
        </p>
      </div>

      <div className="min-w-0">
        <div className="art-ink-rule border-t-2 pt-3">
          <EditionCaption name={item.name} parts={item.caption} as={headingLevel} />
        </div>
        {hideMoney ? (
          <p className="mt-4 text-[13.5px] text-ink-muted">Money is hidden.</p>
        ) : (
          <>
            <p className="mt-4 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <Price value={item.frame.price} size="xl" unavailableLabel="No price on file" />
              {item.change ? (
                <Delta
                  pct={item.change.pct}
                  amount={item.change.amount}
                  period={`since ${item.change.since}`}
                  size="md"
                />
              ) : null}
            </p>
            {item.basis ? (
              <p className="mt-1.5 text-meta text-ink-muted">{item.basis}</p>
            ) : null}
            {children ? <div className="mt-3">{children}</div> : null}
            <div className="mt-4 max-w-[34rem]">
              {item.series === undefined ? (
                <div className="skeleton h-[92px] w-full rounded" aria-hidden />
              ) : (
                <MiniSeries
                  points={item.series}
                  label={`${item.name}, ${item.frame.label}`}
                  emptyText="No observed history on file for this print yet."
                />
              )}
            </div>
          </>
        )}
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          {action ? (
            action.to ? (
              <Link to={action.to} className={actionClass}>
                {action.label}
              </Link>
            ) : (
              <button type="button" onClick={action.onClick} className={actionClass}>
                {action.label}
              </button>
            )
          ) : null}
          {reason ? <p className="min-w-0 flex-1 text-meta text-ink-secondary">{reason}</p> : null}
        </div>
        {items.length > 1 ? (
          <PrintStrip
            className="mt-5"
            dense
            frames={items.map((i) => i.frame)}
            selectedKey={selectedKey}
            onSelect={onSelect}
            onPreview={setPreview}
            label={label}
          />
        ) : null}
      </div>

      <dialog
        ref={dialog}
        aria-label={`${item.name}, ${item.caption.join(', ')}`}
        className="kit-dialog w-[min(92vw,calc(82vh*63/88))] max-w-none bg-transparent p-0"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a click on the backdrop closes the native dialog; Escape and the button do too
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        <Artwork card={item.frame.art} printName={item.frame.label} size="large" />
        <form method="dialog" className="mt-3 text-center">
          <button className="h-10 rounded-md border border-border-strong bg-surface-overlay px-4 text-[13.5px] text-ink-primary">
            Close
          </button>
        </form>
      </dialog>
    </section>
  );
}
