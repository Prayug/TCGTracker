import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Artwork, type ArtworkSource } from './Artwork';
import { Delta, Price } from './Price';

export interface CardRowItem {
  id: string;
  art: ArtworkSource;
  name: string;
  /** Collector number as printed: "215/203", "OP05-119". */
  number?: string | null;
  setName?: string | null;
  finish?: string | null;
  game?: 'pokemon' | 'onepiece' | null;
  /** Only when it is not English: "Japanese". */
  language?: string | null;
  /** Dollars; null when no price is on file (never 0). */
  price: number | null;
  /** What the price measures, short: "NM · Dec 18". */
  basis?: string | null;
  /** Change with its window. `pct` null means not known for that window. */
  change?: { pct: number | null; period: string } | null;
  /** Copies owned. null when not known (signed out); 0 is "not owned". */
  owned?: number | null;
  /** The empty binder pocket this card would fill: "Eeveelutions · p. 4 · pocket 7". */
  pocket?: string | null;
}

export interface CardRowAction {
  label: string;
  onClick: () => void;
  /** The action has just succeeded; the button reads `doneLabel`. */
  done?: boolean;
  doneLabel?: string;
  disabled?: boolean;
}

const GAME: Record<string, string> = { pokemon: 'Pokémon', onepiece: 'One Piece' };

function ownedText(owned: number | null | undefined): string | null {
  if (owned == null) return null;
  return owned === 0 ? 'Not owned' : `Own ${owned}`;
}

/**
 * One print in a list. Art, number, finish, game, set, price, change, owned
 * count, the missing pocket and one primary action keep the same places in
 * every row; the chevron opens `children` in place. `layout="list"` is the
 * dense ledger (two lines on a phone, one from `md` up, nothing hidden);
 * `layout="gallery"` is the art-first tile. Inside `CardRowList`, ↑/↓, Home
 * and End move between rows.
 */
export function CardRow({
  item,
  layout = 'list',
  href,
  action,
  hideMoney = false,
  expanded: controlled,
  defaultExpanded = false,
  onExpandedChange,
  children,
  className,
}: {
  item: CardRowItem;
  layout?: 'list' | 'gallery';
  /** Where the name leads (card research). */
  href?: string;
  /** The single primary action. */
  action?: CardRowAction;
  /** Hide prices and changes; art and identity stay. */
  hideMoney?: boolean;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (open: boolean) => void;
  /** Shown in place when the row is opened. Rendered only while open. */
  children?: ReactNode;
  className?: string;
}) {
  const id = useId();
  const [own, setOwn] = useState(defaultExpanded);
  const open = controlled ?? own;
  const toggle = () => {
    setOwn(!open);
    onExpandedChange?.(!open);
  };
  const identity = [
    item.number ? `No. ${item.number}` : null,
    item.finish,
    item.language,
    item.setName,
    item.game ? GAME[item.game] : null,
  ].filter((p): p is string => Boolean(p));
  const owned = ownedText(item.owned);
  const name = href ? (
    <Link
      to={href}
      className="font-display text-[16px] leading-tight text-ink-primary underline-offset-2 hover:underline"
    >
      {item.name}
    </Link>
  ) : (
    <span className="font-display text-[16px] leading-tight text-ink-primary">{item.name}</span>
  );
  const money = hideMoney ? (
    <span className="font-mono text-[12.5px] text-ink-muted">Hidden</span>
  ) : (
    <>
      <Price value={item.price} size={layout === 'gallery' ? 'md' : 'sm'} className="block" />
      {item.basis && item.price != null ? (
        <span className="block text-[11.5px] leading-tight text-ink-muted">{item.basis}</span>
      ) : null}
    </>
  );
  const change =
    hideMoney || !item.change ? null : item.change.pct == null ? (
      <span className="text-[12.5px] text-ink-muted">No {item.change.period} change on file</span>
    ) : (
      <Delta pct={item.change.pct} period={item.change.period} />
    );
  const holding =
    owned || item.pocket ? (
      <span className="text-[12.5px] leading-tight text-ink-secondary">
        {owned ? (
          <span className={cn(item.owned ? 'text-gold' : 'text-ink-muted')}>{owned}</span>
        ) : null}
        {owned && item.pocket ? ' · ' : null}
        {item.pocket ? <span>Fills {item.pocket}</span> : null}
      </span>
    ) : null;
  const button = action ? (
    <button
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      className={cn(
        'inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-[13px] font-medium disabled:border-border disabled:text-ink-disabled sm:h-9',
        action.done
          ? 'border-border-strong text-ink-secondary'
          : 'border-ink-primary text-ink-primary hover:bg-ink-primary hover:text-surface-base'
      )}
    >
      {action.done ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
      {action.done ? (action.doneLabel ?? 'Done') : action.label}
    </button>
  ) : null;
  const chevron = children ? (
    <button
      type="button"
      data-card-row
      aria-expanded={open}
      aria-controls={id}
      aria-label={`${open ? 'Close' : 'Open'} ${item.name}${item.number ? ` No. ${item.number}` : ''}`}
      onClick={toggle}
      className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-ink-secondary hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] sm:h-9 sm:w-9"
    >
      <ChevronDown
        aria-hidden
        className={cn(
          'h-4 w-4 transition-transform duration-150 motion-reduce:transition-none',
          open && 'rotate-180'
        )}
      />
    </button>
  ) : null;
  const panel =
    open && children ? (
      <div id={id} className="border-t border-dashed border-rule-strong py-3">
        {children}
      </div>
    ) : null;

  if (layout === 'gallery') {
    return (
      <li className={cn('flex min-w-0 flex-col', className)} data-card-id={item.id}>
        <Artwork card={item.art} printName={item.finish ?? undefined} />
        <div className="mt-2 min-w-0">
          {name}
          <p className="mt-0.5 text-[12.5px] leading-snug text-ink-secondary">
            {identity.join(' · ')}
          </p>
        </div>
        <div className="mt-1.5 flex items-end justify-between gap-2">
          <span className="min-w-0">{money}</span>
          <span className="shrink-0 text-right">{change}</span>
        </div>
        {holding ? <p className="mt-1">{holding}</p> : null}
        <div className="mt-2 flex items-center justify-between gap-2">
          {button}
          {chevron}
        </div>
        {panel}
      </li>
    );
  }

  return (
    <li className={cn('border-b border-rule', className)} data-card-id={item.id}>
      <div className="grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2 md:grid-cols-[40px_minmax(0,2.2fr)_minmax(6.5rem,0.8fr)_minmax(7rem,0.9fr)_minmax(0,1.4fr)_auto]">
        <Artwork
          card={item.art}
          printName={item.finish ?? undefined}
          flat
          className="rounded-[3px]"
        />
        <div className="min-w-0">
          {name}
          <p className="truncate text-[12.5px] leading-snug text-ink-secondary">
            {identity.join(' · ')}
          </p>
        </div>
        <div className="text-right md:text-left">{money}</div>
        <div className="col-start-2 md:col-start-auto">{change}</div>
        <div className="col-span-2 col-start-2 min-w-0 md:col-span-1 md:col-start-auto">
          {holding}
        </div>
        <div className="col-span-3 flex items-center justify-end gap-1 md:col-span-1">
          {button}
          {chevron}
        </div>
      </div>
      {panel}
    </li>
  );
}

/**
 * The list that holds `CardRow`s. `layout="list"` is a ruled ledger;
 * `layout="gallery"` is an art grid (two columns on a phone). Arrow keys move
 * between the rows' open buttons.
 */
export function CardRowList({
  layout = 'list',
  label,
  children,
  className,
}: {
  layout?: 'list' | 'gallery';
  /** Accessible name: "Missing from Evolving Skies". */
  label: string;
  children: ReactNode;
  className?: string;
}) {
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const target = e.target as HTMLElement;
    if (!target.matches('[data-card-row]')) return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-card-row]'));
    const i = rows.indexOf(target);
    const next =
      e.key === 'Home'
        ? rows[0]
        : e.key === 'End'
          ? rows[rows.length - 1]
          : rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- roving focus between the rows' own buttons
    <ul
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cn(
        layout === 'gallery'
          ? 'grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
          : 'border-t border-rule-strong',
        className
      )}
    >
      {children}
    </ul>
  );
}
