import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { PullCard } from '../types';
import { PullCardView } from './PullCardView';
import { revealCaption } from './revealCaption';
import { MOTION } from '../../../components/exchange/motion';
import { cn } from '../../../lib/utils';

interface RevealCardProps {
  card: PullCard;
  /** When true the card flips from back to face (one-shot trigger). */
  startFlip?: boolean;
  /** Caption the rarity and price under the card once it is face up. */
  showChaseLabel?: boolean;
  /** Click handler on the card (used by the pack fan). */
  onClick?: () => void;
}

const FLIP_DURATION_MS = MOTION.travel;

/**
 * Single card flip reveal: a card back turns over to show the face. Two
 * faces with backface-visibility hidden: the back sits at 0°, the front is
 * pre-mirrored at 180°. The flip is the collectible moment, so it is the one
 * motion here; reduced motion turns the card over at once. The rarity and
 * price are captioned under the card, never drawn over its art.
 */
export const RevealCard: React.FC<RevealCardProps> = ({
  card,
  startFlip = false,
  showChaseLabel = true,
  onClick,
}) => {
  const reduce = useReducedMotion();
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!startFlip) return;
    const t = setTimeout(() => setRevealed(true), reduce ? 0 : FLIP_DURATION_MS);
    return () => clearTimeout(t);
  }, [startFlip, reduce]);

  const caption = revealCaption(card);
  const label = startFlip
    ? `${card.name}, ${caption.rarity}, ${caption.price}`
    : 'Face-down card, flip it';

  return (
    <div
      className={cn('relative [perspective:900px]', onClick && 'cursor-pointer')}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      aria-label={onClick ? label : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      <motion.div
        initial={{ rotateY: 0 }}
        animate={{ rotateY: startFlip ? 180 : 0 }}
        transition={{ duration: reduce ? 0 : FLIP_DURATION_MS / 1000, ease: [0.23, 1, 0.32, 1] }}
        style={{ transformStyle: 'preserve-3d' }}
      >
        <div style={{ backfaceVisibility: 'hidden' }}>
          <PullCardView card={card} hidden />
        </div>
        <div
          className="absolute inset-0"
          style={{ transform: 'rotateY(180deg)', backfaceVisibility: 'hidden' }}
        >
          <PullCardView card={card} showMeta={false} />
        </div>
      </motion.div>

      {showChaseLabel && revealed && (
        <p
          className="pointer-events-none absolute inset-x-0 top-full mt-6 text-center text-[12px] leading-tight text-ink-secondary"
          data-testid="reveal-caption"
        >
          <span className={card.isChase ? 'font-medium text-ink-primary' : undefined}>
            {caption.rarity}
          </span>
          <span className="ml-1.5 font-mono tabular-nums">{caption.price}</span>
        </p>
      )}
    </div>
  );
};
