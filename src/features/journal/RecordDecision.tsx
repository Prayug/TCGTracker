import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { journal } from '@tcgtracker/shared';
import { MoneyField } from '../../components/exchange/Fields';
import { parseMoney } from '../../components/exchange/rangeMath';
import { useAuth } from '../../hooks/useAuth';
import { addJournalEntry } from '../../services/journalApi';
import { apiErrorMessage } from '../../services/replayApi';
import { cn } from '@/lib/utils';
import { ACTION_LABEL } from './journalModel';

/**
 * One step from research to the journal: what I did, why, and an optional
 * target. Saving freezes what the app says about the print right now, so the
 * entry can later be replayed against exactly that.
 */
export function RecordDecision({
  print,
  horizonDays = 30,
  said,
  className,
}: {
  print: journal.PrintRef;
  horizonDays?: number;
  said?: journal.SaidByApp;
  className?: string;
}) {
  const id = useId();
  const { isAuthenticated, openAuthModal } = useAuth();
  const [action, setAction] = useState<journal.JournalAction>('watched');
  const [reason, setReason] = useState('');
  const [target, setTarget] = useState('');
  const [paid, setPaid] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<journal.JournalEntry | null>(null);

  const targetCents = target.trim() === '' ? null : parseMoney(target);
  const paidCents = paid.trim() === '' || action !== 'bought' ? null : parseMoney(paid);
  const targetInvalid = target.trim() !== '' && targetCents == null;
  const paidInvalid = action === 'bought' && paid.trim() !== '' && paidCents == null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isAuthenticated) {
      openAuthModal('login');
      return;
    }
    if (targetInvalid || paidInvalid) return;
    setBusy(true);
    setError(null);
    try {
      const entry = await addJournalEntry({
        action,
        print,
        reason: reason.trim(),
        targetCents,
        paidCents,
        horizonDays,
        said,
      });
      setSaved(entry);
      setReason('');
      setTarget('');
      setPaid('');
    } catch (err) {
      setError(apiErrorMessage(err, 'The entry was not saved.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={cn('min-w-0', className)} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-[17px] font-medium text-ink-primary">
        Record a decision
      </h2>
      <p className="mt-1 max-w-[60ch] text-meta text-ink-secondary">
        Saving freezes what the app says about this print today, so you can replay it later against
        what happened.
      </p>
      <fieldset className="mt-3">
        <legend className="text-meta text-ink-secondary">What I did</legend>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {journal.JOURNAL_ACTIONS.map((value) => (
            <label
              key={value}
              className={cn(
                'flex min-h-[44px] cursor-pointer items-center border px-3 text-[13.5px]',
                'focus-within:outline focus-within:outline-2 focus-within:outline-[var(--focus-ring)]',
                action === value
                  ? 'border-ink-primary bg-surface-selected text-ink-primary'
                  : 'border-border text-ink-secondary hover:bg-surface-hover'
              )}
            >
              <input
                type="radio"
                name={`${id}-action`}
                value={value}
                checked={action === value}
                onChange={() => setAction(value)}
                className="sr-only"
              />
              {ACTION_LABEL[value]}
            </label>
          ))}
        </div>
      </fieldset>
      <label htmlFor={`${id}-reason`} className="mt-3 block text-meta text-ink-secondary">
        Why
      </label>
      <textarea
        id={`${id}-reason`}
        className="input mt-1 min-h-[72px] w-full text-[14px]"
        maxLength={1000}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="Price under the last three sales; centring looked good"
      />
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <MoneyField
          label="Target price (optional)"
          value={target}
          onChange={setTarget}
          invalid={targetInvalid}
          hint={targetInvalid ? 'Enter an amount like 42.50' : undefined}
        />
        {action === 'bought' ? (
          <MoneyField
            label="What I paid (optional)"
            value={paid}
            onChange={setPaid}
            invalid={paidInvalid}
            hint={paidInvalid ? 'Enter an amount like 42.50' : undefined}
          />
        ) : null}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-primary h-11" disabled={busy} aria-busy={busy}>
          {!isAuthenticated ? 'Sign in to save' : busy ? 'Saving' : 'Save to journal'}
        </button>
        <p aria-live="polite" className="text-[13px] text-ink-secondary">
          {saved ? (
            <>
              Saved as {ACTION_LABEL[saved.action].toLowerCase()}.{' '}
              <Link to="/journal" className="text-accent underline-offset-2 hover:underline">
                Open the journal
              </Link>
            </>
          ) : null}
        </p>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-[13px] text-loss">
          {error}
        </p>
      ) : null}
    </form>
  );
}
