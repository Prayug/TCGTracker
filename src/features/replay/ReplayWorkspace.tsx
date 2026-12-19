import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { journal } from '@tcgtracker/shared';
import { ErrorState, LoadingRows } from '../../components/exchange/States';
import {
  apiErrorMessage,
  fetchAsOf,
  fetchFrozenRecord,
  isCancelled,
  revealOutcomeForDay,
  revealOutcomeForRecord,
  type FrozenRecordResponse,
} from '../../services/replayApi';
import { RecordDecision } from '../journal/RecordDecision';
import { cn } from '@/lib/utils';
import { AsOfPanel } from './AsOfPanel';
import { DateScrubber } from './DateScrubber';
import { MadeAtTheTime } from './MadeAtTheTime';
import { OutcomePanel } from './OutcomePanel';
import { instantLabel, longDate, mediumDate, samePrint, scrubRange } from './replayModel';

type Load<T> =
  | { status: 'idle' }
  | { status: 'loading'; stale: T | null }
  | { status: 'error'; message: string; stale: T | null }
  | { status: 'ready'; data: T };

/** Waits for the scrubber to rest before asking the server about a day. */
export const SETTLE_MS = 250;

/** A rebuilt view may stand in while the next day loads only for the same print and horizon. */
function sameQuestion(
  data: journal.ReplayResponse,
  print: journal.PrintRef,
  horizonDays: number
): boolean {
  const view = data.reconstruction.view;
  return (
    view.print.game === print.game &&
    view.print.cardId === print.cardId &&
    (view.print.finish ?? null) === (print.finish ?? null) &&
    view.horizonDays === horizonDays
  );
}

function HorizonPicker({
  value,
  onChange,
  name,
}: {
  value: journal.ReplayHorizon;
  onChange: (h: journal.ReplayHorizon) => void;
  name: string;
}) {
  return (
    <fieldset className="mt-4">
      <legend className="text-meta text-ink-secondary">Judge it after</legend>
      <div className="mt-1 flex gap-1.5">
        {journal.REPLAY_HORIZONS.map((h) => (
          <label
            key={h}
            className={cn(
              'flex min-h-[44px] min-w-[4.5rem] cursor-pointer items-center justify-center border px-3 font-mono text-[13px] tabular-nums',
              'focus-within:outline focus-within:outline-2 focus-within:outline-[var(--focus-ring)]',
              value === h
                ? 'border-ink-primary bg-surface-selected text-ink-primary'
                : 'border-border text-ink-secondary hover:bg-surface-hover'
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === h}
              onChange={() => onChange(h)}
            />
            {h} days
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The replay itself, for one print: a date scrubber, what was knowable on the
 * chosen day (rebuilt today, with anything recorded at the time kept apart and
 * every gap shown), the outcome behind a reveal, and a one-step journal entry.
 * The caller owns the address (URL or local state); the scrubber reports a
 * day once it has rested for SETTLE_MS.
 */
export function ReplayWorkspace({
  print,
  date,
  today,
  horizonDays,
  recordId,
  onDateChange,
  onHorizonChange,
  onOpenRecord,
  header,
  footer,
  embedded = false,
}: {
  print: journal.PrintRef;
  date: string;
  /** The market day today, from the caller's clock. */
  today: string;
  horizonDays: journal.ReplayHorizon;
  recordId: string | null;
  onDateChange: (day: string) => void;
  onHorizonChange: (h: journal.ReplayHorizon) => void;
  onOpenRecord: (ref: journal.FrozenRecordRef) => void;
  /** Above the scrubber: the card, on a page of its own. */
  header?: ReactNode;
  /** Under the scrubber. */
  footer?: ReactNode;
  /**
   * Inside another page's column (card research): the two columns wait for a
   * wider screen, because that column is only about 500 px wide at 1024.
   */
  embedded?: boolean;
}) {
  const range = useMemo(() => scrubRange(today, date), [today, date]);

  // The scrubber moves freely; the server is asked once it settles.
  const [day, setDay] = useState(date);
  useEffect(() => setDay(date), [date]);
  useEffect(() => {
    if (day === date) return undefined;
    const timer = setTimeout(() => onDateChange(day), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [day, date, onDateChange]);

  const [asOf, setAsOf] = useState<Load<journal.ReplayResponse>>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    // Another print's view never stands in under this one, not even dimmed.
    setAsOf((prev) => {
      const kept = prev.status === 'ready' ? prev.data : prev.status === 'idle' ? null : prev.stale;
      return {
        status: 'loading',
        stale: kept && sameQuestion(kept, print, horizonDays) ? kept : null,
      };
    });
    fetchAsOf({ print, date, horizonDays }, ctl.signal).then(
      (data) => setAsOf({ status: 'ready', data }),
      (error: unknown) => {
        if (ctl.signal.aborted || isCancelled(error)) return;
        setAsOf((prev) => ({
          status: 'error',
          message: apiErrorMessage(error, 'What was knowable on this day could not be rebuilt.'),
          stale: prev.status === 'loading' ? prev.stale : null,
        }));
      }
    );
    return () => ctl.abort();
  }, [print, date, horizonDays, attempt]);

  const [record, setRecord] = useState<Load<FrozenRecordResponse>>({ status: 'idle' });
  useEffect(() => {
    if (!recordId) {
      setRecord({ status: 'idle' });
      return undefined;
    }
    const ctl = new AbortController();
    setRecord({ status: 'loading', stale: null });
    fetchFrozenRecord(recordId, ctl.signal).then(
      (data) => setRecord({ status: 'ready', data }),
      (error: unknown) => {
        if (ctl.signal.aborted || isCancelled(error)) return;
        setRecord({
          status: 'error',
          message: apiErrorMessage(error, 'The recorded view could not be read.'),
          stale: null,
        });
      }
    );
    return () => ctl.abort();
  }, [recordId]);

  const current = asOf.status === 'ready' ? asOf.data : asOf.status === 'idle' ? null : asOf.stale;
  const view = current?.reconstruction.view ?? null;
  // What was said at the time and what happened next belong to one day: while
  // another day loads, they wait for it instead of showing the last day's.
  const answered =
    asOf.status === 'ready' && view != null && view.asOfDay === date ? current : null;
  // A record about another print (a hand-edited address, a finish switched in
  // research) is not shown, and its outcome is never revealed here.
  const frozen =
    record.status === 'ready' && samePrint(record.data.record.print, print) ? record.data : null;
  const recordOnDay = frozen != null && frozen.record.asOfDay === date;

  const revealDay = useCallback(
    (signal: AbortSignal) => revealOutcomeForDay({ print, date, horizonDays }, signal),
    [print, date, horizonDays]
  );
  const revealRecord = useCallback(
    (signal: AbortSignal) => revealOutcomeForRecord(recordId ?? '', signal),
    [recordId]
  );

  return (
    <div
      className={
        embedded
          ? 'grid min-w-0 gap-x-10 gap-y-6 xl:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)]'
          : 'grid min-w-0 gap-x-10 gap-y-6 lg:grid-cols-[minmax(18rem,22rem)_minmax(0,1fr)]'
      }
    >
      <div
        className={
          embedded
            ? 'min-w-0 xl:sticky xl:top-28 xl:self-start'
            : 'min-w-0 lg:sticky lg:top-28 lg:self-start'
        }
      >
        {header}
        <DateScrubber
          className={header ? 'mt-5' : undefined}
          value={day}
          range={range}
          onChange={setDay}
          label="What was knowable on"
        />
        <HorizonPicker
          value={horizonDays}
          onChange={onHorizonChange}
          name={`replay-horizon-${print.cardId}`}
        />
        {footer}
      </div>

      <div className="min-w-0 space-y-8" aria-busy={asOf.status === 'loading'}>
        <div>
          {/* On a phone the scrubber right above already carries the date. */}
          <p
            className={
              embedded
                ? 'hidden font-serif text-[26px] leading-tight text-ink-primary xl:block'
                : 'hidden font-serif text-[26px] leading-tight text-ink-primary lg:block'
            }
          >
            {longDate(date)}
          </p>
          <p aria-live="polite" className="mt-1 text-meta text-ink-muted">
            {asOf.status === 'loading'
              ? `Rebuilding ${mediumDate(date)}`
              : day !== date
                ? `Release to see ${mediumDate(day)}`
                : ''}
          </p>
        </div>

        {record.status === 'error' ? (
          <ErrorState title="The recorded view did not load">{record.message}</ErrorState>
        ) : null}
        {frozen ? (
          <section aria-label="What the app told you at the time" className="space-y-2">
            <h3 className="text-[17px] font-medium text-ink-primary">
              What the app told you on {mediumDate(frozen.record.asOfDay)}
            </h3>
            <p className="text-meta text-ink-secondary">
              {frozen.integrity.intact
                ? 'The stored bytes match their fingerprint.'
                : 'The stored bytes no longer match their fingerprint.'}{' '}
              {frozen.integrity.dataRevisedSince
                ? 'The price rows behind it have been corrected since; the record keeps what was said.'
                : frozen.integrity.dataRevisedSince === false
                  ? 'The price rows behind it are unchanged.'
                  : ''}
            </p>
            {recordOnDay ? (
              <AsOfPanel
                view={frozen.record.payload.view}
                said={frozen.record.payload.said}
                provenance={{
                  kind: 'recorded',
                  createdAt: frozen.record.createdAt,
                  source: frozen.record.source,
                }}
              />
            ) : (
              <p className="text-[13.5px] text-ink-secondary">
                Recorded {instantLabel(frozen.record.createdAt)} about{' '}
                {mediumDate(frozen.record.asOfDay)}.{' '}
                <button
                  type="button"
                  className="min-h-[44px] text-accent underline-offset-2 hover:underline"
                  onClick={() => onDateChange(frozen.record.asOfDay)}
                >
                  Go back to that day
                </button>
              </p>
            )}
          </section>
        ) : null}

        {asOf.status === 'error' ? (
          <ErrorState onRetry={() => setAttempt((n) => n + 1)}>
            {asOf.message}
            {asOf.stale
              ? ` Still showing ${mediumDate(asOf.stale.reconstruction.view.asOfDay)}.`
              : ''}
          </ErrorState>
        ) : null}

        {view && current ? (
          <section aria-label="What was knowable" className="space-y-2">
            <h3 className="text-[17px] font-medium text-ink-primary">
              {recordOnDay ? 'Rebuilt today for the same day' : 'What was knowable'}
            </h3>
            <AsOfPanel
              view={view}
              provenance={{ kind: 'reconstructed', computedAt: current.reconstruction.computedAt }}
              className={cn(asOf.status === 'loading' && 'opacity-60')}
            />
          </section>
        ) : asOf.status === 'loading' ? (
          <LoadingRows rows={6} />
        ) : null}

        {answered ? (
          <MadeAtTheTime
            items={answered.madeAtTheTime}
            day={date}
            selectedRecordId={recordOnDay ? recordId : null}
            onOpenRecord={onOpenRecord}
          />
        ) : null}

        {answered ? (
          <OutcomePanel
            resetKey={`${recordOnDay ? recordId : 'day'}|${print.game}|${print.cardId}|${print.finish ?? ''}|${date}|${horizonDays}`}
            maturesOn={answered.outcome.maturesOn}
            mature={answered.outcome.mature}
            reveal={recordOnDay ? revealRecord : revealDay}
          />
        ) : null}

        <div className="border-t border-rule pt-4">
          <RecordDecision print={print} horizonDays={horizonDays} />
        </div>
      </div>
    </div>
  );
}
