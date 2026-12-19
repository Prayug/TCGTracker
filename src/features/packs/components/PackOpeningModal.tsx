import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { BookmarkPlus, Check, FastForward, RotateCcw, X } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { tieredPackService, TieredPackService } from '../../../services/tieredPackService';
import { useGame } from '../../../contexts/GameContext';
import { Artwork } from '../../../components/exchange/Artwork';
import { MOTION } from '../../../components/exchange/motion';
import { PackOddsTable } from './PackOddsTable';
import { PackPullSheet } from './PackPullSheet';
import { versusPrice } from '../packSheetMath';
import { BeatsSwatch, PackRateStrip } from './PackRateStrip';
import { SealedPack } from './SealedPack';
import { formatBracketRange, formatChance, packModeSummary } from '../packPresentation';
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

function glamourLevel(pull: ResolvedPull): 'normal' | 'good' | 'amazing' | 'legendary' | 'god' {
  const ratio = pull.valueCents / pull.pack.priceCents;
  if (ratio >= 4) return 'god';
  if (ratio >= 2) return 'legendary';
  if (ratio >= 1.5) return 'amazing';
  if (ratio >= 1.1) return 'good';
  return 'normal';
}

/** The pull in words for a live region: the arrow and colour of the visible label are not read. */
function pullAnnouncement(pull: ResolvedPull): string {
  const versus = versusPrice(pull);
  const difference = formatCurrency(Math.abs(versus.cents) / 100);
  const against =
    versus.tone === 'gain'
      ? `${difference} more than the pack price`
      : versus.tone === 'loss'
        ? `${difference} less than the pack price`
        : 'the same as the pack price';
  const what =
    pull.kind === 'slab'
      ? `${pull.card.name}, ${pull.grader ?? 'PSA'} ${pull.grade ?? '10'}`
      : pull.card.name;
  return `${what}, worth ${formatCurrency(pull.valueCents / 100)}, ${against}.`;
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
  const [saved, setSaved] = useState(false);
  const [saveRefused, setSaveRefused] = useState(false);

  // Decided when the modal opens: WebGL gets the 3D scene, everything else
  // (no WebGL, reduced motion) gets the 2D reveal.
  const { reducedMotion, use3D } = useMemo(() => {
    const reduced = isOpen ? prefersReducedMotion() : false;
    return { reducedMotion: reduced, use3D: isOpen && !reduced && supportsWebGL() };
  }, [isOpen]);

  const opening = usePackOpening({
    service,
    // The odds on screen are the catalog's, so the draw is for the catalog's game.
    game: catalog?.game ?? game,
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
    setSaveRefused(false);
  }, [revealedKey, collection]);

  if (!pack || !catalog) return null;

  const modeName: PackMode = boosted ? 'boosted' : 'normal';
  const mode = pack.modes[modeName];
  const summary = packModeSummary(mode);
  const canOpen = mode.available !== false;

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleSave = () => {
    if (!revealedPull || !revealedKey) return;
    // add() counts only new entries and returns 0 when the browser refuses the
    // write, so the collection itself says whether the pull is now kept.
    const kept =
      collection.add([fromResolvedPull(revealedPull)]) > 0 || collection.has(revealedKey);
    setSaved(kept);
    setSaveRefused(!kept);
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
          {boosted ? 'Rip it open, boosted' : 'Rip it open'}
        </button>
        {!canOpen ? (
          <p className="text-center text-[12.5px] text-ink-muted">
            No card in the pool fits this pack’s brackets right now.
          </p>
        ) : null}
      </div>
    ) : phase.name === 'results' ? (
      <div className="mx-auto flex w-full max-w-lg flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-stretch">
        {saveRefused ? (
          <p role="alert" className="w-full text-[12.5px] text-loss sm:basis-full">
            This browser refused the save, so the pull was not kept.
          </p>
        ) : null}
        <button
          type="button"
          onClick={handleSave}
          disabled={saved}
          className="btn-secondary h-11 w-full shrink-0 justify-center sm:w-auto sm:flex-1"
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
          className="btn-primary h-11 w-full shrink-0 justify-center sm:w-auto sm:flex-1"
        >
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
    >
      <div className="relative h-full">
        {phase.name === 'prep' && (
          <div className="flex h-full flex-col justify-start gap-5 pb-2">
            <div>
              <p className="text-[12.5px] text-ink-muted">Simulated · play money</p>
              <h2 className="mt-1 font-display text-[28px] font-medium leading-tight">
                {pack.name}
              </h2>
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
                <dt className="text-ink-muted">
                  <BeatsSwatch />
                  Beats the price
                </dt>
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
            <PackRateStrip brackets={mode.brackets} priceCents={pack.priceCents} />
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
            <SealedPack
              opening
              name={pack.name}
              priceCents={pack.priceCents}
              cardsPerPack={pack.cardsPerPack}
              boosted={boosted}
              className="w-[min(46vw,10.5rem)]"
            />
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
                className="btn-secondary h-11 sm:h-9"
              >
                <FastForward className="h-4 w-4" aria-hidden />
                {opening.skipRequested ? 'Animation skipped' : 'Skip animation'}
              </button>
              <button type="button" onClick={opening.cancel} className="btn-ghost h-11 sm:h-9">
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
                <button type="button" onClick={opening.retry} className="btn-primary h-11 sm:h-9">
                  <RotateCcw className="h-4 w-4" aria-hidden />
                  Try again
                </button>
              ) : null}
              <button type="button" onClick={opening.cancel} className="btn-secondary h-11 sm:h-9">
                Back to the pack
              </button>
            </div>
          </div>
        )}

        {phase.name === 'reveal' && revealedPull && (
          <div className="relative flex h-full flex-col">
            <div className="mb-4 flex shrink-0 items-center justify-between gap-3">
              <h3 className="text-h1" role="status" aria-live="polite">
                {revealedPull.kind === 'slab'
                  ? `${revealedPull.grader || 'PSA'} ${revealedPull.grade || '10'} slab pulled`
                  : 'You pulled'}
                <span className="sr-only">: {pullAnnouncement(revealedPull)}</span>
              </h3>
              <button
                type="button"
                onClick={opening.skip}
                className="btn-secondary h-11 shrink-0 sm:h-9"
              >
                <FastForward className="h-4 w-4" aria-hidden />
                Skip
              </button>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
              {use3D ? (
                <Suspense
                  fallback={
                    <SealedPack
                      name={pack.name}
                      priceCents={pack.priceCents}
                      cardsPerPack={pack.cardsPerPack}
                      boosted={boosted}
                      className="w-[min(46vw,10.5rem)]"
                    />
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
                <motion.figure
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: MOTION.travel / 1000, ease: [0.23, 1, 0.32, 1] }}
                  className="flex w-[min(60vw,15rem)] flex-col items-center gap-3"
                  data-testid="pack-reveal-2d"
                >
                  <Artwork
                    card={{
                      id: revealedPull.card.id,
                      name: revealedPull.card.name,
                      images: revealedPull.card.images ?? null,
                      number: revealedPull.card.number ?? null,
                      set: revealedPull.card.set
                        ? { id: revealedPull.card.set.id, name: revealedPull.card.set.name }
                        : null,
                    }}
                    size="large"
                    priority
                  />
                  <figcaption className="text-center">
                    <span className="block font-display text-[20px] leading-tight">
                      {revealedPull.card.name}
                    </span>
                    <span className="mt-1 block font-mono text-[17px] tabular-nums">
                      {formatCurrency(revealedPull.valueCents / 100)}
                      <span
                        className={cn(
                          'ml-2 text-[13px]',
                          versusPrice(revealedPull).tone === 'gain' && 'text-gain',
                          versusPrice(revealedPull).tone === 'loss' && 'text-loss'
                        )}
                      >
                        {versusPrice(revealedPull).label}
                      </span>
                    </span>
                  </figcaption>
                </motion.figure>
              )}
            </div>
          </div>
        )}

        {phase.name === 'results' && revealedPull && (
          <div className="flex h-full min-h-0 flex-col gap-4 overflow-y-auto">
            <PackPullSheet pull={revealedPull} />
            <p className="shrink-0 text-[12.5px] text-ink-muted" role="status" aria-live="polite">
              <span className="sr-only">You pulled {pullAnnouncement(revealedPull)} </span>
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
