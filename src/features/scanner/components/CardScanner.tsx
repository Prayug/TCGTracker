import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { useGame } from '../../../contexts/GameContext';
import {
  Identification,
  IdentifyCandidate,
  identifyCard,
  IdentifyHints,
  recoverIdentify,
  resumeIdentify,
} from '../../../services/cardScannerApi';
import { AttemptFailure } from '../../capture/components/AttemptFailure';
import { CaptureTask } from '../../capture/components/CaptureTask';
import { ReadinessNotice } from '../../capture/components/ReadinessNotice';
import { capabilityLines, describeReadiness } from '../../capture/readiness';
import { useCaptureDraft } from '../../capture/useCaptureDraft';
import { useReadiness } from '../../capture/useReadiness';
import { useVisionAttempt } from '../../capture/useVisionAttempt';
import { candidateLine, matchStrength } from '../confidence';
import { ConfirmedPrint } from './ScanResultActions';
import { ReadingSweep } from './ScanVisuals';

const GAME_LABEL = { pokemon: 'Pokémon', onepiece: 'One Piece' } as const;

/**
 * Scan a card: photograph it, pick the print it is, then act on it. The same
 * photos carry over to a condition estimate. No price is shown for a print
 * until the collector has confirmed it.
 */
export const CardScanner: React.FC = () => {
  const { game } = useGame();
  const navigate = useNavigate();
  const { result: readiness, checking, refresh } = useReadiness();
  const view = useMemo(() => describeReadiness(readiness, 'identify', game), [readiness, game]);
  const {
    draft,
    persisted,
    setPhoto,
    swapSides,
    setCandidate,
    setDestination,
    setFinish,
    markSavedToVault,
    reset,
  } = useCaptureDraft(game);

  const [hints, setHints] = useState<IdentifyHints>({});
  const [identification, setIdentification] = useState<Identification | null>(null);

  const cleanHints = useMemo(() => {
    const number = hints.number?.trim();
    const name = hints.name?.trim();
    return number || name
      ? { ...(number ? { number } : {}), ...(name ? { name } : {}) }
      : undefined;
  }, [hints]);

  const attempt = useVisionAttempt<Identification>({
    send: (operationId) =>
      identifyCard({
        operationId,
        game,
        // With no text reader the photo cannot be read; typed details carry the match.
        image: draft.front ?? undefined,
        hints: cleanHints,
        limit: 6,
      }),
    resume: (operationId) => resumeIdentify(operationId, game),
    recover: (operationId) => recoverIdentify(operationId, game),
    onDone: setIdentification,
  });
  const resetAttempt = attempt.reset;

  // New photos or a different game make the earlier answer about something else.
  useEffect(() => {
    setIdentification(null);
    resetAttempt();
  }, [draft.front, game, resetAttempt]);

  const canFind =
    attempt.state.phase !== 'running' &&
    ((view.canSend && Boolean(draft.front)) || (view.canLookUpTyped && Boolean(cleanHints)));
  const whyNot =
    !view.canSend && !view.canLookUpTyped
      ? view.level === 'unavailable'
        ? 'Finding a card from a photo is not available right now. Your photos are kept.'
        : null
      : !draft.front && !cleanHints
        ? 'Add the front of the card to find it.'
        : !view.canSend && !cleanHints
          ? 'Type the number or name printed on the card.'
          : null;

  const toGrading = useCallback(() => {
    setDestination('grading');
    navigate('/grading');
  }, [navigate, setDestination]);

  const startOver = () => {
    reset();
    setHints({});
    setIdentification(null);
    resetAttempt();
  };

  const failure = attempt.state.phase === 'failed' ? attempt.state : null;
  const confirmed = draft.confirmed && draft.candidate ? draft.candidate : null;

  return (
    <PageShell>
      <PageHeader
        title="Scan a card"
        meta={GAME_LABEL[game]}
        description="Photograph the front, and the back if you want a condition estimate too. Pick the print it matches, then add it to your vault or wishlist."
      />

      <div className="mt-5 max-w-3xl space-y-5">
        <ReadinessNotice
          view={view}
          checking={checking}
          onRefresh={refresh}
          capabilities={capabilityLines(readiness, game)}
        />

        {confirmed ? (
          <ConfirmedPrint
            candidate={confirmed}
            photo={draft.front}
            onChange={() => setCandidate(draft.candidate, false)}
            onResolve={(next) => setCandidate(next, true)}
            savedToVault={draft.savedToVault != null}
            onSaved={() => markSavedToVault(confirmed.cardId)}
            finish={draft.finish}
            onFinish={setFinish}
            onEstimate={toGrading}
            onScanAnother={startOver}
          />
        ) : (
          <>
            <CaptureTask
              purpose="scan"
              game={game}
              front={draft.front}
              back={draft.back}
              onPhoto={setPhoto}
              onSwap={swapSides}
              phoneCapture={view.phoneCapture}
              busy={attempt.state.phase === 'running'}
              correction={failure?.error.correction ?? null}
            >
              {!persisted && (
                <p className="mb-3 text-meta text-ink-muted">
                  These photos are too large to keep across a reload. They stay until you close or
                  reload this tab.
                </p>
              )}

              <details
                className="mb-3 text-[13px]"
                open={view.code === 'no_photo_reader' || Boolean(cleanHints)}
              >
                <summary className="cursor-pointer select-none text-ink-secondary hover:text-ink-primary">
                  Type the number or name instead
                </summary>
                <div className="mt-2 grid max-w-xl grid-cols-1 gap-2 sm:grid-cols-[10rem_1fr]">
                  <label className="block">
                    <span className="mb-1 block text-meta text-ink-muted">Collector number</span>
                    <input
                      className="input w-full"
                      inputMode="text"
                      autoComplete="off"
                      placeholder={game === 'onepiece' ? 'OP01-001' : '4/102'}
                      value={hints.number ?? ''}
                      onChange={(e) => setHints((h) => ({ ...h, number: e.target.value }))}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-meta text-ink-muted">Name on the card</span>
                    <input
                      className="input w-full"
                      autoComplete="off"
                      value={hints.name ?? ''}
                      onChange={(e) => setHints((h) => ({ ...h, name: e.target.value }))}
                    />
                  </label>
                </div>
              </details>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-primary h-11 sm:h-9"
                  disabled={!canFind}
                  onClick={attempt.start}
                >
                  Find this card
                </button>
                <button
                  type="button"
                  className="btn-secondary h-11 sm:h-9"
                  disabled={!draft.front}
                  onClick={toGrading}
                >
                  Estimate condition
                </button>
                {(draft.front || draft.back) && (
                  <button type="button" className="btn-ghost h-11 sm:h-9" onClick={startOver}>
                    Start over
                  </button>
                )}
              </div>
              {whyNot && <p className="mt-2 text-meta text-ink-muted">{whyNot}</p>}
            </CaptureTask>

            {attempt.state.phase === 'running' && (
              <ReadingSweep
                src={draft.front}
                text={
                  attempt.state.uploading
                    ? 'Reading the name, set and number'
                    : 'Checking with the server'
                }
              />
            )}

            {failure && !failure.error.correction && (
              <AttemptFailure
                error={failure.error}
                options={failure.options}
                stillRunning={failure.stillRunning}
                onResume={attempt.resume}
                onCheck={attempt.check}
                onSendAgain={attempt.sendAgain}
                extra={
                  <Link to="/browse" className="btn-ghost h-11 sm:h-8">
                    Look up by name
                  </Link>
                }
              />
            )}

            {identification && attempt.state.phase === 'done' && (
              <CandidateList
                identification={identification}
                selected={draft.candidate}
                onConfirm={(candidate) => setCandidate(candidate, true)}
              />
            )}
          </>
        )}
      </div>
    </PageShell>
  );
};

function CandidateList({
  identification,
  selected,
  onConfirm,
}: {
  identification: Identification;
  selected: IdentifyCandidate | null;
  onConfirm: (candidate: IdentifyCandidate) => void;
}) {
  if (identification.status === 'unknown') {
    return (
      <section data-identify="unknown" className="border-y border-rule py-4">
        <h2 className="text-h2 text-ink-primary">No print matched</h2>
        <p className="mt-1 max-w-[60ch] text-[13px] text-ink-secondary">
          {identification.reason ??
            'Nothing in the catalog matched this photo closely enough to suggest.'}{' '}
          Type the collector number above, or look the card up by name.
        </p>
        <Link to="/browse" className="btn-secondary mt-3">
          Look up a card by name
        </Link>
      </section>
    );
  }

  const several = identification.candidates.length > 1;
  return (
    <section data-identify={identification.status}>
      <div className="border-b border-rule pb-2">
        <h2 className="text-h2 text-ink-primary">
          {several ? 'Which print is it?' : 'Is this your card?'}
        </h2>
        <p className="mt-0.5 text-meta text-ink-muted">
          {several
            ? 'These share a name or number. Check the set and number against your card. Prices show once you confirm.'
            : 'Check the set and number against your card. Prices show once you confirm.'}
        </p>
      </div>
      <ul className="divide-y divide-rule">
        {identification.candidates.map((candidate) => {
          const strength = matchStrength(candidate.score);
          return (
            <li
              key={candidate.cardId}
              className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="text-[14px] font-medium text-ink-primary">{candidate.name}</p>
                <p className="text-[13px] text-ink-secondary">{candidateLine(candidate)}</p>
                <p className="mt-0.5 text-meta text-ink-muted">
                  {strength}
                  {candidate.evidence
                    .filter((e) => e.matched && e.detail)
                    .slice(0, 2)
                    .map((e) => ` · ${e.detail}`)
                    .join('')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onConfirm(candidate)}
                className={
                  selected?.cardId === candidate.cardId || !several
                    ? 'btn-primary'
                    : 'btn-secondary'
                }
              >
                This is my card
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-meta text-ink-muted">
        None of these?{' '}
        <Link to="/browse" className="text-accent hover:underline">
          Look it up by name
        </Link>
        .
      </p>
    </section>
  );
}
