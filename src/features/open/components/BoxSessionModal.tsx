import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Modal } from '../../../components/common/Modal';
import { BoxSession, OpenedPack, PullCard } from '../types';
import { PullCardView } from './PullCardView';
import { PackFan } from './PackFan';
import { opRarityStyle, OP_RARITY_LABELS } from './opRarityStyles';
import { rarityRank } from '../services/onePiecePackService';
import { formatCurrency } from '../../../utils/cardDisplay';
import { BookPlus, Check, ChevronRight, Package } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { fanCardsForPack, valueOfCards } from '../services/packOdds';

interface BoxSessionModalProps {
  session: BoxSession | null;
  isOpen: boolean;
  onClose: () => void;
  onSave: (cards: PullCard[], code: string, setName: string) => boolean;
}

interface PackProgress {
  packId: string | null;
  flipped: number[];
  /** Every card of that pack has been turned. */
  done: boolean;
}

const NO_PROGRESS: PackProgress = { packId: null, flipped: [], done: false };

export const BoxSessionModal: React.FC<BoxSessionModalProps> = ({
  session,
  isOpen,
  onClose,
  onSave,
}) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [saved, setSaved] = useState(false);
  // What has been turned, tagged with the pack it was turned on: the next pack
  // starts face down in the same render, so its cards are never counted early.
  const [progress, setProgress] = useState<PackProgress>(NO_PROGRESS);

  useEffect(() => {
    if (isOpen && session) {
      setCurrentIndex(0);
      setSaved(false);
      setProgress(NO_PROGRESS);
    }
  }, [isOpen, session]);

  const pack: OpenedPack | undefined = session?.packs[currentIndex];
  const packId = pack?.id ?? null;
  const onThisPack = progress.packId === packId;
  const flippedIndices = onThisPack ? progress.flipped : NO_PROGRESS.flipped;
  const packRipped = onThisPack && progress.done;
  const isDone = session ? currentIndex >= session.packs.length : false;
  const revealedCount = session ? Math.min(currentIndex + 1, session.packs.length) : 0;

  const currentFanCards = useMemo(() => (pack ? fanCardsForPack(pack) : []), [pack]);

  const hitsSoFar = useMemo(() => {
    if (!session) return [];
    return session.packs
      .slice(0, revealedCount)
      .flatMap((p) => p.hits ?? p.cards.filter((c) => c.isChase))
      .sort((a, b) => rarityRank(a.rarity) - rarityRank(b.rarity));
  }, [session, revealedCount]);

  // Finished packs count in full; the pack in hand counts only its turned cards.
  const revealed = useMemo(() => {
    if (!session) return valueOfCards([]);
    const finished = session.packs
      .slice(0, isDone ? session.packs.length : currentIndex)
      .flatMap((p) => fanCardsForPack(p));
    const inHand = isDone ? [] : flippedIndices.map((i) => currentFanCards[i]);
    return valueOfCards([...finished, ...inHand]);
  }, [session, isDone, currentIndex, flippedIndices, currentFanCards]);

  const handleFlippedChange = useCallback(
    (indices: number[]) =>
      setProgress((prev) => ({
        packId,
        flipped: indices,
        done: prev.packId === packId && prev.done,
      })),
    [packId]
  );
  const handlePackDone = useCallback(
    () =>
      setProgress((prev) => ({
        packId,
        flipped: prev.packId === packId ? prev.flipped : NO_PROGRESS.flipped,
        done: true,
      })),
    [packId]
  );

  if (!session) return null;

  const handleSaveAll = () => {
    const cards = session.packs.flatMap((p) => fanCardsForPack(p));
    const ok = onSave(cards, session.code, session.setName);
    setSaved(ok);
  };

  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-baseline gap-2">
        <span className="section-label">{isDone ? 'Box value' : 'Revealed so far'}</span>
        <motion.span
          key={revealed.cents ?? 'none'}
          initial={{ opacity: 0.55, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.2 }}
          className="text-xl font-bold tabular-nums text-ink-primary"
          data-testid="box-running-value"
        >
          {revealed.cents == null ? '—' : formatCurrency(revealed.cents / 100)}
        </motion.span>
        {revealed.unpriced > 0 ? (
          <span className="text-xs text-ink-muted">{revealed.unpriced} unpriced</span>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-md border border-border-default bg-surface-hover px-4 text-sm font-semibold sm:h-10 text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-overlay"
      >
        Close session
      </button>
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="pack"
      footer={footer}
      variant="stage"
      ariaLabel={`${session.setName} booster box, simulated`}
    >
      <div className="flex h-full flex-col">
        {/* The dialog supplies the close button; the title leaves room for it. */}
        <div className="min-w-0 pr-10">
          <p className="section-label">
            Booster box · {session.code} · {session.packs.length} packs
          </p>
          <h3 className="truncate font-display text-[24px] font-medium leading-tight text-ink-primary">
            {session.setName}
          </h3>
        </div>

        {/* Progress */}
        <div className="mt-3 flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-surface-hover">
            <motion.div
              className="h-full rounded-full bg-accent"
              animate={{ width: `${(revealedCount / session.packs.length) * 100}%` }}
              transition={{ duration: 0.3 }}
            />
          </div>
          <span className="shrink-0 text-xs font-semibold tabular-nums text-ink-secondary">
            {Math.min(revealedCount, session.packs.length)} / {session.packs.length}
          </span>
        </div>

        {/* Running hits */}
        <div className="mt-3 flex min-h-[2rem] flex-wrap items-center gap-1.5">
          {hitsSoFar.length === 0 && (
            <span className="text-xs text-ink-muted">No hits yet — keep ripping.</span>
          )}
          {hitsSoFar.slice(0, 10).map((h, i) => (
            <span
              key={`${h.id}-${i}`}
              className={cn(
                'rounded-sm border px-1.5 py-0.5 text-[11px] font-medium',
                opRarityStyle(h.rarity).badge
              )}
              title={`${h.name} · ${OP_RARITY_LABELS[h.rarity]}`}
            >
              {OP_RARITY_LABELS[h.rarity]}
            </span>
          ))}
          {hitsSoFar.length > 10 && (
            <span className="text-[10px] text-ink-muted">+{hitsSoFar.length - 10} more</span>
          )}
        </div>

        {isDone ? (
          /* ---- Box summary ---- */
          <div className="mt-4 flex-1 overflow-y-auto pb-2 pr-1">
            <div className="mb-3 flex items-center gap-2">
              <Package className="h-4 w-4 text-ink-muted" aria-hidden />
              <h4 className="text-sm font-bold text-ink-primary">Box summary — hits</h4>
            </div>
            {hitsSoFar.length === 0 ? (
              <p className="rounded-md border border-border-subtle bg-surface-inset p-4 text-sm text-ink-muted">
                No chase cards this box. The case odds are unforgiving.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {hitsSoFar.map((card) => (
                  <div
                    key={card.id}
                    className={cn(
                      'overflow-hidden rounded-md border bg-surface-raised',
                      opRarityStyle(card.rarity).border
                    )}
                  >
                    <PullCardView card={card} showPrice={false} />
                  </div>
                ))}
              </div>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSaveAll}
                disabled={saved}
                className={cn(
                  'inline-flex h-11 cursor-pointer items-center gap-2 rounded-md px-4 text-sm font-semibold transition-colors sm:h-10',
                  saved
                    ? 'bg-gain-muted text-gain'
                    : 'bg-accent text-primary-foreground hover:bg-accent-hover'
                )}
              >
                {saved ? <Check className="h-4 w-4" /> : <BookPlus className="h-4 w-4" />}
                {saved ? 'All pulls saved' : 'Save all to simulated collection'}
              </button>
            </div>
          </div>
        ) : pack ? (
          /* ---- Current pack ---- */
          <>
            <div className="mt-2 min-h-0 flex-1">
              <PackFan
                key={pack.id}
                cards={currentFanCards}
                onDone={handlePackDone}
                onFlippedChange={handleFlippedChange}
              />
            </div>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => setCurrentIndex((i) => i + 1)}
                disabled={!packRipped}
                className={cn(
                  'inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-md text-sm font-semibold transition-colors',
                  packRipped
                    ? 'bg-accent text-primary-foreground hover:bg-accent-hover'
                    : 'cursor-not-allowed bg-surface-hover text-ink-muted'
                )}
              >
                {packRipped
                  ? currentIndex === session.packs.length - 1
                    ? 'See box summary'
                    : 'Next pack'
                  : 'Flip remaining cards'}
                {packRipped && <ChevronRight className="h-4 w-4" />}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </Modal>
  );
};
