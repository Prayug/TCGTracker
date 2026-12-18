import { useEffect, useRef } from 'react';

/**
 * Motion tied to an action. Everything here animates transform and opacity
 * only, runs once, never delays data or blocks input, does nothing under
 * reduced motion or when the target is off screen, and returns a cancel
 * function. None of it follows the pointer.
 */
export const MOTION = {
  /** Feedback on a control: a chevron, a settled card. */
  quick: 160,
  /** An element travelling to a new position. */
  travel: 220,
  /** A rare larger reveal. Capped at 220 ms like all kit motion (120-220 ms). */
  reveal: 220,
} as const;

export const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

/**
 * True when the device asks for reduced motion, or when the collector chose
 * calm motion in Settings (mirrored onto <html data-motion="reduce">).
 */
export function prefersReducedMotion(): boolean {
  if (
    typeof document !== 'undefined' &&
    document.documentElement.getAttribute('data-motion') === 'reduce'
  ) {
    return true;
  }
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function onScreen(rect: DOMRect): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < window.innerHeight &&
    rect.left < window.innerWidth
  );
}

const nothing = () => undefined;

/**
 * A selected print travels from where it was chosen into its detail
 * position: call it after the detail element has rendered, with the element
 * it came from. The detail is already in place and interactive; only its
 * painted position eases in from the source's box.
 */
export function flyBetween(
  from: Element,
  to: HTMLElement,
  opts: { duration?: number } = {}
): () => void {
  if (prefersReducedMotion() || typeof to.animate !== 'function') return nothing;
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  if (!onScreen(b) || a.width === 0 || a.height === 0) return nothing;
  const animation = to.animate(
    [
      {
        transformOrigin: 'top left',
        transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`,
        opacity: 0.6,
      },
      { transformOrigin: 'top left', transform: 'none', opacity: 1 },
    ],
    { duration: opts.duration ?? MOTION.travel, easing: EASE_OUT }
  );
  return () => animation.cancel();
}

/** A saved card settles into its pocket: a short drop and scale onto the element that now holds it. */
export function settleInto(el: HTMLElement, opts: { duration?: number } = {}): () => void {
  if (prefersReducedMotion() || typeof el.animate !== 'function') return nothing;
  if (!onScreen(el.getBoundingClientRect())) return nothing;
  const animation = el.animate(
    [
      { transform: 'translateY(-6px) scale(1.05)', opacity: 0.7 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: opts.duration ?? MOTION.quick, easing: EASE_OUT }
  );
  return () => animation.cancel();
}

/**
 * Keeps the cancel functions of animations started by a component and runs
 * them when it unmounts: `const track = useMotionScope(); track(flyBetween(a, b));`
 */
export function useMotionScope(): (cancel: () => void) => void {
  const cancels = useRef<Array<() => void>>([]);
  useEffect(
    () => () => {
      cancels.current.forEach((cancel) => cancel());
      cancels.current = [];
    },
    []
  );
  return (cancel) => {
    cancels.current.push(cancel);
  };
}
