import { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { Scissors } from 'lucide-react';
import { MOTION } from '../../../components/exchange/motion';

/** How long the torn strip and the cards take to move before the fan takes over. */
const HANDOVER_MS = MOTION.travel + 60;

/**
 * A sealed pack you open by dragging along the crimp at the top, or with the
 * button. It is drawn in ink and paper, holds still until you act, and past
 * the halfway point the strip comes away and the cards rise out of the
 * wrapper; then `onOpened` hands over to the fan. Reduced motion hands over
 * at once, and nothing fires after the pack has gone away.
 */
export function PackTear({
  title,
  code,
  count,
  onOpened,
}: {
  title: string;
  code: string;
  count: number;
  onOpened: () => void;
}) {
  const reduce = useReducedMotion();
  const track = useRef<HTMLDivElement>(null);
  const pull = useMotionValue(0); // 0..1 across the crimp
  const [torn, setTorn] = useState(false);
  const cutWidth = useTransform(pull, (v) => `${Math.round(v * 100)}%`);
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;

  useEffect(() => {
    if (!torn) return;
    const timer = window.setTimeout(() => onOpenedRef.current(), reduce ? 0 : HANDOVER_MS);
    return () => window.clearTimeout(timer);
  }, [torn, reduce]);

  const tear = () => {
    if (!torn) setTorn(true);
  };

  const onPointer = (e: React.PointerEvent) => {
    if (torn || !track.current || e.buttons !== 1) return;
    const r = track.current.getBoundingClientRect();
    const v = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    if (v > pull.get()) pull.set(v);
    if (v > 0.55) tear();
  };

  const move = { duration: reduce ? 0 : MOTION.travel / 1000, ease: [0.23, 1, 0.32, 1] as const };

  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 py-6">
      <div className="relative">
        {/* The cards waiting inside, shown as plain stacked sheets. */}
        <motion.div
          aria-hidden
          className="absolute inset-x-[10%] top-[8%] h-[76%] rounded-md border border-border bg-surface-inset"
          initial={false}
          animate={torn ? { y: -56, opacity: 1 } : { y: 0, opacity: 0 }}
          transition={move}
        />
        <div
          className="relative flex h-[20rem] w-[12.5rem] flex-col justify-between overflow-hidden rounded-md border border-border-strong bg-surface-raised px-4 pb-8 pt-14 shadow-sm sm:h-[24rem] sm:w-[15rem]"
          data-testid="pack-wrapper"
        >
          <span className="text-[12px] text-ink-muted">Simulated booster</span>
          <span className="font-display text-[24px] font-medium leading-tight text-ink-primary">
            {title}
          </span>
          <span className="font-mono text-[13px] tabular-nums text-ink-secondary">
            {code} · {count} cards
          </span>
          {/* Bottom crimp */}
          <span
            aria-hidden
            className="absolute inset-x-3 bottom-3 border-t border-dashed border-rule-strong"
          />
          {/* Top crimp: the strip that tears off. Tall enough for a thumb. */}
          <motion.div
            ref={track}
            onPointerMove={onPointer}
            onPointerDown={onPointer}
            className="absolute inset-x-0 top-0 h-11 cursor-ew-resize touch-none border-b border-dashed border-rule-strong bg-surface-inset"
            initial={false}
            animate={torn ? { y: -48, opacity: 0 } : { y: 0, opacity: 1 }}
            transition={move}
            aria-hidden
          >
            <motion.span
              className="absolute bottom-0 left-0 h-[2px] bg-ink-primary"
              style={{ width: cutWidth }}
            />
          </motion.div>
        </div>
      </div>
      <div className="flex flex-col items-center gap-2 text-center">
        <p className="text-[14px] text-ink-secondary" role="status" aria-live="polite">
          {torn ? 'Opening…' : 'Drag across the top of the pack to tear it open'}
        </p>
        <button type="button" onClick={tear} disabled={torn} className="btn-secondary h-11 sm:h-9">
          <Scissors className="h-4 w-4" aria-hidden />
          Tear open
        </button>
      </div>
    </div>
  );
}
