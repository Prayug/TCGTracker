import React, { useState } from 'react';
import { Lock, Unlock } from 'lucide-react';
import { Artwork } from '../../../components/exchange/Artwork';
import { cn } from '@/lib/utils';
import { usePlannerSession } from '../planner/session';
import { formatCents, formatDay } from '../planner/subtotals';
import { featuredShare, namesList } from '../planner/theme';
import type { PlannedPocket, PlannerPlan } from '../planner/types';

interface BinderPlanReviewProps {
  plan: PlannerPlan;
  onSave: (name: string) => Promise<void>;
  saving: boolean;
}

const columnsFor = (pockets: number) => (pockets === 4 ? 'grid-cols-2' : 'grid-cols-3');
const differ = (a: PlannerPlan, b: PlannerPlan) =>
  a.pockets.filter((p, i) => p.cardId !== b.pockets[i]?.cardId).length;
const two = (n: number) => String(n + 1).padStart(2, '0');

/**
 * The planned page as it would sit in the binder: owned copies, prints to
 * buy and open pockets told apart, each subtotal recomputed from the
 * pockets, and the price basis and day it was planned at.
 */
export const BinderPlanReview: React.FC<BinderPlanReviewProps> = ({ plan, onSave, saving }) => {
  const session = usePlannerSession();
  const [name, setName] = useState('');
  const { subtotals: s, basis, explanation } = plan;
  const share = featuredShare(plan);
  const budget = s.budgetCents;
  const over = s.remainingCents != null && s.remainingCents < 0;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-display text-[26px] leading-tight text-ink-primary">The page</h2>
        <span className="font-mono text-[12.5px] tabular-nums text-ink-muted" aria-live="polite">
          {s.filled} of {s.pockets} pockets filled
        </span>
      </header>

      <ol
        aria-label="Planned page"
        className={cn(
          'grid gap-2 rounded-md border border-border bg-surface-raised p-2 sm:gap-3 sm:p-3',
          columnsFor(s.pockets)
        )}
      >
        {plan.pockets.map((pocket) => (
          <Pocket
            key={pocket.pocket}
            pocket={pocket}
            onToggleLock={() => session.toggleLock(pocket.pocket)}
          />
        ))}
      </ol>

      <p className="text-[12.5px] text-ink-muted">
        Priced at the {basis.label.toLowerCase()} on {formatDay(basis.cutoffDay)}.{' '}
        {plan.candidatesConsidered} prints considered;{' '}
        {plan.score.algorithm === 'bounded' ? 'searched beyond the first fit' : 'first fit kept'}
        {plan.score.symmetryPairs
          ? `; ${plan.score.symmetryMatched} of ${plan.score.symmetryPairs} mirrored pairs share a colour`
          : ''}
        .
      </p>

      {share && share.filled > 0 && share.featured < share.filled ? (
        <p className="text-[13px] text-ink-secondary" role="status">
          {share.featured === 0
            ? `None of these cards show ${namesList(share.names)}: the page holds other prints that fit the rules and budget.`
            : `${share.featured} of ${share.filled} cards ${share.featured === 1 ? 'shows' : 'show'} ${namesList(share.names)}; the remaining ${share.filled - share.featured} are prints that fit the rules and budget.`}
        </p>
      ) : null}

      {!explanation.feasible ? (
        <div className="space-y-2 border-l-2 border-warn bg-warn-muted px-3 py-2" role="status">
          <p className="text-[13px] text-ink-primary">{explanation.message}</p>
          {explanation.emptyPockets.length ? (
            <p className="text-[12.5px] text-ink-secondary">
              Open pockets: {explanation.emptyPockets.map((p) => p + 1).join(', ')}. Nothing was
              bought past the budget to fill them.
            </p>
          ) : null}
          {explanation.relaxations.length ? (
            <div className="flex flex-wrap gap-2">
              {explanation.relaxations.map((r) => (
                <button
                  key={r.label}
                  type="button"
                  className="btn-secondary min-h-[44px] text-[13px] sm:min-h-0"
                  disabled={session.loading}
                  onClick={() => void session.replan(r.patch)}
                >
                  {r.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <dl className="divide-y divide-border-subtle border-y border-rule text-[13.5px]">
        <Row
          label={`To buy · ${s.plannedCount} print${s.plannedCount === 1 ? '' : 's'}`}
          value={formatCents(s.purchaseCents)}
          note={s.lockedCents ? `includes ${formatCents(s.lockedCents)} locked` : undefined}
        />
        <Row
          label={`Already yours · ${s.ownedCount} cop${s.ownedCount === 1 ? 'y' : 'ies'}`}
          value={s.ownedCount ? formatCents(0) : '—'}
          note={
            s.ownedCount ? `${formatCents(s.ownedValueCents)} at market, no purchase` : undefined
          }
        />
        {s.purchaseUnknownCount ? (
          <Row
            label="No price on file"
            value={`${s.purchaseUnknownCount} card${s.purchaseUnknownCount === 1 ? '' : 's'}`}
            note="kept outside the budget; the real cost is unknown"
          />
        ) : null}
        {budget != null ? (
          <Row
            label="Budget"
            value={formatCents(budget)}
            note={
              over
                ? `locked pockets are ${formatCents(-(s.remainingCents as number))} over`
                : `${formatCents(s.remainingCents as number)} left`
            }
            tone={over ? 'loss' : undefined}
          />
        ) : null}
        <Row
          label="Whole page at market"
          value={formatCents(s.pageValueCents)}
          note="owned and planned"
        />
      </dl>
      {budget != null && budget > 0 ? (
        <span className="block h-1.5 overflow-hidden rounded-sm bg-surface-hover" aria-hidden>
          <span
            className={cn('block h-full', over ? 'bg-loss' : 'bg-ink-primary')}
            style={{ width: `${Math.min(100, (s.purchaseCents / budget) * 100)}%` }}
          />
        </span>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-secondary min-h-[44px] sm:min-h-0"
          disabled={session.loading}
          onClick={() => void session.reroll()}
        >
          Another option
        </button>
        <button
          type="button"
          className="btn-secondary min-h-[44px] sm:min-h-0"
          disabled={session.loading || s.plannedCount === 0}
          onClick={() => void session.cheaper()}
        >
          Complete for less
        </button>
      </div>
      {session.comparison ? (
        <p className="text-[13px] text-ink-secondary">{session.comparison.message}</p>
      ) : null}
      <p className="text-[12.5px] text-ink-muted">
        Lock a pocket to keep it when you ask for another option.
      </p>

      {session.alternates.length ? (
        <section aria-labelledby="planner-alternates" className="space-y-2">
          <h3 id="planner-alternates" className="text-[15px] font-semibold text-ink-primary">
            Other ways to fill it
          </h3>
          <ul className="space-y-2">
            {session.alternates.map((alt, i) => (
              <li
                key={alt.pockets.map((p) => p.cardId ?? '-').join('|')}
                className="flex items-center gap-3"
              >
                <span
                  className={cn('grid w-24 shrink-0 gap-0.5', columnsFor(alt.subtotals.pockets))}
                  aria-hidden
                >
                  {alt.pockets.map((p) => (
                    <span
                      key={p.pocket}
                      className="block aspect-[63/88] overflow-hidden rounded-[2px] bg-surface-inset"
                    >
                      {p.cardId ? (
                        <Artwork
                          card={{
                            id: p.cardId,
                            name: p.name ?? '',
                            images: { small: p.image ?? undefined },
                            number: p.number ?? undefined,
                            set: { name: p.setName ?? undefined },
                          }}
                          flat
                        />
                      ) : null}
                    </span>
                  ))}
                </span>
                <span className="min-w-0 flex-1 text-[13px]">
                  <span className="block font-mono tabular-nums text-ink-primary">
                    {formatCents(alt.subtotals.purchaseCents)} to buy
                  </span>
                  <span className="block text-ink-muted">
                    {differ(alt, plan)} pocket{differ(alt, plan) === 1 ? '' : 's'} differ
                  </span>
                </span>
                <button
                  type="button"
                  className="btn-secondary min-h-[44px] sm:min-h-0"
                  onClick={() => session.useAlternate(i)}
                >
                  Use this
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-2 border-t border-rule pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          void onSave(name.trim() || `Plan · ${formatDay(basis.cutoffDay)}`).then(() =>
            setName('')
          );
        }}
      >
        <label className="min-w-[12rem] flex-1" htmlFor="binder-name">
          <span className="mb-1 block text-[13px] font-medium text-ink-secondary">Name</span>
          <input
            id="binder-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Midnight tide"
            className="input h-11"
          />
        </label>
        <button type="submit" disabled={saving || s.filled === 0} className="btn-primary h-11">
          {saving ? 'Saving…' : 'Save as a binder'}
        </button>
        <p className="w-full text-[12px] text-ink-muted">
          Saving checks every subtotal and price again on the server and keeps the day it was
          planned at.
        </p>
      </form>
    </div>
  );
};

const Row: React.FC<{ label: string; value: string; note?: string; tone?: 'loss' }> = ({
  label,
  value,
  note,
  tone,
}) => (
  <div className="flex items-baseline justify-between gap-3 py-2">
    <dt className="min-w-0 text-ink-secondary">
      {label}
      {note ? <span className="block text-[12px] text-ink-muted">{note}</span> : null}
    </dt>
    <dd
      className={cn(
        'shrink-0 font-mono tabular-nums',
        tone === 'loss' ? 'text-loss' : 'text-ink-primary'
      )}
    >
      {value}
    </dd>
  </div>
);

const Pocket: React.FC<{ pocket: PlannedPocket; onToggleLock: () => void }> = ({
  pocket,
  onToggleLock,
}) => {
  if (pocket.kind === 'empty') {
    return (
      <li className="min-w-0">
        <span className="flex aspect-[63/88] flex-col items-center justify-center rounded-[4.6%/3.3%] border border-dashed border-border-strong bg-surface-inset/60 p-1 text-center">
          <span className="font-mono text-[11px] text-ink-muted">{two(pocket.pocket)}</span>
          <span className="text-[11.5px] text-ink-muted">Open</span>
        </span>
      </li>
    );
  }
  return (
    <li className="min-w-0">
      <figure className="min-w-0">
        <Artwork
          card={{
            id: pocket.cardId ?? undefined,
            name: pocket.name ?? '',
            images: { small: pocket.image ?? undefined },
            number: pocket.number ?? undefined,
            set: { id: pocket.setId ?? undefined, name: pocket.setName ?? undefined },
          }}
          flat
        />
        <figcaption className="mt-1 min-w-0">
          <span
            className="block truncate font-display text-[13.5px] leading-snug text-ink-primary"
            title={`${pocket.name} · ${pocket.setName} ${pocket.number}${pocket.reason ? ` · ${pocket.reason}` : ''}`}
          >
            {pocket.name}
          </span>
          <span className="flex items-center justify-between gap-1">
            <span className="min-w-0 truncate text-[11.5px]">
              <span className="hidden font-mono text-ink-muted sm:inline">
                {two(pocket.pocket)}{' '}
              </span>
              {pocket.kind === 'owned' ? <span className="text-gold">Yours </span> : null}
              {pocket.priceCents == null ? (
                <span className="text-ink-muted">No price</span>
              ) : (
                <span
                  className={cn(
                    'font-mono tabular-nums text-ink-primary',
                    pocket.kind === 'owned' && 'hidden sm:inline'
                  )}
                >
                  {formatCents(pocket.priceCents)}
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={onToggleLock}
              aria-pressed={pocket.locked}
              aria-label={`${pocket.locked ? 'Unlock' : 'Lock'} pocket ${pocket.pocket + 1}, ${pocket.name}`}
              className={cn(
                '-mr-1 inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-md sm:h-8 sm:w-8',
                pocket.locked ? 'text-ink-primary' : 'text-ink-muted hover:text-ink-primary'
              )}
            >
              {pocket.locked ? (
                <Lock className="h-4 w-4" aria-hidden />
              ) : (
                <Unlock className="h-4 w-4" aria-hidden />
              )}
            </button>
          </span>
        </figcaption>
      </figure>
    </li>
  );
};
