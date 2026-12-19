import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { useToast } from '../../../components/common/Toast';
import { useGame } from '../../../contexts/GameContext';
import type { IdentifyCandidate } from '../../../services/cardScannerApi';
import {
  getGradingHistory,
  getGradingReport,
  gradeCard,
  recoverGrade,
  resumeGrade,
  ReviewInput,
  saveGradingReview,
} from '../../../services/gradingService';
import {
  GradingHistoryEntry,
  GradingReport,
  hasOverallEstimate,
  NOT_A_CERTIFICATION,
} from '../../../types/grading';
import { PokemonCard } from '../../../types/pokemon';
import { formatCurrency } from '../../../utils/cardDisplay';
import { getCardQuote } from '../../../utils/cardPrice';
import { compressImage } from '../../../utils/imageCompress';
import { AttemptFailure } from '../../capture/components/AttemptFailure';
import { CaptureTask } from '../../capture/components/CaptureTask';
import { PrintingChoice } from '../../capture/components/PrintingChoice';
import { ReadinessNotice } from '../../capture/components/ReadinessNotice';
import { capabilityLines, describeReadiness } from '../../capture/readiness';
import { useCaptureDraft } from '../../capture/useCaptureDraft';
import { useReadiness } from '../../capture/useReadiness';
import { useVisionAttempt } from '../../capture/useVisionAttempt';
import { candidateLine } from '../../scanner/confidence';
import { AddToVaultModal } from '../../vault/components/AddToVaultModal';
import { buildGradeDecision, vaultConditionFromDecision } from '../gradingDecision';
import { useConfirmedPrintMarket } from '../useConfirmedPrintMarket';
import {
  compareReturned,
  loadSubmissionQueue,
  PSA_RETURNED_GRADES,
  recordReturnedGrade,
  removeFromSubmissionQueue,
  SubmissionQueueItem,
} from '../submissionQueue';
import { isSavedToVault, markSavedToVault as markSaved } from '../savedCopies';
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
  const { draft, persisted, setPhoto, swapSides, setCandidate, markSavedToVault, reset } =
    useCaptureDraft(game);

  const [report, setReport] = useState<GradingReport | null>(null);
  const [history, setHistory] = useState<GradingHistoryEntry[]>([]);
  const [queue, setQueue] = useState<SubmissionQueueItem[]>(() => loadSubmissionQueue());
  const [picker, setPicker] = useState<null | 'identify' | 'vault'>(null);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const omitBack = useRef(false);
  /** The estimate made from the photos in the capture draft (not one reopened from history). */
  const draftReportId = useRef<string | null>(null);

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
      draftReportId.current = next.id;
      setReport(next);
      // These photos already became a vault lot (from the scanner): the estimate
      // made from them is the same copy, so it is not offered for saving again.
      if (draft.savedToVault != null) {
        markSaved(next.id);
        setSavedIds((ids) => [...ids, next.id]);
      }
      void refreshHistory();
    },
  });
  const resetAttempt = attempt.reset;

  // A price is looked up only for a print the collector confirmed.
  const pricedId = report?.cardConfirmed && report.cardId ? report.cardId : null;
  const pricedGame = report?.game ?? game;
  const pricedName = report?.cardName ?? '';
  // The finish picked on the scanner applies to the estimate made from the same
  // photos and print; a report reopened from history reads the default finish.
  const pricedFinish =
    report && report.id === draftReportId.current && draft.candidate?.cardId === report.cardId
      ? draft.finish
      : null;

  const {
    card: exactCard,
    printings,
    market,
    loading: marketLoading,
  } = useConfirmedPrintMarket(pricedId, pricedGame, pricedName, pricedFinish);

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
  // The vault client takes either game's record; One Piece carries no finish key.
  const printChoiceNode =
    printings && pricedId ? (
      <PrintingChoice
        requestedId={pricedId}
        candidates={printings}
        onChoose={(choice) =>
          review({ kind: 'identity', cardId: choice.catalogId, cardName: choice.cardName })
        }
      />
    ) : undefined;
  const vaultCard = exactCard as PokemonCard | null;
  const vaultQuote = exactCard
    ? getCardQuote(exactCard, pricedGame === 'pokemon' ? pricedFinish : null)
    : null;
  const vaultFinish = exactCard && pricedGame === 'pokemon' ? (vaultQuote?.finish ?? null) : null;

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
                  className="btn-primary h-11 sm:h-9"
                  disabled={!draft.front || !view.canSend || running}
                  onClick={() => estimate(false)}
                >
                  {draft.back || !draft.front ? 'Get the estimate' : 'Estimate from the front only'}
                </button>
                {(draft.front || draft.back) && (
                  <button
                    type="button"
                    className="btn-ghost h-11 sm:h-9"
                    onClick={another}
                    disabled={running}
                  >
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
                    <button
                      type="button"
                      className="btn-ghost h-11 sm:h-8"
                      onClick={() => estimate(true)}
                    >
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
            printChoice={printChoiceNode}
          />
        )}

        {report && !graded && (
          <>
            <WithheldReportView report={report} onRetake={retake} onReview={review} />
            <button type="button" className="btn-secondary h-11 sm:h-9" onClick={another}>
              Estimate another card
            </button>
          </>
        )}

        <SubmissionQueueList
          items={queue}
          onRemove={(id) => setQueue(removeFromSubmissionQueue(id))}
          onReturned={(id, grade, cert) => setQueue(recordReturnedGrade(id, grade, cert))}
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
        showPrices={false}
        onSelect={onPicked}
      />

      <AddToVaultModal
        card={vaultCard}
        isOpen={vaultOpen && vaultCard != null && !(report && isSavedToVault(report.id))}
        onClose={() => setVaultOpen(false)}
        onSuccess={() => {
          setVaultOpen(false);
          if (report) {
            markSaved(report.id);
            setSavedIds((ids) => [...ids, report.id]);
            // Back on the scanner, the same photos read as saved too.
            if (report.cardId && report.id === draftReportId.current) {
              markSavedToVault(report.cardId);
            }
          }
        }}
        game={pricedGame}
        finish={vaultFinish}
        marketReferenceCents={vaultQuote ? vaultQuote.cents : undefined}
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
  onReturned,
}: {
  items: SubmissionQueueItem[];
  onRemove: (id: string) => void;
  onReturned: (id: string, grade: number, cert: string | null) => void;
}) {
  const [recording, setRecording] = useState<string | null>(null);
  if (items.length === 0) return null;

  return (
    <section aria-labelledby="submission-queue-heading">
      <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-rule pb-2">
        <h2 id="submission-queue-heading" className="text-h2 text-ink-primary">
          Submission queue
        </h2>
        <p className="text-meta text-ink-muted">
          {items.length} card{items.length === 1 ? '' : 's'}
        </p>
      </div>
      <ul className="divide-y divide-rule">
        {items.map((item) => (
          <li key={item.id} className="py-2.5" data-queue-item={item.gradingId}>
            <div className="flex items-center gap-3">
              {item.imageUrl ? (
                <img
                  src={item.imageUrl}
                  alt=""
                  className="h-12 w-9 shrink-0 rounded-sm object-cover"
                />
              ) : (
                <span className="block h-12 w-9 shrink-0 rounded-sm bg-surface-hover" aria-hidden />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-display text-[16px] text-ink-primary">
                  {item.cardName}
                </p>
                <p className="text-meta text-ink-muted">
                  {item.action === 'submit' ? 'Submit' : 'Consider'} · photo estimate{' '}
                  <span className="font-mono tabular-nums">{item.psaRangeLabel}</span>
                  {item.expectedUpside != null
                    ? ` · ${formatCurrency(item.expectedUpside, { signed: true })}`
                    : ''}
                </p>
                <ReturnedLine item={item} />
              </div>
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                className="btn-ghost h-11 w-11 shrink-0 justify-center p-0 sm:h-9 sm:w-9"
                aria-label={`Remove ${item.cardName} from queue`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {!item.returned && recording !== item.id ? (
              <button
                type="button"
                className="mt-1 min-h-[44px] pl-12 text-[13px] text-accent hover:underline sm:min-h-0"
                onClick={() => setRecording(item.id)}
              >
                Record the grade it came back with
              </button>
            ) : null}
            {recording === item.id ? (
              <ReturnedForm
                cardName={item.cardName}
                onCancel={() => setRecording(null)}
                onSave={(grade, cert) => {
                  onReturned(item.id, grade, cert);
                  setRecording(null);
                }}
              />
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

const RETURNED_GRADES: readonly number[] = PSA_RETURNED_GRADES;

function ReturnedLine({ item }: { item: SubmissionQueueItem }) {
  const result = compareReturned(item);
  if (!result) return null;
  const verdict =
    result.status === 'inside'
      ? 'inside the photo estimate'
      : result.status === 'no-prediction'
        ? 'no photo estimate was frozen for this card'
        : `${result.by} grade${result.by === 1 ? '' : 's'} ${result.status} the photo estimate`;
  return (
    <p className="text-[13px] text-ink-secondary" data-returned={result.status}>
      Came back <span className="font-mono tabular-nums text-ink-primary">PSA {result.grade}</span>
      {item.returned?.cert ? ` · cert ${item.returned.cert}` : ''} · {verdict}
    </p>
  );
}

function ReturnedForm({
  cardName,
  onSave,
  onCancel,
}: {
  cardName: string;
  onSave: (grade: number, cert: string | null) => void;
  onCancel: () => void;
}) {
  const [grade, setGrade] = useState('');
  const [cert, setCert] = useState('');
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-2 sm:pl-12"
      aria-label={`Returned grade for ${cardName}`}
      onSubmit={(e) => {
        e.preventDefault();
        const value = Number(grade);
        if (grade && RETURNED_GRADES.includes(value)) onSave(value, cert.trim() || null);
      }}
    >
      <label className="block text-meta text-ink-secondary">
        PSA grade
        <select
          className="input mt-1 block h-11 w-28 sm:h-9"
          value={grade}
          onChange={(e) => setGrade(e.target.value)}
          required
        >
          <option value="">Choose</option>
          {RETURNED_GRADES.map((g) => (
            <option key={g} value={g}>
              PSA {g}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-meta text-ink-secondary">
        Cert number (optional)
        <input
          className="input mt-1 block h-11 w-40 font-mono sm:h-9"
          inputMode="numeric"
          autoComplete="off"
          value={cert}
          onChange={(e) => setCert(e.target.value)}
        />
      </label>
      <button type="submit" className="btn-primary h-11 sm:h-9" disabled={!grade}>
        Save
      </button>
      <button type="button" className="btn-ghost h-11 sm:h-9" onClick={onCancel}>
        Cancel
      </button>
      <p className="basis-full text-meta text-ink-muted">
        Saved beside the estimate made before you sent it, which stays as it was.
      </p>
    </form>
  );
}
