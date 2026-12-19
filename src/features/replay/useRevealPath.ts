import { useCallback, useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../../components/exchange/motion';
import { revealPlan } from './replayModel';

export interface RevealState {
  /** Path points visible right now. */
  shown: number;
  /** Every point is visible. */
  done: boolean;
  /** Show the whole path at once. */
  skip: () => void;
}

/**
 * Walks an observed path into view once `running` turns true: the entry
 * first, then a step every 120 to 220 ms. Under reduced motion the whole path
 * is there at once. The timer is cleared when the path changes and when the
 * component unmounts, so nothing fires after the screen has gone.
 */
export function useRevealPath(points: number, running: boolean): RevealState {
  const [shown, setShown] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    if (timer.current != null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => {
    stop();
    if (!running || points <= 0) {
      setShown(0);
      return stop;
    }
    const plan = revealPlan(points);
    if (prefersReducedMotion() || plan.counts.length === 0) {
      setShown(points);
      return stop;
    }
    setShown(1);
    let step = 0;
    const tick = () => {
      setShown(plan.counts[step]);
      step += 1;
      timer.current = step < plan.counts.length ? setTimeout(tick, plan.stepMs) : null;
    };
    timer.current = setTimeout(tick, plan.stepMs);
    return stop;
  }, [points, running, stop]);

  const skip = useCallback(() => {
    stop();
    setShown(points);
  }, [points, stop]);

  return { shown, done: running && points > 0 && shown >= points, skip };
}
