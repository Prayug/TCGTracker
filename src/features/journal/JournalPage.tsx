import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { journal } from '@tcgtracker/shared';
import { PageShell } from '../../components/layout/PageShell';
import { EmptyState, ErrorState, LoadingRows } from '../../components/exchange/States';
import { money } from '../../components/exchange/rangeMath';
import { useAuth } from '../../hooks/useAuth';
import {
  deleteJournalEntry,
  fetchEntryReceipt,
  isScored,
  listJournal,
  type JournalList,
  type JournalRecordSummary,
} from '../../services/journalApi';
import { apiErrorMessage, isCancelled } from '../../services/replayApi';
import { cn } from '@/lib/utils';
import { ADVICE_STANCE, BROKEN_ASSUMPTION, mediumDate, replayPath } from '../replay/replayModel';
import {
  ACTION_LABEL,
  SORT_LABEL,
  actionWords,
  adviceWords,
  outcomeWords,
  receiptFileName,
  type ScoreWords,
} from './journalModel';
import { JournalExample } from './JournalExample';

const PAGE = 50;

type Load =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; list: JournalList };

function Score({ label, words }: { label: string; words: ScoreWords }) {
  return (
    <div className="min-w-0">
      <p className="text-meta text-ink-muted">{label}</p>
      <p
        className={cn(
          'text-[13.5px]',
          words.tone === 'right' && 'text-gain',
          words.tone === 'wrong' && 'text-loss',
          words.tone === 'none' && 'text-ink-secondary'
        )}
      >
        {words.tone === 'right' ? '✓ ' : words.tone === 'wrong' ? '✗ ' : ''}
        {words.verdict}
      </p>
      {words.detail ? <p className="text-meta text-ink-secondary">{words.detail}</p> : null}
    </div>
  );
}

function saveJson(name: string, data: unknown) {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function LedgerRow({
  entry,
  summary,
  onDeleted,
}: {
  entry: journal.JournalEntry | journal.ScoredJournalEntry;
  summary: JournalRecordSummary | undefined;
  onDeleted: (id: number) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const scored = isScored(entry) ? entry : null;
  const name = summary?.name ?? entry.print.cardId;
  const meta = [
    summary?.setName,
    summary?.number ? `#${summary.number}` : null,
    summary?.finishLabel,
  ]
    .filter(Boolean)
    .join(' · ');

  const saveReceipt = async () => {
    setNote(null);
    try {
      const receipt = await fetchEntryReceipt(entry.id);
      saveJson(receiptFileName(receipt), receipt);
      setNote('Receipt saved. It holds no account, cost or collection data.');
    } catch (error) {
      setNote(apiErrorMessage(error, 'The receipt could not be read.'));
    }
  };

  const remove = async () => {
    try {
      await deleteJournalEntry(entry.id);
      onDeleted(entry.id);
    } catch (error) {
      setConfirming(false);
      setNote(apiErrorMessage(error, 'The entry was not deleted.'));
    }
  };

  return (
    <li className="grid gap-x-6 gap-y-3 py-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <p className="font-mono text-[12.5px] tabular-nums text-ink-muted">
          {mediumDate(entry.decidedOn)} · {ACTION_LABEL[entry.action]}
        </p>
        <h3 className="mt-0.5 font-serif text-[18px] leading-snug text-ink-primary">{name}</h3>
        {meta ? <p className="text-meta text-ink-muted">{meta}</p> : null}
        {entry.reason ? (
          <p className="mt-1 text-[13.5px] text-ink-secondary">“{entry.reason}”</p>
        ) : null}
        <p className="mt-1 font-mono text-[12.5px] tabular-nums text-ink-secondary">
          {entry.paidCents != null ? `Paid ${money(entry.paidCents)}` : null}
          {entry.paidCents != null && entry.targetCents != null ? ' · ' : null}
          {entry.targetCents != null ? `Target ${money(entry.targetCents)}` : null}
        </p>
      </div>

      <div className="min-w-0 space-y-2">
        <div>
          <p className="text-meta text-ink-muted">The app said</p>
          <p className="text-[13.5px] text-ink-primary">
            {summary ? ADVICE_STANCE[summary.stance] : 'Not on file'}
            {summary?.label ? <span className="text-ink-secondary">: {summary.label}</span> : null}
            {summary?.quoteCents != null ? (
              <span className="ml-1 font-mono text-[12.5px] tabular-nums text-ink-secondary">
                at {money(summary.quoteCents)}
              </span>
            ) : null}
          </p>
          {summary && summary.warnings.length > 0 ? (
            <p className="text-meta text-ink-secondary">Warned: {summary.warnings.join('; ')}</p>
          ) : null}
        </div>
        {scored ? <Score label="The app's advice" words={adviceWords(scored.advice)} /> : null}
      </div>

      <div className="min-w-0 space-y-2">
        {scored ? (
          <>
            <Score label="My action" words={actionWords(scored.mine)} />
            <div>
              <p className="text-meta text-ink-muted">Outcome after {entry.horizonDays} days</p>
              <p className="font-mono text-[13px] tabular-nums text-ink-primary">
                {outcomeWords(scored.outcome)}
              </p>
              {scored.brokenAssumption && scored.brokenAssumption !== 'range_held' ? (
                <p className="text-meta text-ink-secondary">
                  {BROKEN_ASSUMPTION[scored.brokenAssumption]}
                </p>
              ) : null}
            </div>
          </>
        ) : (
          <p className="text-meta text-ink-muted">Not scored in this view.</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 md:col-span-3">
        <Link
          to={replayPath(entry.print, {
            date: entry.decidedOn,
            horizonDays: entry.horizonDays,
            recordId: entry.frozenRecordId,
          })}
          className="btn-secondary inline-flex h-11 items-center text-[13px]"
        >
          What would I have seen?
        </Link>
        <button type="button" className="btn-ghost h-11 text-[13px]" onClick={saveReceipt}>
          Save research receipt
        </button>
        {confirming ? (
          <>
            <button type="button" className="btn-ghost h-11 text-[13px] text-loss" onClick={remove}>
              Delete this entry
            </button>
            <button
              type="button"
              className="btn-ghost h-11 text-[13px]"
              onClick={() => setConfirming(false)}
            >
              Keep it
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn-ghost h-11 text-[13px]"
            onClick={() => setConfirming(true)}
          >
            Delete
          </button>
        )}
        {note ? (
          <p role="status" className="text-meta text-ink-secondary">
            {note}
          </p>
        ) : null}
      </div>
    </li>
  );
}

/** "The app's calls: 3 right and 1 wrong of 4 scored." */
function tally(list: JournalList): string | null {
  if (!list.scored) return null;
  let appRight = 0;
  let appWrong = 0;
  let mineRight = 0;
  let mineWrong = 0;
  for (const entry of list.entries) {
    if (!isScored(entry)) continue;
    if (entry.advice.state === 'scored') {
      if (entry.advice.verdict === 'right') appRight += 1;
      else appWrong += 1;
    }
    if (entry.mine.state === 'scored') {
      if (entry.mine.verdict === 'right') mineRight += 1;
      else mineWrong += 1;
    }
  }
  if (appRight + appWrong + mineRight + mineWrong === 0) {
    return 'No outcome has finished yet, so nothing is scored.';
  }
  return `The app's calls: ${appRight} right, ${appWrong} wrong. My actions: ${mineRight} right, ${mineWrong} wrong.`;
}

/**
 * The decision journal: every bought, passed, graded, traded or watched entry
 * beside what the app said at the time, with the app's advice and my action
 * scored apart.
 */
export function JournalPage() {
  const { user, isAuthenticated, isLoading, openAuthModal } = useAuth();
  // Keyed by account so a list read for one account is never shown to another.
  const accountId = user?.id ?? null;
  const [sort, setSort] = useState<journal.JournalSort>('recent');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    const ctl = new AbortController();
    setLoad({ status: 'loading' });
    listJournal({ sort, scores: true }, ctl.signal).then(
      (list) => setLoad({ status: 'ready', list }),
      (error: unknown) => {
        if (ctl.signal.aborted || isCancelled(error)) return;
        setLoad({ status: 'error', message: apiErrorMessage(error, 'The journal did not load.') });
      }
    );
    return () => ctl.abort();
  }, [isAuthenticated, accountId, sort, attempt]);

  const onDeleted = (id: number) =>
    setLoad((prev) => {
      if (prev.status !== 'ready') return prev;
      const entries = prev.list.entries.filter((e) => e.id !== id);
      return {
        ...prev,
        list: {
          ...prev.list,
          entries,
          total: Math.max(entries.length, prev.list.total - 1),
          failureTypes: prev.list.scored
            ? journal.failureTypes(entries.filter(isScored))
            : prev.list.failureTypes,
        },
      };
    });

  const list = load.status === 'ready' ? load.list : null;
  const summaryLine = list && list.entries.length > 0 ? tally(list) : null;

  return (
    <PageShell>
      <header className="max-w-[70ch]">
        <h1 className="font-serif text-[30px] leading-tight text-ink-primary">Decision journal</h1>
        <p className="mt-1 text-[14px] text-ink-secondary">
          What you did, why, and what the app said at that moment, frozen so it can be replayed
          against what happened next.
        </p>
        {summaryLine ? (
          <p className="mt-3 border-y border-rule py-2 text-[14px] text-ink-primary">
            {summaryLine}
          </p>
        ) : null}
      </header>

      {!isAuthenticated ? (
        isLoading ? (
          <LoadingRows rows={4} />
        ) : (
          <div className="grid gap-x-12 gap-y-6 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <EmptyState
              title="Sign in to keep a decision journal"
              action={
                <button type="button" className="btn-primary h-11" onClick={() => openAuthModal()}>
                  Sign in
                </button>
              }
            >
              Entries are private to your account. Each one keeps what the app said when you
              decided.
            </EmptyState>
            <JournalExample className="md:pt-6" />
          </div>
        )
      ) : (
        <section aria-labelledby="journal-ledger-title" className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="journal-ledger-title" className="text-[17px] font-medium text-ink-primary">
              Ledger
            </h2>
            <fieldset>
              <legend className="sr-only">Sort the ledger</legend>
              <div className="flex flex-wrap gap-1.5">
                {journal.JOURNAL_SORTS.map((value) => (
                  <label
                    key={value}
                    className={cn(
                      'flex min-h-[44px] cursor-pointer items-center border px-3 text-[13px]',
                      'focus-within:outline focus-within:outline-2 focus-within:outline-[var(--focus-ring)]',
                      sort === value
                        ? 'border-ink-primary bg-surface-selected text-ink-primary'
                        : 'border-border text-ink-secondary hover:bg-surface-hover'
                    )}
                  >
                    <input
                      type="radio"
                      name="journal-sort"
                      className="sr-only"
                      checked={sort === value}
                      onChange={() => {
                        setSort(value);
                        setLimit(PAGE);
                      }}
                    />
                    {SORT_LABEL[value]}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          {load.status === 'loading' ? <LoadingRows rows={5} /> : null}
          {load.status === 'error' ? (
            <ErrorState onRetry={() => setAttempt((n) => n + 1)}>{load.message}</ErrorState>
          ) : null}

          {list && list.entries.length === 0 ? (
            <EmptyState
              title="No decisions yet"
              action={
                <Link to="/browse" className="btn-primary inline-flex h-11 items-center">
                  Find a card
                </Link>
              }
            >
              Open any card, choose Market replay, and record what you bought, passed on, graded,
              traded or are watching. The app freezes what it said then, so you can later see
              whether its advice and your call held up.
            </EmptyState>
          ) : null}

          {list && sort === 'failure_types' && list.failureTypes.length > 0 ? (
            <table className="w-full max-w-xl text-left text-[13px]">
              <caption className="pb-1 text-left text-meta text-ink-secondary">
                What broke most often
              </caption>
              <thead>
                <tr className="text-meta text-ink-secondary">
                  <th scope="col" className="py-1 font-normal">
                    Assumption
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    Times
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    Total gap
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.failureTypes.map((f) => (
                  <tr key={f.code} className="border-t border-rule">
                    <td className="py-1.5">{BROKEN_ASSUMPTION[f.code]}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{f.count}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">
                      {money(f.totalGapCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {list && list.total > list.entries.length ? (
            <p className="text-meta text-ink-secondary" role="note">
              Showing your newest {list.entries.length.toLocaleString('en-US')} of{' '}
              {list.total.toLocaleString('en-US')} decisions. Sorting and the tallies above cover
              those {list.entries.length.toLocaleString('en-US')}.
            </p>
          ) : null}

          {list && list.entries.length > 0 ? (
            <>
              <ul className="divide-y divide-rule border-y border-rule" aria-label="Decisions">
                {list.entries.slice(0, limit).map((entry) => (
                  <LedgerRow
                    key={entry.id}
                    entry={entry}
                    summary={list.records[entry.frozenRecordId]}
                    onDeleted={onDeleted}
                  />
                ))}
              </ul>
              {list.entries.length > limit ? (
                <button
                  type="button"
                  className="btn-secondary h-11"
                  onClick={() => setLimit((n) => n + PAGE)}
                >
                  Show {Math.min(PAGE, list.entries.length - limit)} more of{' '}
                  {list.entries.length - limit}
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      )}
    </PageShell>
  );
}
