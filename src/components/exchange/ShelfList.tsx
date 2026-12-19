import { cn } from '@/lib/utils';
import { Artwork, type ArtworkSource } from './Artwork';
import { Delta, Price } from './Price';
import { toRoman } from './rangeMath';

export interface ShelfItem {
  id: string;
  /** Leave `art` and `name` out while the print is still loading. */
  art?: ArtworkSource;
  name?: string;
  /** "Evolving Skies · No. 215" */
  meta?: string;
  /** Dollars; null when no price is on file. */
  price?: number | null;
  /**
   * Optional move over a window, shown under the price like `CardRow`'s change:
   * an arrow and a signed percent, so colour is never the only cue. `pct` null
   * says "No 7d change on file". Leave it out for no change line at all.
   */
  change?: { pct: number | null; period: string } | null;
  /** The print could not be loaded; the row says so and cannot be chosen. */
  missing?: boolean;
}

/**
 * "On the shelf": a short numbered list of reference prints, each with its
 * thumbnail, catalogue line and price (and, when given, its move over a
 * window, for lists such as "Moving this week"). Choosing one makes it the
 * featured print. It is the quiet column under Home's search.
 */
export function ShelfList({
  items,
  currentId,
  onPick,
  title = 'On the shelf',
  hideMoney = false,
  className,
}: {
  items: ShelfItem[];
  /** The print currently featured. */
  currentId?: string | null;
  onPick: (id: string) => void;
  title?: string;
  hideMoney?: boolean;
  className?: string;
}) {
  return (
    <section aria-label={title} className={className}>
      <h2 className="border-b border-rule-strong pb-1.5 text-h3">{title}</h2>
      <ol>
        {items.map((item, i) => {
          const current = item.id === currentId;
          return (
            <li key={item.id} className="border-b border-rule">
              <button
                type="button"
                onClick={() => onPick(item.id)}
                aria-current={current ? 'true' : undefined}
                disabled={item.missing}
                className={cn(
                  'grid min-h-[52px] w-full grid-cols-[1.75rem_2rem_minmax(0,1fr)_auto] items-center gap-3 py-1.5 text-left hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-default disabled:hover:bg-transparent',
                  current && 'bg-surface-selected'
                )}
              >
                <span
                  className={cn(
                    'pl-1 font-display text-[15px] italic',
                    current ? 'text-ink-primary' : 'text-ink-muted'
                  )}
                >
                  {toRoman(i + 1)}
                </span>
                {item.art ? (
                  <Artwork card={item.art} flat className="rounded-[2px]" />
                ) : (
                  <span className="aspect-[63/88] w-full rounded-sm bg-surface-inset" aria-hidden />
                )}
                <span className="min-w-0">
                  {item.name ? (
                    <>
                      <span className="block truncate font-display text-[16.5px] font-medium leading-tight text-ink-primary">
                        {item.name}
                      </span>
                      {item.meta ? (
                        <span
                          className={cn(
                            'block truncate text-meta',
                            // Muted ink falls under 4.5:1 on the selected row's surface.
                            current ? 'text-ink-secondary' : 'text-ink-muted'
                          )}
                        >
                          {item.meta}
                        </span>
                      ) : null}
                    </>
                  ) : item.missing ? (
                    <span className="text-meta text-ink-muted">This print did not load.</span>
                  ) : (
                    <span className="skeleton block h-4 w-2/3 rounded" aria-hidden />
                  )}
                </span>
                <span className="pr-1 text-right">
                  {item.name && !hideMoney ? <Price value={item.price} size="sm" /> : null}
                  {item.name && !hideMoney && item.change ? (
                    item.change.pct == null ? (
                      <span className="block text-[12px] text-ink-muted">
                        No {item.change.period} change on file
                      </span>
                    ) : (
                      <Delta
                        pct={item.change.pct}
                        period={item.change.period}
                        className="flex justify-end"
                      />
                    )
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
