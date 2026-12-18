import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, Heart, ListFilter } from 'lucide-react';
import { Price } from '../../../components/exchange/Price';
import { MoneyField } from '../../../components/exchange/Fields';
import { parseMoney } from '../../../components/exchange/rangeMath';
import { centsToDollars, type ScopeSummary, type SlotStatus } from '../scope/setScope';
import { budgetPlan, completionPercent, completionPerDollar, rarestGaps } from '../scope/gaps';
import { moneyText, wishlistTargetsPath } from '../scope/handoff';
import { slotDisplayName, wishKey, type SetSlotView } from '../scope/setView';

const RAREST_ROWS = 4;
const NAMED_PER_GAP = 3;
const VALUE_ROWS = 5;

function printName(view: SetSlotView | undefined): string {
  return view ? slotDisplayName(view) : '';
}

function Cost({ cents, unpriced }: { cents: number; unpriced: number }) {
  return (
    <>
      {unpriced > 0 ? (
        <span className="mr-1 whitespace-nowrap font-sans text-[12px] text-ink-muted">
          at least
        </span>
      ) : null}
      <Price value={centsToDollars(cents)} size="sm" />
    </>
  );
}

/**
 * The rarest gaps: groups of the scope with the fewest slots first (then the
 * fewest copies held), each naming its missing prints and opening exactly
 * those in the checklist.
 */
export function RarestGapsPanel({
  summary,
  scopeText,
  viewBySlot,
  onShowSlots,
}: {
  summary: ScopeSummary;
  scopeText: string;
  viewBySlot: ReadonlyMap<string, SetSlotView>;
  onShowSlots: (slotIds: string[], what: string) => void;
}) {
  const gaps = useMemo(() => rarestGaps(summary).slice(0, RAREST_ROWS), [summary]);
  if (gaps.length === 0) return null;
  return (
    <div>
      <h3 className="text-h3">Rarest gaps</h3>
      <p className="text-meta text-ink-muted">
        {scopeText}: the groups with the fewest slots, then the fewest copies you hold. A gap with
        no price is counted and its cost left out.
      </p>
      <ul className="mt-2 divide-y divide-rule border-y border-rule">
        {gaps.map((gap) => {
          const named = gap.missing.slice(0, NAMED_PER_GAP).map((s) => {
            const view = viewBySlot.get(s.slot.slotId);
            return view?.card.number ? `${view.card.number} ${printName(view)}` : printName(view);
          });
          const more = gap.missing.length - named.length;
          return (
            <li key={gap.group} className="py-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="text-[13.5px] font-medium text-ink-primary">{gap.group}</p>
                <p className="font-mono text-[12.5px] tabular-nums text-ink-secondary">
                  {gap.missing.length} of {gap.required} missing
                  {gap.copies > 0 ? ` · ${gap.copies} held` : ''}
                </p>
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-secondary">
                {named.join(' · ')}
                {more > 0 ? <span className="text-ink-muted"> and {more} more</span> : null}
              </p>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] text-ink-muted">
                  {gap.missingPricedCount > 0 ? (
                    <>
                      <Cost cents={gap.missingCostCents} unpriced={gap.missingUnpricedCount} /> to
                      fill
                    </>
                  ) : (
                    'No price for any of them'
                  )}
                  {gap.missingUnpricedCount > 0 && gap.missingPricedCount > 0
                    ? ` · ${gap.missingPricedCount} of ${gap.missing.length} priced`
                    : ''}
                </span>
                <button
                  type="button"
                  className="btn-ghost h-11 text-[13px] sm:h-8"
                  onClick={() =>
                    onShowSlots(
                      gap.missing.map((s) => s.slot.slotId),
                      `${gap.group} missing from the ${scopeText.toLowerCase()}`
                    )
                  }
                >
                  <ListFilter className="h-4 w-4" aria-hidden />
                  Show {gap.missing.length === 1 ? 'it' : `these ${gap.missing.length}`}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Where a dollar closes the most of the scope, by group, cheapest per slot first. */
export function CompletionValuePanel({
  summary,
  scopeText,
}: {
  summary: ScopeSummary;
  scopeText: string;
}) {
  const { ranked, unpriced } = useMemo(() => completionPerDollar(summary), [summary]);
  if (ranked.length === 0 && unpriced.length === 0) return null;
  return (
    <div>
      <h3 className="text-h3">Best completion per dollar</h3>
      <p className="text-meta text-ink-muted">
        {scopeText}: what finishing each group&apos;s priced gaps costs per slot, at today&apos;s
        market prices.
      </p>
      {ranked.length > 0 ? (
        <div
          className="mt-2 overflow-x-auto"
          role="region"
          aria-label="Best completion per dollar, by group"
          tabIndex={0}
        >
          {/* Scrolls inside its own box on narrow screens; focusable so the keyboard can scroll it. */}
          <table className="ledger ledger-tight">
            <caption className="sr-only">
              Cost per missing slot by group, {scopeText}, cheapest first
            </caption>
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col" className="num">
                  Slots
                </th>
                <th scope="col" className="num">
                  Per slot
                </th>
                <th scope="col" className="num">
                  Cost
                </th>
              </tr>
            </thead>
            <tbody>
              {ranked.slice(0, VALUE_ROWS).map((row) => (
                <tr key={row.group}>
                  <th scope="row" className="text-left font-normal">
                    {row.group}
                  </th>
                  <td className="num whitespace-nowrap">
                    {row.missingPricedCount}
                    {row.missingUnpricedCount > 0 ? (
                      <span className="text-ink-muted"> +{row.missingUnpricedCount} unpriced</span>
                    ) : null}
                  </td>
                  <td className="num">
                    <Price value={centsToDollars(row.centsPerSlot)} size="sm" />
                  </td>
                  <td className="num">
                    <Price value={centsToDollars(row.costCents)} size="sm" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {unpriced.length > 0 ? (
        <p className="mt-1.5 text-meta text-ink-muted">
          Not ranked, no price for any of their gaps:{' '}
          {unpriced.map((u) => `${u.group} (${u.missing})`).join(', ')}.
        </p>
      ) : null}
    </div>
  );
}

/**
 * What a budget buys toward the scope, cheapest priced gaps first, and where
 * to take exactly those prints: the checklist, the wishlist, a binder.
 */
export function BudgetPlanPanel({
  summary,
  scopeText,
  setId,
  game,
  viewBySlot,
  wished,
  onShowSlots,
  onWant,
  onBinder,
  savingBinder,
}: {
  summary: ScopeSummary;
  scopeText: string;
  setId: string;
  game: 'pokemon' | 'onepiece';
  viewBySlot: ReadonlyMap<string, SetSlotView>;
  wished: ReadonlySet<string>;
  onShowSlots: (slotIds: string[], what: string) => void;
  onWant: (keys: string[], count: number) => void;
  onBinder: (statuses: SlotStatus[], what: string) => void;
  savingBinder: boolean;
}) {
  const [text, setText] = useState('');
  const cents = parseMoney(text);
  const invalid = text.trim() !== '' && cents == null;
  const plan = useMemo(
    () => (cents != null && cents > 0 ? budgetPlan(summary, cents) : null),
    [summary, cents]
  );
  const what = plan ? `what ${moneyText(plan.budgetCents)} buys, cheapest first` : '';
  const unwanted = plan
    ? plan.slots.map((s) => wishKey(s.slot)).filter((key) => !wished.has(key))
    : [];

  return (
    <div>
      <h3 className="text-h3">Budget plan</h3>
      <p className="text-meta text-ink-muted">
        {scopeText}: the cheapest priced gaps first, one copy each, at today&apos;s market prices.
      </p>
      <MoneyField
        label="Budget"
        value={text}
        onChange={setText}
        invalid={invalid}
        hint={invalid ? 'Enter an amount such as 50 or 125.50' : undefined}
        className="mt-2 max-w-[14rem]"
      />
      {plan ? (
        <div className="mt-3" aria-live="polite">
          {plan.slots.length === 0 ? (
            <p className="text-[13.5px] text-ink-secondary">
              {plan.priceyLeft > 0
                ? `Not enough for the cheapest priced gap.`
                : 'No priced gap is left to buy.'}
              {plan.unpricedMissing > 0
                ? ` ${plan.unpricedMissing} ${plan.unpricedMissing === 1 ? 'gap has' : 'gaps have'} no price and are never planned.`
                : ''}
            </p>
          ) : (
            <>
              <p className="text-[13.5px] text-ink-primary">
                <span className="font-mono tabular-nums">{plan.slots.length}</span>{' '}
                {plan.slots.length === 1 ? 'print' : 'prints'} for{' '}
                <span className="font-mono tabular-nums">{moneyText(plan.spentCents)}</span>:{' '}
                <span className="font-mono tabular-nums">
                  {completionPercent(plan.ownedBefore, plan.required)}% →{' '}
                  {completionPercent(plan.ownedAfter, plan.required)}%
                </span>{' '}
                of the {scopeText.toLowerCase()}.
              </p>
              <p className="mt-0.5 text-meta text-ink-muted">
                {moneyText(plan.leftCents)} left over
                {plan.priceyLeft > 0 ? ` · ${plan.priceyLeft} priced gaps out of reach` : ''}
                {plan.unpricedMissing > 0
                  ? ` · ${plan.unpricedMissing} with no price, not planned`
                  : ''}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-secondary h-11 sm:h-9"
                  onClick={() =>
                    onShowSlots(
                      plan.slots.map((s) => s.slot.slotId),
                      what
                    )
                  }
                >
                  <ListFilter className="h-4 w-4" aria-hidden />
                  Show the {plan.slots.length}
                </button>
                <button
                  type="button"
                  className="btn-ghost h-11 sm:h-9"
                  disabled={unwanted.length === 0}
                  onClick={() => onWant(unwanted, plan.slots.length)}
                >
                  <Heart className="h-4 w-4" aria-hidden />
                  {unwanted.length === 0 ? 'All wanted' : `Want these ${unwanted.length}`}
                </button>
                <Link
                  className="btn-ghost h-11 sm:h-9"
                  to={wishlistTargetsPath({
                    setId,
                    game,
                    scopeText,
                    statuses: plan.slots,
                    viewBySlot,
                  })}
                >
                  Wishlist targets
                </Link>
                <button
                  type="button"
                  className="btn-ghost h-11 sm:h-9"
                  disabled={savingBinder}
                  onClick={() => onBinder(plan.slots, what)}
                >
                  <BookOpen className="h-4 w-4" aria-hidden />
                  {savingBinder ? 'Saving the binder' : 'Binder of these'}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
