import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { MoneyField } from '../../components/exchange/Fields';
import { money, parseMoney } from '../../components/exchange/rangeMath';
import { useAuth } from '../../hooks/useAuth';
import { alertErrorMessage, type PriceAlert } from '../../services/alertService';
import { createCardAlert, type CardAlertTarget } from './createCardAlert';

type Side = 'below' | 'above';

/** 10% under (or over) the reference figure, rounded to whole dollars; empty when it is unknown. */
function suggestion(referenceCents: number | null | undefined, side: Side): string {
  if (referenceCents == null || referenceCents <= 0) return '';
  const cents = side === 'below' ? (referenceCents * 9) / 10 : (referenceCents * 11) / 10;
  const dollars = Math.max(1, Math.round(cents / 100));
  return String(dollars);
}

interface ControlProps {
  card: CardAlertTarget;
  /** The print's headline in cents from the shared quote, used only to prefill the line. */
  referenceCents?: number | null;
  className?: string;
}

/**
 * One step from a card to an alert: pick a side, check the price, set it.
 * The alert fires once when a fresh market price for this exact print crosses
 * the line, never on a refresh, a stale row or a copied-forward price.
 */
export function CardAlertControl(props: ControlProps) {
  const { isAuthenticated } = useAuth();
  if (!isAuthenticated) {
    return (
      <p className={cn('text-[13px] text-ink-secondary', props.className)}>
        <Link to="/settings" className="text-accent hover:underline">
          Sign in
        </Link>{' '}
        to set a price alert on this print. Alerts are checked after every price update and land in
        the bell.
      </p>
    );
  }
  // A different print (another card, game or finish) starts a fresh form, so a
  // line or a saved message never carries over, and a late answer for the
  // previous print lands on an unmounted form.
  const { card } = props;
  return <AlertForm key={`${card.game}:${card.id}:${card.finish ?? ''}`} {...props} />;
}

function AlertForm({ card, referenceCents, className }: ControlProps) {
  const groupId = useId();
  const [side, setSide] = useState<Side>('below');
  // Until the collector types, the line follows the quote, which often arrives after the form.
  const [typed, setTyped] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'saving' }
    | { kind: 'saved'; alert: PriceAlert; created: boolean; resumed: boolean }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });

  const text = typed ?? suggestion(referenceCents, side);
  const cents = parseMoney(text);
  const invalid = (typed != null || submitted) && (cents == null || cents <= 0);

  const choose = (next: Side) => {
    setSide(next);
    setState({ kind: 'idle' });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (cents == null || cents <= 0) return;
    setState({ kind: 'saving' });
    try {
      const { alert, created, resumed } = await createCardAlert(card, {
        kind: side,
        thresholdCents: cents,
      });
      setState({ kind: 'saved', alert, created, resumed });
    } catch (error) {
      setState({
        kind: 'error',
        message:
          alertErrorMessage(error) ??
          'The alert wasn’t saved. Check your connection and try again.',
      });
    }
  };

  const savedLead =
    state.kind !== 'saved'
      ? ''
      : state.created
        ? 'Alert set'
        : state.resumed
          ? 'You had paused this alert; it is on again'
          : 'You already had this alert';

  return (
    <form onSubmit={submit} className={cn('space-y-3', className)} noValidate>
      <div role="group" aria-labelledby={`${groupId}-l`} className="space-y-1">
        <p id={`${groupId}-l`} className="text-meta text-ink-secondary">
          Alert me when the price
        </p>
        <div className="inline-flex rounded-md border border-border-control p-0.5">
          {(['below', 'above'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={side === option}
              onClick={() => choose(option)}
              className={cn(
                'h-11 min-w-[6.5rem] rounded px-3 text-[13px] sm:h-9',
                side === option
                  ? 'bg-surface-selected font-medium text-ink-primary'
                  : 'text-ink-secondary hover:text-ink-primary'
              )}
            >
              {option === 'below' ? 'Falls to' : 'Rises to'}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <MoneyField
          label={side === 'below' ? 'At or under' : 'At or over'}
          value={text}
          onChange={(next) => {
            setTyped(next);
            setState({ kind: 'idle' });
          }}
          invalid={invalid}
          hint={invalid ? 'Enter a price above $0.00.' : undefined}
          className="w-40"
        />
        {/* Clears the field's label so the button sits level with the input. */}
        <button
          type="submit"
          className="btn-primary mt-[1.375rem] h-11 px-4 text-[13.5px]"
          disabled={state.kind === 'saving'}
        >
          {state.kind === 'saving' ? 'Setting…' : 'Set alert'}
        </button>
      </div>
      {referenceCents != null && referenceCents > 0 ? (
        <p className="text-meta text-ink-muted">
          Suggested from this print’s market price, {money(referenceCents)}.
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="min-h-[1.25rem] text-meta">
        {state.kind === 'saved' ? (
          <span className="text-ink-secondary">
            {savedLead}: {state.alert.description ?? 'price alert'}. It fires once when a market
            price read in the last three days crosses the line.
          </span>
        ) : state.kind === 'error' ? (
          <span className="text-loss">{state.message}</span>
        ) : null}
      </p>
    </form>
  );
}
