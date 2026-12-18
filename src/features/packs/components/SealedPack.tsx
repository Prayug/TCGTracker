import React from 'react';
import { cn } from '../../../lib/utils';
import { formatCurrency } from '../../../utils/cardDisplay';

/**
 * A sealed play-money pack as a still object: a wrapper with crimped ends,
 * its name, price and card count. Ink and paper only; it never imitates a
 * real product's artwork, and it does not move while the draw is pending.
 */
export const SealedPack: React.FC<{
  name: string;
  priceCents: number;
  cardsPerPack: number;
  boosted?: boolean;
  className?: string;
}> = ({ name, priceCents, cardsPerPack, boosted = false, className }) => (
  <div
    className={cn(
      'relative flex aspect-[5/8] flex-col justify-between rounded-md border border-border-strong bg-surface-raised px-3 py-5 shadow-sm',
      className
    )}
    aria-hidden
    data-testid="sealed-pack"
  >
    <span className="absolute inset-x-2 top-2 border-t border-dashed border-rule-strong" />
    <span className="absolute inset-x-2 bottom-2 border-t border-dashed border-rule-strong" />
    <span className="text-[11.5px] text-ink-muted">Simulated{boosted ? ' · boosted' : ''}</span>
    <span className="font-display text-[19px] leading-tight text-ink-primary">{name}</span>
    <span className="font-mono text-[13px] tabular-nums text-ink-secondary">
      {formatCurrency(priceCents / 100)}
      <span className="block font-sans text-[11.5px] text-ink-muted">
        {cardsPerPack} card{cardsPerPack === 1 ? '' : 's'} · play money
      </span>
    </span>
  </div>
);
