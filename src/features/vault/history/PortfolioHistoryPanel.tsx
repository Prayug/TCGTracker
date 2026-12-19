import { useEffect, useMemo, useState } from 'react';
import type { VaultGame } from '@tcgtracker/shared';
import { StepPriceChart } from '../../../components/exchange/StepPriceChart';
import { cn } from '@/lib/utils';
import { money, signedMoney } from '../lots/lotModel';
import { useVaultLots } from '../lots/useVaultLots';
import {
  fetchPortfolioHistory,
  type AttributionDimension,
  type PortfolioHistoryResponse,
} from './historyApi';

const WINDOWS = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
];
const DIMENSIONS: { id: AttributionDimension; label: string }[] = [
  { id: 'card', label: 'Card' },
  { id: 'set', label: 'Set' },
  { id: 'era', label: 'Era' },
  { id: 'language', label: 'Language' },
];

function shortDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex border border-border-control">
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={cn(
            'min-h-[44px] px-3 text-[14px]',
            value === o.id
              ? 'bg-surface-selected text-ink-primary'
              : 'text-ink-secondary hover:bg-surface-hover'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Collection value over time from the lots' own dates and the marks observed
 * on each day, with the change split into what the collector did (bought,
 * sold) and what the market did. Unmarked days are gaps, never filled in.
 */
export function PortfolioHistoryPanel({ game, signedIn }: { game: VaultGame; signedIn: boolean }) {
  const lots = useVaultLots(game);
  const [days, setDays] = useState(90);
  const [dim, setDim] = useState<AttributionDimension>('set');
  const [showAll, setShowAll] = useState(false);
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; data: PortfolioHistoryResponse }
  >({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // Refetch when the lots change, not on every new array identity.
  const lotsKey = useMemo(
    () => lots.map((l) => `${l.lotId}:${l.version}:${l.quantity}`).join(','),
    [lots]
  );

  useEffect(() => {
    if (lots.length === 0) return;
    const ctrl = new AbortController();
    setState((s) => (s.status === 'ready' ? s : { status: 'loading' }));
    fetchPortfolioHistory({ game, days, signedIn, lots, signal: ctrl.signal })
      .then((data) => setState({ status: 'ready', data }))
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const message =
          (err as { response?: { data?: { error?: string; message?: string } } })?.response?.data
            ?.message ?? 'The history service did not answer.';
        setState({ status: 'error', message });
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lotsKey stands for lots
  }, [game, days, signedIn, lotsKey, attempt]);

  if (lots.length === 0) return null;

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 className="text-[17px] font-medium text-ink-primary">Value over time</h2>
        <p className="text-[12.5px] text-ink-muted">
          Copies held on each day times that day’s observed mark. Days without a mark are gaps.
        </p>
      </div>
      <Segmented
        label="History window"
        options={WINDOWS.map((w) => ({ id: w.days, label: w.label }))}
        value={days}
        onChange={setDays}
      />
    </div>
  );

  if (state.status === 'loading') {
    return (
      <section aria-label="Portfolio history" className="space-y-3" aria-busy="true">
        {header}
        <p className="text-[14px] text-ink-secondary" role="status">
          Reconstructing daily values from your lots…
        </p>
      </section>
    );
  }
  if (state.status === 'error') {
    return (
      <section aria-label="Portfolio history" className="space-y-3">
        {header}
        <p className="text-[14px] text-ink-secondary" role="status">
          History is unavailable right now: {state.message}{' '}
          <button
            type="button"
            className="text-accent underline"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </p>
      </section>
    );
  }

  const { history, seriesLimited } = state.data;
  const t = history.totals;
  const last = history.days[history.days.length - 1];
  const points = history.days
    .filter((d) => d.markedCopies > 0)
    .map((d) => ({ date: d.day, price: d.valueCents / 100 }));
  const rows = history.attribution[dim];
  const shownRows = showAll ? rows : rows.slice(0, 8);
  const unknownResults = t.unknownRealizedSales;

  return (
    <section aria-label="Portfolio history" className="space-y-4">
      {header}
      {history.firstMarkedDay === null ? (
        <p className="max-w-2xl text-[14px] text-ink-secondary">
          None of these copies has a dated mark in this window (slabs, played copies and prints the
          price store does not follow are never marked from dated history), so no past value can be
          reconstructed. The series starts today with today’s quotes on the shelf and in the ledger.
        </p>
      ) : (
        <>
          {history.firstMarkedDay > history.from ? (
            <p className="text-[13px] text-ink-secondary">
              The series starts {shortDay(history.firstMarkedDay)}: no copy held before then has a
              dated mark.
            </p>
          ) : null}
          <StepPriceChart
            title={`Marked value of the collection, ${shortDay(history.from)} to ${shortDay(history.to)}`}
            series={[{ key: 'value', label: 'Marked value', color: 'var(--ink-primary)', points }]}
            gapDays={2}
            height={220}
            emptyText="No day in this window has a marked copy."
          />
          <div className="grid gap-x-10 gap-y-4 md:grid-cols-2">
            <table className="ledger ledger-tight">
              <caption className="text-left text-[13px] text-ink-secondary">
                What changed the value
              </caption>
              <tbody>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Value on {shortDay(history.from)}
                  </th>
                  <td className="num">{money(t.startValueCents)}</td>
                </tr>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Copies bought or added ({t.acquiredCopies})
                  </th>
                  <td className="num">{signedMoney(t.acquisitionsCents)}</td>
                </tr>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Copies sold ({t.soldCopies})
                  </th>
                  <td className="num">{signedMoney(-t.exitsCents)}</td>
                </tr>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Market movement
                  </th>
                  <td
                    className={cn(
                      'num',
                      t.movementCents > 0 ? 'text-gain' : t.movementCents < 0 ? 'text-loss' : ''
                    )}
                  >
                    {signedMoney(t.movementCents)}
                  </td>
                </tr>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Copies gaining or losing a mark
                  </th>
                  <td className="num">{signedMoney(t.coverageCents)}</td>
                </tr>
                <tr className="border-t border-rule-strong">
                  <th scope="row" className="text-left font-medium">
                    Value on {shortDay(history.to)}
                  </th>
                  <td className="num font-medium">{money(t.endValueCents)}</td>
                </tr>
              </tbody>
            </table>
            <table className="ledger ledger-tight">
              <caption className="text-left text-[13px] text-ink-secondary">
                Money in and out
              </caption>
              <tbody>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Paid for copies (known cost)
                  </th>
                  <td className="num">{money(t.depositsCents)}</td>
                </tr>
                {t.unverifiedDepositsCents > 0 ? (
                  <tr>
                    <th scope="row" className="text-left font-normal">
                      Recorded cost, unverified
                    </th>
                    <td className="num">{money(t.unverifiedDepositsCents)}</td>
                  </tr>
                ) : null}
                {t.unknownCostCopies > 0 ? (
                  <tr>
                    <th scope="row" className="text-left font-normal">
                      Copies with no recorded cost
                    </th>
                    <td className="num">{t.unknownCostCopies}</td>
                  </tr>
                ) : null}
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Sale proceeds
                  </th>
                  <td className="num">{money(t.proceedsCents)}</td>
                </tr>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Fees and shipping
                  </th>
                  <td className="num">{signedMoney(-t.feesCents)}</td>
                </tr>
                <tr>
                  <th scope="row" className="text-left font-normal">
                    Realized result
                    {unknownResults > 0
                      ? ` (${unknownResults} sale${unknownResults === 1 ? '' : 's'} unknown)`
                      : ''}
                  </th>
                  <td className="num">{signedMoney(t.realizedCents)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-[12.5px] text-ink-muted">
            On {shortDay(history.to)}, {last.markedCopies} of {last.heldCopies} copies had a mark
            observed within {history.maxStaleDays} days.
            {history.unmarkableCopies > 0
              ? ` ${history.unmarkableCopies} (slabs, played copies or prints without a dated series) are never valued from dated history.`
              : ''}
            {history.undatedLots > 0
              ? ` ${history.undatedLots} lot${history.undatedLots === 1 ? ' has' : 's have'} no acquired date and count from the day recorded.`
              : ''}
            {seriesLimited > 0
              ? ` ${seriesLimited} prints were past this answer’s limit and are not marked.`
              : ''}
          </p>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-medium text-ink-primary">
                Where the change came from
              </h3>
              <Segmented label="Attribute by" options={DIMENSIONS} value={dim} onChange={setDim} />
            </div>
            <div className="overflow-x-auto">
              <table className="ledger ledger-tight">
                <caption className="sr-only">Change in value by {dim}</caption>
                <thead>
                  <tr>
                    <th scope="col">{DIMENSIONS.find((d) => d.id === dim)?.label}</th>
                    <th scope="col" className="num">
                      Change
                    </th>
                    <th scope="col" className="num hidden sm:table-cell">
                      Market
                    </th>
                    <th scope="col" className="num hidden md:table-cell">
                      Realized
                    </th>
                    <th scope="col" className="num">
                      Now
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shownRows.map((r) => (
                    <tr key={r.key}>
                      <th
                        scope="row"
                        className="max-w-[40vw] truncate text-left font-normal sm:max-w-none"
                      >
                        {r.label}
                      </th>
                      <td className="num">{signedMoney(r.endValueCents - r.startValueCents)}</td>
                      <td className="num hidden sm:table-cell">{signedMoney(r.movementCents)}</td>
                      <td className="num hidden md:table-cell">{signedMoney(r.realizedCents)}</td>
                      <td className="num">
                        {r.markedCopies > 0 ? money(r.endValueCents) : 'No mark'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 8 ? (
              <button
                type="button"
                className="min-h-[44px] text-[14px] text-accent"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? 'Show the top 8' : `Show all ${rows.length}`}
              </button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
