import React from 'react';
import { PullCard } from '../types';
import { formatCurrency } from '../../../utils/cardDisplay';
import { OP_RARITY_LABELS } from './opRarityStyles';
import { cn } from '../../../lib/utils';

interface PullCardViewProps {
  card: PullCard;
  /** When true, renders as a card back only (no name/price/rarity spoilers). */
  hidden?: boolean;
  showPrice?: boolean;
  /**
   * When true (default), shows the name/price/rarity footer used in collection
   * grids and box summaries. When false, full-bleed art with a light overlay —
   * used by the pack fan so face-down stacks never leak metadata.
   */
  showMeta?: boolean;
  /** Duplicate count — renders a (N) badge when > 1. */
  count?: number;
  className?: string;
}

export const PullCardView: React.FC<PullCardViewProps> = ({
  card,
  hidden = false,
  showPrice = true,
  showMeta = true,
  count,
  className,
}) => {
  const price = card.marketPrice ?? 0;

  if (hidden) {
    return (
      <div
        className={cn('h-full w-full overflow-hidden rounded-xl shadow-card', className)}
        aria-label="Card back"
      >
        <img
          src={card.rarity === 'L' ? '/images/op-leader-back.png' : '/images/op-card-back.webp'}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  /* Face for the pack fan: the art whole at its own proportions and nothing
     drawn over it. Rarity and price are captioned under the card by the fan. */
  if (!showMeta) {
    return (
      <div
        className={cn(
          'relative h-full w-full overflow-hidden rounded-md border border-border bg-surface-inset shadow-card',
          className
        )}
      >
        {card.imageUrl ? (
          <img
            src={card.imageUrl}
            alt={card.name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain"
            onError={(e) => {
              const target = e.target as HTMLImageElement;
              target.style.display = 'none';
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center px-2 text-center text-[12px] text-ink-muted">
            {card.name}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex h-full w-full flex-col overflow-hidden rounded-md border border-border bg-surface-raised shadow-card',
        className
      )}
    >
      <div className="relative aspect-[63/88] overflow-hidden bg-surface-inset">
        {card.imageUrl ? (
          <img
            src={card.imageUrl}
            alt={card.name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain p-1.5"
            onError={(e) => {
              const target = e.target as HTMLImageElement;
              target.style.display = 'none';
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center px-2 text-center text-[10px] text-ink-muted">
            No image
          </div>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-1 p-2">
        <p
          className="line-clamp-2 min-h-[2em] text-[11px] font-semibold leading-tight text-ink-primary"
          title={card.name}
        >
          {card.name}
          {count && count > 1 ? (
            <span className="ml-1 font-mono font-normal tabular-nums text-ink-muted">
              <span aria-hidden>×{count}</span>
              <span className="sr-only">, {count} copies</span>
            </span>
          ) : null}
        </p>
        <div className="mt-auto flex items-center justify-between gap-1.5">
          <span
            className="inline-flex items-center rounded-sm border border-border px-1 py-px font-mono text-[10px] text-ink-secondary"
            title={OP_RARITY_LABELS[card.rarity]}
          >
            {card.rarity === 'AA' ? '★ AA' : card.rarity === 'LAA' ? '★ LAA' : card.rarity}
          </span>
          {showPrice && (
            <span className="truncate text-[10px] font-semibold tabular-nums text-ink-secondary">
              {price > 0 ? formatCurrency(price) : 'No price'}
            </span>
          )}
        </div>
        <p className="truncate font-mono text-[9px] text-ink-muted">{card.number}</p>
      </div>
    </div>
  );
};
