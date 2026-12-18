import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { MousePointerClick, Shuffle, Trash2 } from 'lucide-react';
import { PullCard } from '../types';
import { RevealCard } from './RevealCard';
import { usePrefersReducedMotion } from '../../../hooks/useMotionPreferences';
import { MOTION } from '../../../components/exchange/motion';
import { revealCaption } from './revealCaption';
import { cn } from '../../../lib/utils';

interface PackFanProps {
  cards: PullCard[];
  /** Fired once every remaining card has been flipped face-up. */
  onDone?: () => void;
  /** Fired whenever the set of flipped card indices changes (for live value). */
  onFlippedChange?: (flippedIndices: number[]) => void;
  className?: string;
}

const CARD_W = 192; // w-48
const CARD_H = Math.round((CARD_W * 88) / 63); // ≈ 268
const STAGGER_MS = 60;
const ENTER_TWEEN = { duration: MOTION.quick / 1000, ease: [0.23, 1, 0.32, 1] } as const;

/**
 * Pack reveal: the pack's cards sit in one squared stack, each a few pixels
 * lower than the card above so the pile reads as a pile. Select the top card
 * to flip it, select a flipped card to send it off the stack. "Flip all
 * cards" and "Remove commons" shortcuts sit on top, and each flip is
 * announced. Reduced motion skips every movement.
 */
export const PackFan: React.FC<PackFanProps> = ({ cards, onDone, onFlippedChange, className }) => {
  const reducedMotion = usePrefersReducedMotion();
  const [flipped, setFlipped] = useState<Set<number>>(new Set());
  const [removed, setRemoved] = useState<Set<number>>(new Set());
  const [entered, setEntered] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  const n = cards.length;

  /* A squared stack: deeper cards sit a little lower, never rotated. */
  const stackOffset = (index: number) => Math.min(index, 5) * 3;

  const remaining = useMemo(
    () => cards.map((_, i) => i).filter((i) => !removed.has(i)),
    [cards, removed]
  );
  const flippedCount = remaining.filter((i) => flipped.has(i)).length;
  const allFlipped = remaining.length > 0 && flippedCount === remaining.length;

  useEffect(() => {
    if (allFlipped) onDone?.();
  }, [allFlipped, onDone]);

  useEffect(() => {
    onFlippedChange?.(Array.from(flipped).sort((a, b) => a - b));
  }, [flipped, onFlippedChange]);

  useEffect(() => {
    /* Enable Flip all once the first cards have landed — don't wait for the
       full stagger + settle (felt like a stuck loader). */
    const t = setTimeout(() => setEntered(true), reducedMotion ? 0 : 200);
    return () => clearTimeout(t);
  }, [n, reducedMotion]);

  const flipCard = useCallback(
    (index: number) => {
      const card = cards[index];
      if (card) {
        const caption = revealCaption(card);
        setAnnouncement(`Flipped ${card.name}, ${caption.rarity}, ${caption.price}`);
      }
      setFlipped((prev) => {
        if (prev.has(index)) return prev;
        const next = new Set(prev);
        next.add(index);
        return next;
      });
    },
    [cards]
  );

  const flyAway = useCallback((index: number) => {
    setRemoved((prev) => {
      const next = new Set(prev);
      next.add(index);
      return next;
    });
  }, []);

  const flipAll = useCallback(() => {
    setAnnouncement(`All ${cards.length} cards are face up`);
    setFlipped(new Set(cards.map((_, i) => i)));
  }, [cards]);

  const removeCommons = useCallback(() => {
    const commonIdx: number[] = [];
    cards.forEach((card, i) => {
      if (card.rarity === 'C' || card.rarity === 'UC') commonIdx.push(i);
    });
    setRemoved((prev) => {
      const next = new Set(prev);
      commonIdx.forEach((i) => next.add(i));
      return next;
    });
    /* Count removed commons toward live value so pack EV stays consistent. */
    setFlipped((prev) => {
      const next = new Set(prev);
      commonIdx.forEach((i) => next.add(i));
      return next;
    });
  }, [cards]);

  const flyTarget = useMemo(
    () => (typeof window !== 'undefined' ? -window.innerWidth - 40 : -1200),
    []
  );

  return (
    <div className={cn('relative h-full w-full min-h-0 overflow-hidden', className)}>
      {/* Fanned pile — centered in the stage */}
      <div className="absolute inset-0 overflow-hidden">
        {cards.map((card, i) => {
          const isFlipped = flipped.has(i);
          const isRemoved = removed.has(i);
          return (
            <motion.div
              key={`${card.id}-${i}`}
              className="absolute left-1/2"
              initial={reducedMotion ? false : { opacity: 0, y: -24 }}
              animate={{
                opacity: isRemoved ? 0 : 1,
                x: isRemoved ? flyTarget : 0,
                y: 0,
              }}
              transition={
                reducedMotion
                  ? { duration: 0 }
                  : isRemoved
                    ? { duration: MOTION.travel / 1000, ease: [0.23, 1, 0.32, 1] }
                    : {
                        ...ENTER_TWEEN,
                        /* Reverse drop order: hit enters first at the bottom,
                         commons land last on top — like the reference. */
                        delay: reducedMotion ? 0 : Math.min((n - 1 - i) * (STAGGER_MS / 1000), 0.4),
                      }
              }
              style={{
                /* Card 0 on top: the pack reveals in order, hit buried last. */
                zIndex: isRemoved ? 0 : n - i,
                marginLeft: -CARD_W / 2,
                marginTop: -CARD_H / 2,
                top: '50%',
                width: CARD_W,
                height: CARD_H,
              }}
            >
              <div style={{ transform: `translateY(${stackOffset(i)}px)` }}>
                <RevealCard
                  card={card}
                  startFlip={isFlipped}
                  onClick={() => (isFlipped ? flyAway(i) : flipCard(i))}
                />
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Actions */}
      <div className="absolute inset-x-0 top-0 z-40 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={flipAll}
          disabled={!entered || allFlipped}
          className="btn-primary h-11 sm:h-9"
        >
          <Shuffle className="h-4 w-4" aria-hidden />
          Flip all cards
        </button>
        <button
          type="button"
          onClick={removeCommons}
          disabled={!entered}
          className="btn-secondary h-11 sm:h-9"
        >
          <Trash2 className="h-4 w-4" aria-hidden />
          Remove commons
        </button>
        <span className="font-mono text-[12px] tabular-nums text-ink-muted">
          {flippedCount} / {remaining.length} flipped
        </span>
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      {/* Hint */}
      <p className="absolute inset-x-0 bottom-0 z-40 pb-1 text-center text-[11px] text-ink-muted">
        {allFlipped ? (
          'Select a card to send it off the stack'
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <MousePointerClick className="h-3.5 w-3.5" aria-hidden />
            Select the top card, or press Enter on it, to flip it
          </span>
        )}
      </p>
    </div>
  );
};
