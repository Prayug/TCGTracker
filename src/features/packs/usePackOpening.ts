import { useCallback, useEffect, useRef, useState } from 'react';
import type { TieredPackService } from '../../services/tieredPackService';
import {
  CatalogPack,
  PackDraw,
  PackGame,
  PackMode,
  PackRequestError,
  PoolSummary,
  ResolvedPull,
} from './types';

/**
 * The life of one rip, from the button to the result.
 *
 * A draw is created once and kept through every retry, so trying again can
 * only fetch the same pull, never roll a new one. Every request is bounded by
 * the service; this hook adds cancel, skip and the wait while the server warms
 * its pool. Closing or unmounting aborts the request and clears every timer.
 */

export type OpeningPhase =
  | { name: 'prep' }
  | {
      name: 'rolling';
      draw: PackDraw;
      /** How many times this draw has been requested, starting at 1. */
      attempt: number;
      /** Set while the server is still preparing its card pool. */
      warming: PoolSummary | null;
      /** True once the request has taken long enough to say so. */
      slow: boolean;
    }
  | { name: 'failed'; draw: PackDraw; error: PackRequestError }
  | { name: 'reveal'; pull: ResolvedPull }
  | { name: 'results'; pull: ResolvedPull };

export interface PackOpeningOptions {
  service: Pick<TieredPackService, 'createDraw' | 'resolveDraw'>;
  game: PackGame;
  /** False when motion is reduced: the result shows as soon as it arrives. */
  animate: boolean;
  /** Shortest time the opening animation plays before the reveal, unless skipped. */
  minRollMs?: number;
  /** When set, the reveal ends by itself after this long (the 2D path). */
  autoRevealMs?: number;
  /** After this long without an answer, say the request is slow. */
  slowAfterMs?: number;
  /** Longest total wait for a pool that is still warming before giving up. */
  maxWarmingMs?: number;
  now?: () => number;
}

export interface PackOpening {
  phase: OpeningPhase;
  /** True once Skip was pressed for the current rip. */
  skipRequested: boolean;
  open: (pack: CatalogPack, mode: PackMode) => void;
  /** Ask again for the draw that failed. Never creates a new draw. */
  retry: () => void;
  /** Stop waiting and go back to the pack. The draw is dropped unseen. */
  cancel: () => void;
  /** Skip any animation; the result shows as soon as it exists. */
  skip: () => void;
  /** The reveal animation finished. */
  finishReveal: () => void;
  reset: () => void;
}

const DEFAULTS = {
  minRollMs: 1200,
  slowAfterMs: 2500,
  maxWarmingMs: 120_000,
};

export function usePackOpening(options: PackOpeningOptions): PackOpening {
  const [phase, setPhase] = useState<OpeningPhase>({ name: 'prep' });
  const [skipRequested, setSkipRequested] = useState(false);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const packRef = useRef<CatalogPack | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Bumped whenever the current rip is abandoned, so late answers are ignored. */
  const runRef = useRef(0);
  const skipRef = useRef(false);
  const timersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
  /** Wakes a wait that Skip is allowed to cut short. */
  const wakeRef = useRef<(() => void) | null>(null);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((timer) => clearTimeout(timer));
    timersRef.current.clear();
    wakeRef.current?.();
    wakeRef.current = null;
  }, []);

  const abandon = useCallback(() => {
    runRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    clearTimers();
  }, [clearTimers]);

  // Nothing may outlive the view: no request, no timer, no state update.
  useEffect(() => abandon, [abandon]);

  const wait = useCallback((ms: number, skippable: boolean) => {
    return new Promise<void>((resolve) => {
      if (ms <= 0 || (skippable && skipRef.current)) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        timersRef.current.delete(timer);
        if (wakeRef.current === done) wakeRef.current = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      timersRef.current.add(timer);
      if (skippable) wakeRef.current = done;
    });
  }, []);

  const run = useCallback(
    async (draw: PackDraw, pack: CatalogPack) => {
      abandon();
      const runId = runRef.current;
      const alive = () => runRef.current === runId;
      const opts = { ...DEFAULTS, ...optionsRef.current };
      const now = opts.now ?? Date.now;
      const controller = new AbortController();
      abortRef.current = controller;
      const startedAt = now();

      let attempt = 1;
      let warming: PoolSummary | null = null;
      setPhase({ name: 'rolling', draw, attempt, warming, slow: false });

      const slowTimer = setTimeout(() => {
        timersRef.current.delete(slowTimer);
        if (!alive()) return;
        setPhase((current) =>
          current.name === 'rolling' && current.draw.drawId === draw.drawId
            ? { ...current, slow: true }
            : current
        );
      }, opts.slowAfterMs);
      timersRef.current.add(slowTimer);

      for (;;) {
        try {
          const pull = await opts.service.resolveDraw(draw, pack, { signal: controller.signal });
          if (!alive()) return;
          clearTimeout(slowTimer);
          timersRef.current.delete(slowTimer);

          const animate = optionsRef.current.animate;
          if (animate) await wait(opts.minRollMs - (now() - startedAt), true);
          if (!alive()) return;

          if (!animate || skipRef.current) {
            setPhase({ name: 'results', pull });
            return;
          }
          setPhase({ name: 'reveal', pull });
          const autoRevealMs = optionsRef.current.autoRevealMs;
          if (autoRevealMs != null) {
            await wait(autoRevealMs, true);
            if (alive()) setPhase({ name: 'results', pull });
          }
          return;
        } catch (error) {
          if (!alive()) return;
          const failure =
            error instanceof PackRequestError
              ? error
              : new PackRequestError('server', 'The pack could not be opened.');
          if (failure.kind === 'cancelled') return;

          if (failure.kind === 'warming' && now() - startedAt < opts.maxWarmingMs) {
            warming = failure.details.pool ?? warming;
            attempt += 1;
            setPhase((current) =>
              current.name === 'rolling' ? { ...current, attempt, warming } : current
            );
            await wait(failure.details.retryAfterMs ?? 1500, false);
            if (!alive()) return;
            continue;
          }

          clearTimeout(slowTimer);
          timersRef.current.delete(slowTimer);
          setPhase({ name: 'failed', draw, error: failure });
          return;
        }
      }
    },
    [abandon, wait]
  );

  const open = useCallback(
    (pack: CatalogPack, mode: PackMode) => {
      const { service, game, animate } = optionsRef.current;
      packRef.current = pack;
      skipRef.current = !animate;
      setSkipRequested(false);
      void run(service.createDraw(pack.id, mode, game), pack);
    },
    [run]
  );

  const retry = useCallback(() => {
    const current = phaseRef.current;
    if (current.name === 'failed' && packRef.current) {
      void run(current.draw, packRef.current);
    }
  }, [run]);

  const reset = useCallback(() => {
    abandon();
    skipRef.current = false;
    setSkipRequested(false);
    setPhase({ name: 'prep' });
  }, [abandon]);

  const skip = useCallback(() => {
    skipRef.current = true;
    setSkipRequested(true);
    wakeRef.current?.();
    setPhase((current) =>
      current.name === 'reveal' ? { name: 'results', pull: current.pull } : current
    );
  }, []);

  const finishReveal = useCallback(() => {
    setPhase((current) =>
      current.name === 'reveal' ? { name: 'results', pull: current.pull } : current
    );
  }, []);

  return { phase, skipRequested, open, retry, cancel: reset, skip, finishReveal, reset };
}
