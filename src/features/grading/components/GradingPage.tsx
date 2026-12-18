import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { useToast } from '../../../components/common/Toast';
import { useGame } from '../../../contexts/GameContext';
import type { IdentifyCandidate } from '../../../services/cardScannerApi';
import { fetchGradedPrices } from '../../../services/gradedPricesApi';
import {
  getGradingHistory,
  getGradingReport,
  gradeCard,
  recoverGrade,
  resumeGrade,
  ReviewInput,
  saveGradingReview,
} from '../../../services/gradingService';
import { onePieceApi } from '../../../services/onepieceApi';
import { pokemonApi } from '../../../services/pokemonApi';
import {
  GradingHistoryEntry,
  GradingReport,
  hasOverallEstimate,
  NOT_A_CERTIFICATION,
} from '../../../types/grading';
import { PokemonCard } from '../../../types/pokemon';
import { formatCurrency } from '../../../utils/cardDisplay';
import { AnyCard, getCardPrice } from '../../../utils/cardPrice';
import { compressImage } from '../../../utils/imageCompress';
import { AttemptFailure } from '../../capture/components/AttemptFailure';
import { CaptureTask } from '../../capture/components/CaptureTask';
import { ReadinessNotice } from '../../capture/components/ReadinessNotice';
import { capabilityLines, describeReadiness } from '../../capture/readiness';
import { useCaptureDraft } from '../../capture/useCaptureDraft';
import { useReadiness } from '../../capture/useReadiness';
import { useVisionAttempt } from '../../capture/useVisionAttempt';
import { candidateLine } from '../../scanner/confidence';
import { AddToVaultModal } from '../../vault/components/AddToVaultModal';
import {
  buildGradeDecision,
  GradeMarket,
  marketFromPrices,
  vaultConditionFromDecision,
} from '../gradingDecision';
import {
  loadSubmissionQueue,
  removeFromSubmissionQueue,
  SubmissionQueueItem,
} from '../submissionQueue';
import { isSavedToVault, markSavedToVault } from '../savedCopies';
import { CardSearchPickerModal } from './CardSearchPickerModal';
import { GradingHistory } from './GradingHistory';
import { GradingResultView } from './GradingResultView';
import { InspectionSequence } from './InspectionSteps';
import { WithheldReportView } from './WithheldReportView';

const GAME_LABEL = { pokemon: 'Pokémon', onepiece: 'One Piece' } as const;

/** A catalog card the collector picked by hand is, by that act, a confirmed print. */
function candidateFromCard(card: PokemonCard, game: 'pokemon' | 'onepiece'): IdentifyCandidate {
  return {
    cardId: card.id,
    game,
    name: card.name,
    setCode: card.set?.id ?? null,
    setName: card.set?.name ?? null,
    number: card.number ?? null,
    denominator: null,
    language: card.language ?? null,
    rarity: card.rarity ?? null,
    score: null,
    evidence: [],
  };
}

export const GradingPage: React.FC = () => {
  const { game } = useGame();
  const { showToast } = useToast();
  const { result: readiness, checking, refresh } = useReadiness();
  const view = useMemo(() => describeReadiness(readiness, 'grade', game), [readiness, game]);
  const { draft, persisted, setPhoto, swapSides, setCandidate, reset } = useCaptureDraft(game);

  const [report, setReport] = useState<GradingReport | null>(null);
  const [history, setHistory] = useState<GradingHistoryEntry[]>([]);
  const [exactCard, setExactCard] = useState<AnyCard | null>(null);
  const [market, setMarket] = useState<GradeMarket | null>(null);
  const [marketLoading, setMarketLoading] = useState(false);
  const [queue, setQueue] = useState<SubmissionQueueItem[]>(() => loadSubmissionQueue());
  const [picker, setPicker] = useState<null | 'identify' | 'vault'>(null);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const omitBack = useRef(false);

  const refreshHistory = useCallback(async () => {
    setHistory(await getGradingHistory());
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  const confirmed = draft.confirmed ? draft.candidate : null;

  const attempt = useVisionAttempt<GradingReport>({
    send: async (operationId) => {
      const front = draft.front as string;
      const thumb = await compressImage(front, { maxSide: 240, quality: 0.7 }).then(
        (t) => t.dataUrl,
        () => null
      );
      return gradeCard(front, {
        operationId,
        back: omitBack.current ? undefined : (draft.back ?? undefined),
        game,
        // An unconfirmed guess is not sent: the estimate is stored without a card
        // rather than against a print nobody confirmed.
        cardId: confirmed?.cardId,
        cardName: confirmed?.name,
        cardConfirmed: Boolean(confirmed),
        thumb,
      });
    },
    resume: (operationId) => resumeGrade(operationId),
    recover: (operationId) => recoverGrade(operationId),
    onDone: (next) => {
      setReport(next);
      void refreshHistory();
    },
  });
  const resetAttempt = attempt.reset;

  // A price is looked up only for a print the collector confirmed.
  const pricedId = report?.cardConfirmed && report.cardId ? report.cardId : null;
  const pricedGame = report?.game ?? game;
  const pricedName = report?.cardName ?? '';

  useEffect(() => {
    setExactCard(null);
    setMarket(null);
    if (!pricedId) {
      setMarketLoading(false);
      return undefined;
    }
    let cancelled = false;
    setMarketLoading(true);
    void (async () => {
      const card = await (
        pricedGame === 'onepiece'
          ? onePieceApi.getCardById(pricedId)
          : pokemonApi.getCardById(pricedId)
      ).catch(() => null);
      if (cancelled) return;
      setExactCard(card);
      const pokemon = card && pricedGame === 'pokemon' ? (card as PokemonCard) : null;
      const graded = await fetchGradedPrices({
        cardId: pricedId,
        cardName: pricedName,
        setId: pokemon?.set?.id,
        setName: pokemon?.set?.name,
        cardNumber: pokemon?.number,
        language: pokemon?.language,
        matchName: pokemon?.matchName,
        variant: pokemon?.preferredVariant,
      }).catch(() => null);
      if (cancelled) return;
      const raw = card ? getCardPrice(card) : null;
      setMarket(marketFromPrices(raw && raw > 0 ? raw : null, graded?.prices));
      setMarketLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [pricedId, pricedGame, pricedName]);

  const review = useCallback(
    (input: ReviewInput) => {
      if (!report) return;
      void saveGradingReview(report, input).then((next) => {
        setReport((current) => (current && current.id === next.id ? next : current));
        void refreshHistory();
      });
    },
    [report, refreshHistory]
  );

  const estimate = (frontOnly: boolean) => {
    omitBack.current = frontOnly;
    attempt.start();
  };

  const another = () => {
    setReport(null);
    resetAttempt();
    reset();
    setPicker(null);
    setVaultOpen(false);
  };

  /** Back to the same photos, so one side can be replaced without losing the other. */
  const retake = () => {
    setReport(null);
    resetAttempt();
  };

  const onPicked = (card: PokemonCard) => {
    const mode = picker;
    setPicker(null);
    const candidate = candidateFromCard(card, game);
    if (report) {
      review({ kind: 'identity', cardId: card.id, cardName: card.name });
      showToast(`Saved as ${card.name}`, 'success');
    } else {
      setCandidate(candidate, true);
    }
    if (mode === 'vault') setVaultOpen(true);
  };

  const openHistory = async (entry: GradingHistoryEntry) => {
    const full = await getGradingReport(entry);
    if (!full) {
      showToast('That estimate is no longer available.', 'error');
      return;
    }
    resetAttempt();
    setReport(full);
  };

  const failure = attempt.state.phase === 'failed' ? attempt.state : null;
  const running = attempt.state.phase === 'running';
  const backFailed = failure?.error.side === 'back' && Boolean(draft.front);
  const graded = report && hasOverallEstimate(report) ? report : null;
  const decision = useMemo(
    () => (graded ? buildGradeDecision(graded, { identified: Boolean(pricedId), market }) : null),
    [graded, pricedId, market]
  );
  const vaultCard = exactCard && pricedGame === 'pokemon' ? (exactCard as PokemonCard) : null;

  return (
    <PageShell className="relative">
      {!report && (
        <PageHeader
          title="Photo grade estimate"
          meta={GAME_LABEL[game]}
          description="Photograph the front and the back. You get an estimated grade range from those photos, with the evidence behind it and what could not be measured."
        />
      )}

      <div className="mt-5 space-y-6">
        {!report && (
          <ReadinessNotice
            view={view}
            checking={checking}
            onRefresh={refresh}
            capabilities={capabilityLines(readiness, game)}
          />
        )}

        {!report && (
          <div className="mx-auto max-w-3xl">
            <CaptureTask
              purpose="grade"
              game={game}
              front={draft.front}
              back={draft.back}
              onPhoto={setPhoto}
              onSwap={swapSides}
              phoneCapture={view.phoneCapture}
              busy={running}
              correction={failure?.error.correction ?? null}
            >
              {!persisted && (
                <p className="mb-3 text-meta text-ink-muted">
                  These photos are too large to keep across a reload. They stay until you close or
                  reload this tab.
                </p>
              )}

              <div className="mb-3 text-[13px]" data-identity={confirmed ? 'confirmed' : 'none'}>
                {confirmed ? (
                  <p className="text-ink-secondary">
                    For <span className="font-medium text-ink-primary">{confirmed.name}</span>
                    {' · '}
                    {candidateLine(confirmed)}.{' '}
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => setPicker('identify')}
                    >
                      Change
                    </button>
                  </p>
                ) : draft.candidate ? (
                  <p className="text-ink-secondary">
                    Is this {draft.candidate.name} · {candidateLine(draft.candidate)}?{' '}
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => setCandidate(draft.candidate, true)}
                    >
                      Yes, this print
                    </button>
                    {' · '}
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => setPicker('identify')}
                    >
                      Choose another
                    </button>
                  </p>
                ) : (
                  <p className="text-ink-secondary">
                    No card chosen. You will get condition notes, and no price until you confirm
                    which print this is.{' '}
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => setPicker('identify')}
                    >
                      Choose the card
                    </button>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!draft.front || !view.canSend || running}
                  onClick={() => estimate(false)}
                >
                  {draft.back || !draft.front ? 'Get the estimate' : 'Estimate from the front only'}
                </button>
                {(draft.front || draft.back) && (
                  <button type="button" className="btn-ghost" onClick={another} disabled={running}>
                    Start over
                  </button>
                )}
              </div>
              <p className="mt-2 max-w-[60ch] text-meta text-ink-muted">
                {draft.front && !draft.back
                  ? 'Without the back, nothing on the back is measured and the estimate is wider. '
                  : ''}
                {NOT_A_CERTIFICATION}
              </p>
            </CaptureTask>
          </div>
        )}

        {running && <InspectionSequence src={draft.front} />}

        {failure && !report && (
          <div className="mx-auto max-w-3xl">
            {failure.error.correction ? (
              backFailed ? (
                <p className="text-[13px] text-ink-secondary">
                  Your front photo is kept. Retake the back above, or{' '}
                  <button
                    type="button"
                    className="text-accent hover:underline"
                    onClick={() => estimate(true)}
                  >
                    estimate from the front only
                  </button>
                  .
                </p>
              ) : null
            ) : (
              <AttemptFailure
                error={failure.error}
                options={failure.options}
                stillRunning={failure.stillRunning}
                onResume={attempt.resume}
                onCheck={attempt.check}
                onSendAgain={attempt.sendAgain}
                extra={
                  backFailed ? (
                    <button type="button" className="btn-ghost h-8" onClick={() => estimate(true)}>
                      Estimate from the front only
                    </button>
                  ) : null
                }
              />
            )}
          </div>
        )}

        {graded && (
          <GradingResultView
            result={graded}
            market={market}
            marketLoading={marketLoading}
            onAddToVault={() => (vaultCard ? setVaultOpen(true) : setPicker('vault'))}
            savedToVault={savedIds.includes(graded.id) || isSavedToVault(graded.id)}
            onGradeAnother={another}
            onIdentifyCard={() => setPicker('identify')}
            onRetake={retake}
            onQueueChange={() => setQueue(loadSubmissionQueue())}
            onReview={review}
          />
        )}

        {report && !graded && (
          <>
            <WithheldReportView report={report} onRetake={retake} onReview={review} />
            <button type="button" className="btn-secondary" onClick={another}>
              Estimate another card
            </button>
          </>
        )}

        <SubmissionQueueList
          items={queue}
          onRemove={(id) => setQueue(removeFromSubmissionQueue(id))}
        />

        <GradingHistory
          history={history}
          selectedId={report?.id}
          onSelect={(entry) => void openHistory(entry)}
        />

        {!report && history.length === 0 && (
          <p className="text-meta text-ink-muted">
            Only want to know which card it is?{' '}
            <Link to="/scanner" className="text-accent hover:underline">
              Scan it instead
            </Link>
            .
          </p>
        )}
      </div>

      <CardSearchPickerModal
        isOpen={picker != null}
        onClose={() => setPicker(null)}
        initialQuery={confirmed?.name ?? draft.candidate?.name ?? ''}
        title={picker === 'vault' ? 'Which card is this?' : 'Choose the exact print'}
        description="Pick the print that matches your card: same set, number and language. Prices attach to this print only."
        onSelect={onPicked}
      />

      <AddToVaultModal
        card={vaultCard}
        isOpen={vaultOpen && vaultCard != null && !(report && isSavedToVault(report.id))}
        onClose={() => setVaultOpen(false)}
        onSuccess={() => {
          setVaultOpen(false);
          if (report) {
            markSavedToVault(report.id);
            setSavedIds((ids) => [...ids, report.id]);
          }
        }}
        game={pricedGame}
        initialCondition={decision ? vaultConditionFromDecision(decision) : undefined}
        initialNotes={decision?.sellerCopy}
        gradingResult={
          graded && decision ? { ...graded, suggestedCondition: decision.marketplace } : undefined
        }
      />
    </PageShell>
  );
};

function SubmissionQueueList({
  items,
  onRemove,
}: {
  items: SubmissionQueueItem[];
  onRemove: (id: string) => void;
}) {
  if (items.length === 0) return null;

  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-rule pb-2">
        <h2 className="text-h2 text-ink-primary">Submission queue</h2>
        <p className="text-meta text-ink-muted">
          {items.length} card{items.length === 1 ? '' : 's'}
        </p>
      </div>
      <ul className="space-y-2">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-3 rounded-md border border-border-subtle bg-surface-inset px-3 py-2"
          >
            {item.imageUrl ? (
              <img src={item.imageUrl} alt="" className="h-12 w-9 shrink-0 rounded object-cover" />
            ) : (
              <span className="block h-12 w-9 shrink-0 rounded bg-surface-hover" aria-hidden />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink-primary">{item.cardName}</p>
              <p className="text-sm text-ink-muted">
                {item.action === 'submit' ? 'Submit' : 'Consider'} · {item.psaRangeLabel}
                {item.expectedUpside != null
                  ? ` · ${formatCurrency(item.expectedUpside, { signed: true })}`
                  : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onRemove(item.id)}
              className="btn-ghost"
              aria-label={`Remove ${item.cardName} from queue`}
            >
              <X className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
