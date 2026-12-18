import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { BookmarkPlus, Check, FastForward, RotateCcw, Sparkles, X, Zap } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import {
  tieredPackService,
  toPackPull,
  TieredPackService,
} from '../../../services/tieredPackService';
import { useGame } from '../../../contexts/GameContext';
import { PackPullCardDisplay } from './PackPullCardDisplay';
import { PackPullResults } from './PackPullResults';
import { PackOddsTable } from './PackOddsTable';
import {
  formatBracketRange,
  formatChance,
  getPullTheme,
  packModeSummary,
  packTierTheme,
} from '../packPresentation';
import {
  fromResolvedPull,
  simulatedCollection,
  SimulatedCollection,
  simulatedPullKey,
} from '../simulatedCollection';
import { usePackOpening } from '../usePackOpening';
import type {
  CatalogPack,
  PackCatalog,
  PackMode,
  PackRequestError,
  PoolSummary,
  ResolvedPull,
} from '../types';
import { formatCurrency } from '../../../utils/cardDisplay';
import { cn } from '../../../lib/utils';

const PackOpeningScene = lazy(() => import('./PackOpeningScene'));

function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(
      window.WebGLRenderingContext &&
      (canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
    );
  } catch {
    return false;
  }
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

interface PackOpeningModalProps {
  pack: CatalogPack | null;
  catalog: PackCatalog | null;
  isOpen: boolean;
  onClose: () => void;
  initialBoosted?: boolean;
  /** Test seams; the app uses the shared instances. */
  service?: Pick<TieredPackService, 'createDraw' | 'resolveDraw'>;
  collection?: Pick<SimulatedCollection, 'add' | 'has'>;
}

function rarityGlow(rarity?: string): string {
  const r = (rarity || '').toLowerCase();
  if (r.includes('secret') || r.includes('rainbow'))
    return 'from-yellow-400 via-pink-400 to-purple-400';
  if (r.includes('ultra')) return 'from-purple-400 to-pink-400';
  if (r.includes('holo')) return 'from-blue-400 to-purple-400';
  if (r.includes('rare')) return 'from-yellow-400 to-orange-400';
  if (r.includes('uncommon')) return 'from-green-400 to-blue-400';
  return 'from-gray-400 to-gray-500';
}

function glamourLevel(pull: ResolvedPull): 'normal' | 'good' | 'amazing' | 'legendary' | 'god' {
  const ratio = pull.valueCents / pull.pack.priceCents;
  if (ratio >= 4) return 'god';
  if (ratio >= 2) return 'legendary';
  if (ratio >= 1.5) return 'amazing';
  if (ratio >= 1.1) return 'good';
  return 'normal';
}

function warmingMessage(pool: PoolSummary | null): string {
  const progress = pool?.progress;
  const percent =
    progress && progress.total > 0
      ? ` (${Math.min(99, Math.floor((progress.done / progress.total) * 100))}%)`
      : '';
  return `Getting the card pool ready${percent}. The first pack after a price refresh takes longer. Your draw is kept.`;
}

function failureCopy(error: PackRequestError): { title: string; body: string } {
  switch (error.kind) {
    case 'timeout':
      return {
        title: 'The pack service did not answer in time',
        body: `${error.message} Trying again asks for the same draw, so the result cannot change.`,
      };
    case 'network':
      return {
        title: 'Could not reach the pack service',
        body: 'Check your connection. Trying again asks for the same draw, so the result cannot change.',
      };
    case 'warming':
      return {
        title: 'The card pool is still being prepared',
        body: 'It is taking longer than usual. Trying again asks for the same draw, so the result cannot change.',
      };
    case 'empty':
      return {
        title: 'This pack cannot be opened right now',
        body: 'No card in the pool falls inside any of its price brackets, and a pull is never taken from outside them.',
      };
    default:
      return {
        title: 'The pack service had a problem',
        body: 'Trying again asks for the same draw, so the result cannot change.',
      };
  }
}

export const PackOpeningModal: React.FC<PackOpeningModalProps> = ({
  pack,
  catalog,
  isOpen,
  onClose,
  initialBoosted = false,
  service = tieredPackService,
  collection = simulatedCollection,
}) => {
  const { game } = useGame();
  const [boosted, setBoosted] = useState(initialBoosted);
  const [showFlash, setShowFlash] = useState(false);
  const [screenShake, setScreenShake] = useState(false);
  const [saved, setSaved] = useState(false);

  // Decided when the modal opens: WebGL gets the 3D scene, everything else
  // (no WebGL, reduced motion) gets the 2D reveal.
  const { reducedMotion, use3D } = useMemo(() => {
    const reduced = isOpen ? prefersReducedMotion() : false;
    return { reducedMotion: reduced, use3D: isOpen && !reduced && supportsWebGL() };
  }, [isOpen]);

  const opening = usePackOpening({
    service,
    game,
    animate: !reducedMotion,
    autoRevealMs: use3D ? undefined : 1500,
  });
  const { phase, reset } = opening;

  useEffect(() => {
    if (isOpen) setBoosted(initialBoosted);
  }, [isOpen, initialBoosted]);

  // Closing stops everything: the request, the timers and the scene.
  useEffect(() => {
    if (!isOpen) reset();
  }, [isOpen, reset]);

  const revealedPull = phase.name === 'reveal' || phase.name === 'results' ? phase.pull : null;
  const revealedKey = revealedPull
    ? simulatedPullKey({ drawId: revealedPull.draw.drawId, cardId: revealedPull.card.id })
    : null;

  useEffect(() => {
    setSaved(revealedKey ? collection.has(revealedKey) : false);
  }, [revealedKey, collection]);

  // The flash and shake that accompany the 3D tear; cleared with the stage.
  const in3DReveal = phase.name === 'reveal' && use3D;
  useEffect(() => {
    if (!in3DReveal) return;
    const timers = [
      setTimeout(() => setShowFlash(true), 1100),
      setTimeout(() => setScreenShake(true), 1150),
      setTimeout(() => setShowFlash(false), 1300),
      setTimeout(() => setScreenShake(false), 1500),
    ];
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      setShowFlash(false);
      setScreenShake(false);
    };
  }, [in3DReveal]);

  if (!pack || !catalog) return null;

  const modeName: PackMode = boosted ? 'boosted' : 'normal';
  const mode = pack.modes[modeName];
  const summary = packModeSummary(mode);
  const tier = packTierTheme(pack.tier);
  const legacyPull = revealedPull ? toPackPull(revealedPull) : null;
  const resultTheme = legacyPull ? getPullTheme(legacyPull) : null;
  const canOpen = mode.available !== false;

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleSave = () => {
    if (!revealedPull) return;
    collection.add([fromResolvedPull(revealedPull)]);
    setSaved(true);
  };

  const footer =
    phase.name === 'prep' ? (
      <div className="flex w-full flex-col gap-1.5">
        <button
          type="button"
          onClick={() => opening.open(pack, modeName)}
          disabled={!canOpen}
          className="btn-primary h-12 w-full justify-center text-[15px]"
        >
          {boosted ? (
            <Zap className="h-5 w-5 shrink-0" aria-hidden />
          ) : (
            <Sparkles className="h-5 w-5 shrink-0" aria-hidden />
          )}
          {boosted ? 'Rip it open, boosted' : 'Rip it open'}
        </button>
        {!canOpen ? (
          <p className="text-center text-[12.5px] text-ink-muted">
            No card in the pool fits this pack’s brackets right now.
          </p>
        ) : null}
      </div>
    ) : phase.name === 'results' ? (
      <div className="mx-auto flex w-full max-w-lg flex-col gap-2 sm:flex-row sm:items-stretch">
        <button
          type="button"
          onClick={handleSave}
          disabled={saved}
          className="btn-secondary h-11 flex-1 justify-center"
        >
          {saved ? (
            <Check className="h-4 w-4 shrink-0" aria-hidden />
          ) : (
            <BookmarkPlus className="h-4 w-4 shrink-0" aria-hidden />
          )}
          {saved ? 'In your simulated collection' : 'Save to simulated collection'}
        </button>
        <button
          type="button"
          onClick={() => opening.open(pack, modeName)}
          disabled={!canOpen}
          className="btn-primary h-11 flex-1 justify-center"
        >
          <Sparkles className="h-4 w-4 shrink-0" aria-hidden />
          Open another
        </button>
      </div>
    ) : null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      size="pack"
      variant="stage"
      footer={footer}
      ariaLabel={`${pack.name}, simulated pack`}
      className={cn(phase.name === 'results' && resultTheme?.modalRing)}
    >
      <AnimatePresence>
        {showFlash && (
          <motion.div
            initial={{ opacity: 0.9 }}
            animate={{ opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="pointer-events-none absolute inset-0 z-50 bg-white/70"
          />
        )}
      </AnimatePresence>

      <div className={cn('relative h-full', screenShake && 'animate-screen-shake')}>
        {phase.name === 'prep' && (
          <div className="flex h-full flex-col justify-start gap-5 pb-2">
            <div>
              <p className="text-[12.5px] text-ink-muted">Simulated · play money</p>
              <h2 className="mt-1 text-h1">{pack.name}</h2>
              <p className="mt-1 font-mono text-[17px] tabular-nums text-ink-secondary">
                {formatCurrency(pack.priceCents / 100)}
                <span className="ml-1.5 font-sans text-[13px] text-ink-muted">
                  per pack · {pack.cardsPerPack} card{pack.cardsPerPack === 1 ? '' : 's'}
                </span>
              </p>
            </div>

            <dl className="grid grid-cols-3 gap-3 border-y border-rule py-3 text-[12.5px]">
              <div>
                <dt className="text-ink-muted">Average pull</dt>
                <dd className="font-mono text-[15px] tabular-nums">
                  {mode.expectedValueCents != null
                    ? formatCurrency(mode.expectedValueCents / 100)
                    : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">Beats the price</dt>
                <dd className="font-mono text-[15px] tabular-nums">
                  {mode.beatCostPercent != null ? formatChance(mode.beatCostPercent) : '—'}
                </dd>
              </div>
              <div>
                <dt className="text-ink-muted">Typical result</dt>
                <dd
                  className={cn(
                    'font-mono text-[15px] tabular-nums',
                    mode.net && (mode.net.p50Cents >= 0 ? 'text-gain' : 'text-loss')
                  )}
                >
                  {mode.net ? formatCurrency(mode.net.p50Cents / 100, { signed: true }) : '—'}
                </dd>
              </div>
            </dl>
            <p className="-mt-2 text-[12px] text-ink-muted">
              {mode.expectedValueCents != null && mode.net
                ? `Worked out exactly from the odds below and today’s pool. One pull in ten nets ${formatCurrency(mode.net.p10Cents / 100, { signed: true })} or worse, one in ten ${formatCurrency(mode.net.p90Cents / 100, { signed: true })} or better.`
                : summary.poolKnown
                  ? 'No card in the pool fits this pack right now, so there is nothing to average.'
                  : 'These figures appear once the card pool has loaded. Until then they are unknown, not zero.'}
            </p>

            <div>
              <h3 className="text-h3 mb-1.5">
                Pull rates{boosted ? ', boosted' : ''}
                <span className="ml-2 font-normal text-ink-muted">
                  {formatBracketRange(summary.floorCents, summary.topCents)}
                </span>
              </h3>
              <PackOddsTable
                mode={mode}
                pool={catalog.pool}
                slabs={catalog.slabs}
                boosted={boosted}
                packName={pack.name}
              />
            </div>

            <label
              htmlFor="pack-modal-boost"
              className="flex cursor-pointer items-center justify-between gap-3 border-t border-rule pt-3 text-[13px]"
            >
              <span className="font-medium">
                Boosted odds
                <span
                  id="pack-modal-boost-hint"
                  className="block text-[12px] font-normal text-ink-muted"
                >
                  Same price, lower floor, higher ceiling
                </span>
              </span>
              <input
                id="pack-modal-boost"
                type="checkbox"
                role="switch"
                aria-describedby="pack-modal-boost-hint"
                className="h-5 w-9 cursor-pointer accent-[var(--accent)]"
                checked={boosted}
                onChange={(event) => setBoosted(event.target.checked)}
              />
            </label>
          </div>
        )}

        {phase.name === 'rolling' && (
          <div className="flex h-full flex-col items-center justify-center gap-6 pb-2">
            <div
              className={cn(
                'relative rounded-lg bg-gradient-to-br p-10 shadow-elevated motion-safe:animate-bounce sm:p-12',
                tier.gradient
              )}
              aria-hidden
            >
              <Sparkles className="h-20 w-20 text-white motion-safe:animate-spin sm:h-24 sm:w-24" />
            </div>
            <div className="max-w-[44ch] text-center" role="status" aria-live="polite">
              <p className="text-h1">Opening pack…</p>
              <p className="mt-2 text-[13.5px] text-ink-secondary">
                {phase.warming
                  ? warmingMessage(phase.warming)
                  : phase.slow
                    ? 'This is taking longer than usual. You can keep waiting or cancel.'
                    : 'Drawing your card.'}
              </p>
              {opening.skipRequested ? (
                <p className="mt-1 text-[12.5px] text-ink-muted">
                  Animation skipped. The result shows the moment it arrives.
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={opening.skip}
                disabled={opening.skipRequested}
                className="btn-secondary"
              >
                <FastForward className="h-4 w-4" aria-hidden />
                {opening.skipRequested ? 'Animation skipped' : 'Skip animation'}
              </button>
              <button type="button" onClick={opening.cancel} className="btn-ghost">
                <X className="h-4 w-4" aria-hidden />
                Cancel
              </button>
            </div>
          </div>
        )}

        {phase.name === 'failed' && (
          <div className="flex h-full flex-col items-center justify-center gap-5 pb-2">
            <div role="alert" className="max-w-[48ch] border-l-2 border-loss py-1 pl-3">
              <p className="text-[15px] font-medium text-ink-primary">
                {failureCopy(phase.error).title}
              </p>
              <p className="mt-1 text-[13px] text-ink-secondary">{failureCopy(phase.error).body}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {phase.error.retryable ? (
                <button type="button" onClick={opening.retry} className="btn-primary">
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  Try again
                </button>
              ) : null}
              <button type="button" onClick={opening.cancel} className="btn-secondary">
                Back to the pack
              </button>
            </div>
          </div>
        )}

        {phase.name === 'reveal' && legacyPull && revealedPull && (
          <div className="relative flex h-full flex-col">
            <button
              type="button"
              onClick={opening.skip}
              className="btn-secondary absolute right-0 top-0 z-20 h-8 text-[12.5px]"
            >
              <FastForward className="h-3.5 w-3.5" aria-hidden />
              Skip
            </button>
            <h3 className="text-h1 mb-4 shrink-0 text-center" role="status" aria-live="polite">
              {revealedPull.kind === 'slab'
                ? `${revealedPull.grader || 'PSA'} ${revealedPull.grade || '10'} slab pulled`
                : 'You pulled'}
            </h3>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
              {use3D ? (
                <Suspense
                  fallback={
                    <div className="flex h-full min-h-[400px] w-full items-center justify-center">
                      <div className="h-12 w-12 animate-spin rounded-full border-2 border-border-default border-t-accent motion-reduce:animate-none" />
                    </div>
                  }
                >
                  <PackOpeningScene
                    tier={pack.tier}
                    cardImages={[revealedPull.card.images?.small ?? null]}
                    cardRarities={[revealedPull.card.rarity ?? '']}
                    onComplete={opening.finishReveal}
                    glamourLevel={glamourLevel(revealedPull)}
                  />
                </Suspense>
              ) : (
                <motion.div
                  initial={{ opacity: 0, y: 80, scale: 0.6 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 22 }}
                  className="relative origin-bottom px-2 pb-4"
                >
                  <div
                    className={cn(
                      'absolute -inset-4 rounded-xl bg-gradient-to-r opacity-60 blur-2xl motion-safe:animate-pulse',
                      revealedPull.kind === 'slab'
                        ? 'from-amber-400 via-yellow-300 to-orange-500'
                        : rarityGlow(revealedPull.card.rarity)
                    )}
                    aria-hidden
                  />
                  <PackPullCardDisplay
                    card={revealedPull.card}
                    isSlab={revealedPull.kind === 'slab'}
                    rarityClassName={rarityGlow(revealedPull.card.rarity)}
                    size="reveal"
                    showSlabEffects={revealedPull.kind === 'slab'}
                    grader={revealedPull.grader ?? undefined}
                    grade={revealedPull.grade ?? undefined}
                    imageClassName="h-auto max-h-[min(60vh,500px)] w-auto max-w-[min(75vw,22rem)]"
                  />
                  <p
                    className={cn(
                      'absolute bottom-6 left-1/2 -translate-x-1/2 rounded-md px-3 py-1.5 font-mono text-[17px] font-semibold tabular-nums text-primary-foreground',
                      revealedPull.valueCents > pack.priceCents ? 'bg-gain' : 'bg-loss'
                    )}
                  >
                    {formatCurrency(revealedPull.valueCents / 100)}
                  </p>
                </motion.div>
              )}
            </div>
          </div>
        )}

        {phase.name === 'results' && legacyPull && revealedPull && (
          <div className="flex h-full min-h-0 flex-col gap-3">
            <div className="min-h-0 flex-1">
              <PackPullResults
                packPull={legacyPull}
                rarityClassName={rarityGlow(revealedPull.card.rarity)}
              />
            </div>
            <p className="shrink-0 text-[12.5px] text-ink-muted" role="status" aria-live="polite">
              Rolled the{' '}
              <span className="font-mono tabular-nums">
                {formatBracketRange(revealedPull.bracket.minCents, revealedPull.bracket.maxCents)}
              </span>{' '}
              bracket, a {formatChance(revealedPull.bracket.effectivePercent)} chance.
              {revealedPull.repeatedBracket
                ? ' You had already pulled every card in this bracket this session, so this one is a repeat.'
                : ''}{' '}
              Simulated pulls stay out of your vault.
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
};
