import React from 'react';
import { Artwork } from '../../../components/exchange/Artwork';
import { Price } from '../../../components/exchange/Price';
import { OP_RARITY_LABELS, OP_RARITY_SHORT } from './opRarityStyles';
import type { PullCard } from '../types';
import { cn } from '../../../lib/utils';

/**
 * The set's top pulls, filed as a numbered contact strip: the art whole at
 * its own proportions, the name, the rarity and the catalog market price
 * under each frame. It shows what a pack can hold before anything is opened.
 */
export const SetChaseStrip: React.FC<{
  cards: PullCard[];
  setLabel: string;
  className?: string;
}> = ({ cards, setLabel, className }) => {
  if (cards.length === 0) return null;
  return (
    <figure className={cn('space-y-2', className)}>
      <ol
        className="grid grid-cols-5 gap-2 sm:gap-4"
        aria-label={`Top pulls in ${setLabel}, by catalog market price`}
      >
        {cards.map((card, index) => (
          <li key={card.id} className="min-w-0">
            <Artwork
              card={{
                id: card.id,
                name: card.name,
                number: card.number,
                images: card.imageUrl ? { small: card.imageUrl } : null,
              }}
              flat
            />
            <p className="mt-1.5 flex items-baseline gap-1 text-[11.5px] text-ink-muted">
              <span className="font-mono tabular-nums" aria-hidden>
                {String(index + 1).padStart(2, '0')}
              </span>
              <span className="truncate" title={OP_RARITY_LABELS[card.rarity]}>
                {OP_RARITY_SHORT[card.rarity]}
              </span>
            </p>
            <p className="truncate font-display text-[14px] leading-tight sm:text-[15px]">
              {card.name}
            </p>
            <Price value={card.marketPrice} size="sm" className="block" />
          </li>
        ))}
      </ol>
      <figcaption className="text-[12px] text-ink-muted">
        Top pulls in this set by catalog market price. How often each rarity turns up is in the
        pull-rate table below.
      </figcaption>
    </figure>
  );
};
