import { useEffect, useRef, useState } from 'react';
import type { journal } from '@tcgtracker/shared';
import { StepPriceChart, type ChartMarker } from '../../components/exchange/StepPriceChart';
import { ErrorState } from '../../components/exchange/States';
import { money } from '../../components/exchange/rangeMath';
import { apiErrorMessage, isCancelled } from '../../services/replayApi';
import {
  BROKEN_ASSUMPTION,
  CONTRIBUTION,
  MISSING_REASON,
  longDate,
  mediumDate,
  percentOfPpm,
} from './replayModel';
import { useRevealPath } from './useRevealPath';

type Phase =
  | { state: 'hidden' }
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'shown'; outcome: journal.OutcomeView };

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-rule py-2 last:border-b-0">
      <dt className="text-meta text-ink-secondary">{label}</dt>
      <dd
        className={
          strong
            ? 'font-mono text-[15px] font-medium tabular-nums text-ink-primary'
            : 'font-mono text-[13px] tabular-nums text-ink-primary'
        }
      >
        {value}
      </dd>
    </div>
  );
}

/** Signed money with a word, so the sign is never carried by colour alone. */
function signedWords(cents: number): string {
  if (cents > 0) return `${money(cents, { signed: true })} better`;
  if (cents < 0) return `${money(cents, { signed: true })} worse`;
  return '$0.00, the same';
}

/** The whole path's days and prices, so the axes stay still while it is revealed. */
function pathDomain(
  path: journal.ResolvedOutcome['path'],
  fromDay: string,
  toDay: string
): { from: string; to: string; min?: number; max?: number } {
  const prices = path.map((p) => p.cents / 100).filter((v) => Number.isFinite(v) && v > 0);
  return prices.length
    ? { from: fromDay, to: toDay, min: Math.min(...prices), max: Math.max(...prices) }
    : { from: fromDay, to: toDay };
}

function Resolved({ outcome }: { outcome: journal.ResolvedOutcome }) {
  const { path, result, alternative, explanation } = outcome;
  const reveal = useRevealPath(path.length, true);
  const visible = path.slice(0, Math.max(1, reveal.shown));
  const lastVisible = visible[visible.length - 1]?.day ?? outcome.asOfDay;
  const markers: ChartMarker[] = [{ date: outcome.asOfDay, label: 'Decision day' }];
  if (reveal.done && outcome.exitDay !== outcome.asOfDay && outcome.exitDay <= lastVisible) {
    markers.push({ date: outcome.exitDay, label: 'Exit mark' });
  }
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[13px] text-ink-secondary">
          Market marks from {mediumDate(outcome.asOfDay)} to {mediumDate(outcome.exitDay)}. A mark
          is a later price, not a sale that happened.
        </p>
        {!reveal.done ? (
          <button type="button" className="btn-ghost h-11 text-[13px]" onClick={reveal.skip}>
            Show it all now
          </button>
        ) : null}
      </div>
      <StepPriceChart
        title={`Observed market price after ${longDate(outcome.asOfDay)}`}
        series={[
          {
            key: 'path',
            label: 'Market price',
            color: 'var(--ink-primary)',
            points: visible.map((p) => ({ date: p.day, price: p.cents / 100 })),
          },
        ]}
        markers={markers}
        height={220}
        className="mt-2"
        emptyText="No later price was recorded."
        domain={pathDomain(path, outcome.asOfDay, outcome.exitDay)}
      />
      <p className="sr-only" aria-live="polite">
        {reveal.done ? `Path shown through ${longDate(outcome.exitDay)}.` : ''}
      </p>

      {reveal.done ? (
        <div
          className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-x-8 gap-y-5"
          data-testid="replay-result"
        >
          <section>
            <h3 className="text-[15px] font-medium text-ink-primary">Result after costs</h3>
            <dl className="mt-1">
              <Row
                label={`Bought ${mediumDate(outcome.asOfDay)}`}
                value={money(result.entryCents)}
              />
              <Row
                label="Postage to you"
                value={money(result.entryCents - result.cashCostCents, { signed: true })}
              />
              <Row
                label={`Marked ${mediumDate(outcome.exitDay)}`}
                value={money(result.exitCents)}
              />
              <Row
                label="Selling fees and postage"
                value={money(-result.feesCents, { signed: true })}
              />
              <Row
                label="Net result"
                strong
                value={`${money(result.netResultCents, { signed: true })} (${percentOfPpm(result.netReturnPpm)})`}
              />
            </dl>
          </section>
          <section>
            <h3 className="text-[15px] font-medium text-ink-primary">Compared with</h3>
            <dl className="mt-1">
              <Row
                label="Passing (keeping the cash)"
                value={signedWords(outcome.versusPassCents)}
              />
              <Row
                label={
                  alternative.peer
                    ? `${alternative.peer.name ?? alternative.peer.cardId}${alternative.peer.number ? ` #${alternative.peer.number}` : ''}`
                    : 'A matched alternative'
                }
                value={
                  alternative.versusCents != null
                    ? signedWords(alternative.versusCents)
                    : alternative.status === 'none'
                      ? 'No match'
                      : 'No later price'
                }
              />
            </dl>
            <p className="mt-2 text-meta text-ink-muted">{alternative.rule}</p>
          </section>
          <section className="md:col-span-2">
            <h3 className="text-[15px] font-medium text-ink-primary">
              {BROKEN_ASSUMPTION[explanation.broken.code]}
            </h3>
            <p className="mt-1 text-[13px] text-ink-secondary">{explanation.broken.label}</p>
            {explanation.contributions.length > 0 ? (
              <dl className="mt-2 max-w-md">
                {explanation.contributions.map((c) => (
                  <Row
                    key={c.code}
                    label={CONTRIBUTION[c.code]}
                    value={money(c.cents, { signed: true })}
                  />
                ))}
              </dl>
            ) : null}
          </section>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The future, kept out of view until asked for. Revealing fetches the outcome;
 * a finished one walks its observed path in, then shows the result after
 * costs, the comparisons and the assumption that broke. An unfinished one
 * says the day it finishes.
 */
export function OutcomePanel({
  maturesOn,
  mature,
  reveal,
  resetKey,
}: {
  maturesOn: string;
  mature: boolean;
  reveal: (signal: AbortSignal) => Promise<journal.OutcomeView>;
  /** Hides the outcome again whenever the question changes. */
  resetKey: string;
}) {
  const [phase, setPhase] = useState<Phase>({ state: 'hidden' });
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    setPhase({ state: 'hidden' });
    return () => controller.current?.abort();
  }, [resetKey]);

  const ask = () => {
    controller.current?.abort();
    const ctl = new AbortController();
    controller.current = ctl;
    setPhase({ state: 'loading' });
    reveal(ctl.signal).then(
      (outcome) => {
        if (!ctl.signal.aborted) setPhase({ state: 'shown', outcome });
      },
      (error: unknown) => {
        if (ctl.signal.aborted || isCancelled(error)) return;
        setPhase({
          state: 'error',
          message: apiErrorMessage(error, 'The outcome could not be read.'),
        });
      }
    );
  };

  return (
    <section aria-labelledby="replay-outcome-title" className="border-t-2 border-ink-primary pt-3">
      <h2 id="replay-outcome-title" className="text-[17px] font-medium text-ink-primary">
        What happened next
      </h2>
      {phase.state === 'hidden' || phase.state === 'loading' ? (
        <div className="mt-2">
          <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
            {mature
              ? `Hidden so you can judge the day on what was knowable. The outcome finished on ${mediumDate(maturesOn)}.`
              : `Hidden, and not finished yet: this outcome matures on ${longDate(maturesOn)}.`}
          </p>
          <button
            type="button"
            className="btn-primary mt-3 h-11"
            onClick={ask}
            disabled={phase.state === 'loading'}
            aria-busy={phase.state === 'loading'}
          >
            {phase.state === 'loading' ? 'Reading the outcome' : 'Reveal what happened'}
          </button>
        </div>
      ) : null}
      {phase.state === 'error' ? (
        <ErrorState className="mt-3" onRetry={ask}>
          {phase.message}
        </ErrorState>
      ) : null}
      {phase.state === 'shown' ? <Shown outcome={phase.outcome} /> : null}
    </section>
  );
}

function Shown({ outcome }: { outcome: journal.OutcomeView }) {
  switch (outcome.status) {
    case 'resolved':
      return <Resolved outcome={outcome} />;
    case 'immature':
      return (
        <p className="mt-2 text-[13.5px] text-ink-primary" role="status">
          Not finished yet. This outcome matures on {longDate(outcome.maturesOn)}, in{' '}
          {outcome.daysUntilMature} {outcome.daysUntilMature === 1 ? 'day' : 'days'}. There is no
          result to show before then.
        </p>
      );
    case 'missing':
      return (
        <p className="mt-2 text-[13.5px] text-ink-primary" role="status">
          Finished on {mediumDate(outcome.maturesOn)} without a result.{' '}
          {MISSING_REASON[outcome.reason]}
        </p>
      );
    default:
      return (
        <p className="mt-2 text-[13.5px] text-ink-secondary" role="status">
          The outcome is still hidden.
        </p>
      );
  }
}
