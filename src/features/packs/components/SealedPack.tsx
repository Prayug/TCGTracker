import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { cn } from '../../../lib/utils';
import { MOTION } from '../../../components/exchange/motion';
import { formatCurrency } from '../../../utils/cardDisplay';

/**
 * A sealed play-money pack: a wrapper with crimped ends, its name, price and
 * card count. Ink and paper only; it never imitates a real product's artwork.
 * When `opening`, the top crimp comes away once (the one movement, tied to
 * the rip); nothing loops while the draw is pending.
 */
export const SealedPack: React.FC<{
  name: string;
  priceCents: number;
  cardsPerPack: number;
  boosted?: boolean;
  opening?: boolean;
  className?: string;
}> = ({ name, priceCents, cardsPerPack, boosted = false, opening = false, className }) => {
  const reduce = useReducedMotion();
  return (
    <div
      className={cn(
        'relative flex aspect-[5/8] flex-col justify-between rounded-md border border-border-strong bg-surface-raised px-3 py-5 shadow-sm',
        className
      )}
      aria-hidden
      data-testid="sealed-pack"
    >
      <motion.span
        className="absolute inset-x-2 top-2 border-t border-dashed border-rule-strong"
        initial={{ y: 0, opacity: 1 }}
        animate={opening ? { y: -10, opacity: 0 } : { y: 0, opacity: 1 }}
        transition={{ duration: reduce ? 0 : MOTION.travel / 1000, ease: [0.23, 1, 0.32, 1] }}
        data-testid="sealed-pack-crimp"
      />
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
};
