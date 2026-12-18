import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen, Download, Heart, ListFilter } from 'lucide-react';
import { SectionHeader } from '../../../components/exchange/Section';
import { Price } from '../../../components/exchange/Price';
import { useToast } from '../../../components/common/Toast';
import { useAuth } from '../../../hooks/useAuth';
import { binderService } from '../../binders/services/binderService';
import {
  centsToDollars,
  completionMilestones,
  gapsByRarity,
  progressTimeline,
  scopeLabel,
  type ScopeLot,
  type ScopeSlot,
  type ScopeSummary,
  type SlotStatus,
} from '../scope/setScope';
import { binderDraftForScope, missingLine, moneyText } from '../scope/handoff';
import { wishKey, type SetSlotView } from '../scope/setView';

const TARGETS = [25, 50, 75, 90, 100];
const TOP_MISSING = 5;
const PROGRESS_ROWS = 6;

function day(iso: string): string {
  const date = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      });
}

/**
 * What is still missing under the page's scope and where to take it next:
 * the filtered checklist, the set wishlist, a binder or a CSV. Every line
 * carries the same scope, count, cost and price coverage as the summary.
 */
export function MissingPanel({
  setName,
  game,
  summary,
  slots,
  lots,
  orderedStatuses,
  viewBySlot,
  wished,
  onShowMissing,
  onWantAll,
  onExportMissing,
  onOpen,
}: {
  setName: string;
  game: 'pokemon' | 'onepiece';
  summary: ScopeSummary;
  slots: ScopeSlot[];
  lots: ScopeLot[];
  /** Slots of the scope in checklist order. */
  orderedStatuses: SlotStatus[];
  viewBySlot: ReadonlyMap<string, SetSlotView>;
  wished: ReadonlySet<string>;
  onShowMissing: () => void;
  onWantAll: (keys: string[]) => void;
  onExportMissing: () => void;
  onOpen: (view: SetSlotView) => void;
}) {
  const { showToast } = useToast();
  const { user, openAuthModal } = useAuth();
  const navigate = useNavigate();
  const [savingBinder, setSavingBinder] = useState(false);

  const label = scopeLabel(summary.scope);
  const missing = useMemo(() => orderedStatuses.filter((s) => !s.owned), [orderedStatuses]);
  const unwanted = useMemo(
    () => missing.map((s) => wishKey(s.slot)).filter((key) => !wished.has(key)),
    [missing, wished]
  );
  const milestones = useMemo(
    () => completionMilestones(summary, TARGETS).filter((m) => m.slotsNeeded > 0),
    [summary]
  );
  const priciest = useMemo(
    () =>
      missing
        .filter((s) => s.slot.priceCents != null)
        .sort((a, b) => (b.slot.priceCents ?? 0) - (a.slot.priceCents ?? 0))
        .slice(0, TOP_MISSING),
    [missing]
  );
  const rarityGaps = useMemo(() => gapsByRarity(summary), [summary]);
  const progress = useMemo(
    () => progressTimeline(slots, lots, summary.scope),
    [slots, lots, summary.scope]
  );

  const startBinder = async () => {
    if (!user) {
      openAuthModal();
      return;
    }
    setSavingBinder(true);
    try {
      const binder = await binderService.createBinder(
        binderDraftForScope({ setName, game, summary, statuses: orderedStatuses, viewBySlot })
      );
      showToast(`Binder created with ${orderedStatuses.length} pockets (${label})`, 'success');
      navigate(`/binders?b=${binder.id}`);
    } catch (e) {
      showToast((e as Error).message || 'The binder was not saved', 'error');
    } finally {
      setSavingBinder(false);
    }
  };

  if (summary.required === 0) return null;

  return (
    <section aria-labelledby="left-h">
      <SectionHeader id="left-h" title="What's left" note={`${label}: ${missingLine(summary)}`} />

      {summary.missing > 0 ? (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-secondary h-9" onClick={onShowMissing}>
              <ListFilter className="h-4 w-4" aria-hidden />
              Show the {summary.missing} missing
            </button>
            <button
              type="button"
              className="btn-ghost h-9"
              disabled={unwanted.length === 0}
              onClick={() => {
                onWantAll(unwanted);
                showToast(
                  `${unwanted.length} missing ${unwanted.length === 1 ? 'slot' : 'slots'} marked as wanted (${label})`,
                  'success'
                );
              }}
            >
              <Heart className="h-4 w-4" aria-hidden />
              {unwanted.length === 0 ? 'All missing are wanted' : `Want all ${unwanted.length}`}
            </button>
            <button
              type="button"
              className="btn-ghost h-9"
              disabled={savingBinder}
              onClick={() => void startBinder()}
              title={`One pocket per slot: ${summary.required} pockets`}
            >
              <BookOpen className="h-4 w-4" aria-hidden />
              {savingBinder ? 'Saving the binder' : `Binder of ${summary.required} pockets`}
            </button>
            <button type="button" className="btn-ghost h-9" onClick={onExportMissing}>
              <Download className="h-4 w-4" aria-hidden />
              Export missing
            </button>
          </div>

          <div className="mt-5 grid gap-x-10 gap-y-6 md:grid-cols-2">
            <div>
              <h3 className="text-h3">Cheapest way forward</h3>
              <p className="text-meta text-ink-muted">
                Filling the least expensive missing slots first, at today&apos;s market prices.
              </p>
              <table className="ledger ledger-tight mt-2">
                <caption className="sr-only">Cost to reach each share of the {label}</caption>
                <thead>
                  <tr>
                    <th scope="col">Reach</th>
                    <th scope="col" className="num">
                      Slots to add
                    </th>
                    <th scope="col" className="num">
                      Cost
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {milestones.map((m) => (
                    <tr key={m.targetPct}>
                      <th scope="row" className="text-left font-normal">
                        {m.targetPct === 100 ? 'Complete' : `${m.targetPct}%`}
                      </th>
                      <td className="num">{m.slotsNeeded}</td>
                      <td className="num">
                        {m.costCents != null ? (
                          <Price value={centsToDollars(m.costCents)} size="sm" />
                        ) : (
                          <span className="text-[12.5px] text-ink-muted">
                            Unknown: needs a slot with no price
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {priciest.length > 0 ? (
              <div>
                <h3 className="text-h3">Most expensive missing</h3>
                <p className="text-meta text-ink-muted">
                  {priciest.length === missing.length
                    ? 'Every missing slot with a price.'
                    : `The ${priciest.length} that make up ${moneyText(
                        priciest.reduce((sum, s) => sum + (s.slot.priceCents ?? 0), 0)
                      )} of the cost.`}
                </p>
                <ul className="mt-2 divide-y divide-rule border-y border-rule">
                  {priciest.map((status) => {
                    const view = viewBySlot.get(status.slot.slotId);
                    if (!view) return null;
                    return (
                      <li
                        key={status.slot.slotId}
                        className="flex items-baseline justify-between gap-3 py-2"
                      >
                        <button
                          type="button"
                          onClick={() => onOpen(view)}
                          className="min-w-0 truncate text-left text-[13.5px] hover:underline"
                        >
                          <span className="font-mono text-[12px] text-ink-muted">
                            {view.card.number}
                          </span>{' '}
                          {view.card.name}
                          {view.tag ? <span className="text-ink-muted"> · {view.tag}</span> : null}
                        </button>
                        <Price value={centsToDollars(status.slot.priceCents ?? 0)} size="sm" />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>

          {rarityGaps.length > 1 ? (
            <div className="mt-6">
              <h3 className="text-h3">Gaps by rarity</h3>
              <p className="text-meta text-ink-muted">
                {label}, the rarities with the fewest slots first. A gap with no price is counted,
                and its cost is left out.
              </p>
              <div className="mt-2 overflow-x-auto">
                <table className="ledger ledger-tight">
                  <caption className="sr-only">
                    Missing slots of the {label} by rarity, with their cost
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Rarity</th>
                      <th scope="col" className="num">
                        Missing
                      </th>
                      <th scope="col" className="num">
                        Cost
                      </th>
                      <th scope="col" className="num">
                        Priced
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rarityGaps.map((gap) => (
                      <tr key={gap.rarity ?? 'none'}>
                        <th scope="row" className="text-left font-normal">
                          {gap.rarity ?? 'No rarity listed'}
                        </th>
                        <td className="num whitespace-nowrap">
                          {gap.missing}
                          <span className="text-ink-muted"> of {gap.required}</span>
                        </td>
                        <td className="num">
                          {gap.missingPricedCount > 0 ? (
                            <>
                              {gap.missingUnpricedCount > 0 ? (
                                <span className="mr-1 whitespace-nowrap font-sans text-[12px] text-ink-muted">
                                  at least
                                </span>
                              ) : null}
                              <Price value={centsToDollars(gap.missingCostCents)} size="sm" />
                            </>
                          ) : (
                            <span className="font-sans text-[12.5px] text-ink-muted">No price</span>
                          )}
                        </td>
                        <td className="num whitespace-nowrap">
                          {gap.missingPricedCount}
                          <span className="text-ink-muted"> of {gap.missing}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {summary.owned > 0 ? (
        <div className="mt-6">
          <h3 className="text-h3">Your progress</h3>
          <p className="text-meta text-ink-muted">
            {label}, by the purchase dates of the cards in your vault today. It moves when your
            holdings change, not when prices do.
          </p>
          {progress.points.length > 0 ? (
            <ol className="mt-2 flex flex-wrap gap-x-6 gap-y-1.5 font-mono text-[12.5px] tabular-nums">
              {progress.points.slice(-PROGRESS_ROWS).map((p) => (
                <li key={p.date}>
                  <span className="text-ink-muted">{day(p.date)}</span>{' '}
                  <span className="text-ink-primary">
                    {p.owned} / {p.required}
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          {progress.undatedOwned > 0 ? (
            <p className="mt-1.5 text-meta text-ink-muted">
              {progress.undatedOwned} {progress.undatedOwned === 1 ? 'slot was' : 'slots were'}{' '}
              filled by cards with no purchase date.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
