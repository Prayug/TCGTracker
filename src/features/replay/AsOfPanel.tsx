import type { ReactNode } from 'react';
import type { journal } from '@tcgtracker/shared';
import { PriceReceipt } from '../../components/exchange/PriceReceipt';
import { money } from '../../components/exchange/rangeMath';
import { cn } from '@/lib/utils';
import {
  ADVICE_STANCE,
  ENTRY_STANCE,
  FREEZE_SOURCE,
  UNCERTAINTY_LEVEL,
  WITHHELD_REASON,
  instantLabel,
  longDate,
  mediumDate,
  multipleOfPpm,
  percentOfPpm,
} from './replayModel';

/**
 * Whether the view was rebuilt today from the day's data or stored by the app
 * at the time. The two are drawn apart without colour: a dashed rule and
 * "Rebuilt" for an experiment, a solid ink rule and "Recorded" for a record.
 */
export type ViewProvenance =
  | { kind: 'reconstructed'; computedAt: string }
  | { kind: 'recorded'; createdAt: string; source: string };

const cents = (value: number | null | undefined) => (value == null ? null : money(value));

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 border-b border-rule py-2 last:border-b-0">
      <dt className="text-meta text-ink-secondary">{label}</dt>
      <dd className="min-w-0 text-right font-mono text-[13px] tabular-nums text-ink-primary">
        {children}
      </dd>
    </div>
  );
}

function NotRecorded({ children }: { children: ReactNode }) {
  return <span className="font-sans text-meta text-ink-muted">{children}</span>;
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className="text-[15px] font-medium text-ink-primary">{title}</h3>
      <div className="mt-1">{children}</div>
    </section>
  );
}

function ProvenanceLine({ provenance, day }: { provenance: ViewProvenance; day: string }) {
  if (provenance.kind === 'reconstructed') {
    return (
      <p className="text-meta text-ink-secondary">
        <span className="font-medium text-ink-primary">Rebuilt experiment.</span> Computed{' '}
        {instantLabel(provenance.computedAt)} from rows dated on or before {mediumDate(day)}. The
        app did not say this at the time.
      </p>
    );
  }
  return (
    <p className="text-meta text-ink-secondary">
      <span className="font-medium text-ink-primary">Recorded at the time.</span> Stored{' '}
      {instantLabel(provenance.createdAt)} from{' '}
      {FREEZE_SOURCE[provenance.source as journal.FreezeSource] ?? provenance.source} and never
      changed since.
    </p>
  );
}

/**
 * Everything one view knew about a print on its day: the quote and its
 * receipt, the range and entry, uncertainty, the PSA 10 premium, peers, the
 * evidence rows and every gap the engine recorded.
 */
export function AsOfPanel({
  view,
  provenance,
  said,
  className,
}: {
  view: journal.AsOfView;
  provenance: ViewProvenance;
  said?: journal.SaidByApp | null;
  className?: string;
}) {
  const { quote, forecast, entry, uncertainty, gradePremium } = view;
  const interval = forecast.interval;
  const call = said?.recommendation;
  return (
    <article
      aria-label={
        provenance.kind === 'reconstructed'
          ? `Rebuilt view of ${longDate(view.asOfDay)}`
          : `Recorded view of ${longDate(view.asOfDay)}`
      }
      data-provenance={provenance.kind}
      className={cn(
        'min-w-0 pl-4',
        provenance.kind === 'reconstructed'
          ? 'border-l-2 border-dashed border-rule-strong'
          : 'border-l-2 border-ink-primary',
        className
      )}
    >
      <ProvenanceLine provenance={provenance} day={view.asOfDay} />

      <div className="mt-4">
        <p className="text-meta text-ink-secondary">Market price on {mediumDate(view.asOfDay)}</p>
        {quote.amountCents != null ? (
          <p className="font-mono text-[30px] font-medium leading-tight tabular-nums text-ink-primary">
            {money(quote.amountCents)}
          </p>
        ) : (
          <p className="mt-1 text-[15px] text-ink-primary">
            Unknown
            <span className="ml-2 text-meta text-ink-muted">
              {quote.unknownReason ?? 'No usable price for this print on or before the day.'}
            </span>
          </p>
        )}
        <PriceReceipt receipt={quote.receipt} className="mt-2" />
      </div>

      {call ? (
        <div className="mt-4 border-y border-rule py-2">
          <p className="text-[14px] text-ink-primary">
            The app said <span className="font-medium">{ADVICE_STANCE[call.stance]}</span>
            {call.label ? <span className="text-ink-secondary">: {call.label}</span> : null}
          </p>
          {call.warnings && call.warnings.length > 0 ? (
            <ul className="mt-1 list-disc pl-5 text-meta text-ink-secondary">
              {call.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="mt-5 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-x-8 gap-y-5">
        <Block title={`Range after ${forecast.horizonDays} days`}>
          {interval ? (
            <dl>
              <Fact label="Low (10th percentile)">
                {money(interval.lowCents)}{' '}
                <span className="text-ink-muted">{percentOfPpm(interval.lowReturnPpm)}</span>
              </Fact>
              <Fact label="Middle">
                {money(interval.midCents)}{' '}
                <span className="text-ink-muted">{percentOfPpm(interval.midReturnPpm)}</span>
              </Fact>
              <Fact label="High (90th percentile)">
                {money(interval.highCents)}{' '}
                <span className="text-ink-muted">{percentOfPpm(interval.highReturnPpm)}</span>
              </Fact>
            </dl>
          ) : (
            <p className="text-[13px] text-ink-secondary">
              No range. {forecast.withheldReason ? WITHHELD_REASON[forecast.withheldReason] : null}
            </p>
          )}
          <p className="mt-2 text-meta text-ink-muted">
            {forecast.methodLabel} {forecast.resolvedSamples} finished moves across{' '}
            {forecast.independentPeriods} separate periods
            {forecast.historyFrom && forecast.historyTo
              ? `, ${mediumDate(forecast.historyFrom)} to ${mediumDate(forecast.historyTo)}`
              : ''}
            .
          </p>
        </Block>

        <Block title="Entry and uncertainty">
          <dl>
            <Fact label="Highest entry that still clears costs">
              {cents(entry.maxEntryCents) ?? <NotRecorded>Not stated</NotRecorded>}
            </Fact>
            <Fact label="Uncertainty">{UNCERTAINTY_LEVEL[uncertainty.level]}</Fact>
            <Fact label="Selling fee">{percentOfPpm(entry.costs.marketplaceFeePpm, false)}</Fact>
            <Fact label="Postage each way">
              {money(entry.costs.buyerShippingCents)} / {money(entry.costs.sellerShippingCents)}
            </Fact>
          </dl>
          <p className="mt-2 text-[13px] text-ink-secondary">{ENTRY_STANCE[entry.stance]}.</p>
          <ul className="mt-1 list-disc pl-5 text-meta text-ink-muted">
            {uncertainty.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </Block>

        <Block title="PSA 10 premium">
          {gradePremium ? (
            <dl>
              <Fact label={`PSA 10 guide, ${mediumDate(gradePremium.slabDay)}`}>
                {money(gradePremium.slabCents)}
              </Fact>
              <Fact label="Over the raw price">
                {money(gradePremium.premiumCents, { signed: true })}{' '}
                <span className="text-ink-muted">{multipleOfPpm(gradePremium.multiplePpm)}</span>
              </Fact>
              <Fact label="PSA 10 population">
                {gradePremium.population != null ? (
                  gradePremium.population.toLocaleString('en-US')
                ) : (
                  <NotRecorded>Not recorded</NotRecorded>
                )}
              </Fact>
            </dl>
          ) : (
            <p className="text-[13px] text-ink-secondary">
              No PSA 10 guide was on file for this print by the day.
            </p>
          )}
        </Block>

        <Block title="Peers in the set that day">
          {view.peers.length > 0 ? (
            <table className="w-full text-left text-[13px]">
              <caption className="sr-only">
                Other prints of the set priced on or before {longDate(view.asOfDay)}
              </caption>
              <thead>
                <tr className="text-meta text-ink-secondary">
                  <th scope="col" className="py-1 font-normal">
                    Print
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    Price
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    Day
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.peers.map((peer) => (
                  <tr key={peer.seriesId} className="border-t border-rule">
                    <td className="py-1.5 pr-2">
                      <span className="font-serif text-[14px] text-ink-primary">
                        {peer.name ?? peer.cardId}
                      </span>
                      {peer.number ? (
                        <span className="ml-1 text-meta text-ink-muted">#{peer.number}</span>
                      ) : null}
                    </td>
                    <td className="py-1.5 text-right font-mono tabular-nums">
                      {money(peer.priceCents)}
                    </td>
                    <td className="py-1.5 pl-2 text-right text-meta text-ink-muted">
                      {mediumDate(peer.day)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-[13px] text-ink-secondary">
              No other print of the set had a comparable price on the day.
            </p>
          )}
        </Block>
      </div>

      <details className="mt-5 border-y border-rule">
        <summary className="flex min-h-[44px] cursor-pointer items-center text-[14px] text-ink-primary">
          Evidence rows used ({view.evidence.length})
        </summary>
        {view.evidence.length > 0 ? (
          <div className="overflow-x-auto pb-2">
            <table className="w-full min-w-[34rem] text-left text-[12.5px]">
              <caption className="sr-only">Price rows the view was built from</caption>
              <thead>
                <tr className="text-meta text-ink-secondary">
                  <th scope="col" className="py-1 font-normal">
                    Reading
                  </th>
                  <th scope="col" className="py-1 font-normal">
                    Filed under
                  </th>
                  <th scope="col" className="py-1 font-normal">
                    Read on
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    Amount
                  </th>
                  <th scope="col" className="py-1 pl-3 font-normal">
                    Arrived
                  </th>
                </tr>
              </thead>
              <tbody>
                {view.evidence.map((row) => (
                  <tr key={row.id} className="border-t border-rule">
                    <td className="py-1.5 pr-2">
                      {row.kind.replace(/_/g, ' ')}
                      {row.role === 'selected' ? (
                        <span className="ml-1 text-ink-secondary">(used)</span>
                      ) : null}
                      <span className="block text-meta text-ink-muted">{row.feed}</span>
                    </td>
                    <td className="py-1.5 pr-2 font-mono tabular-nums">{row.day}</td>
                    <td className="py-1.5 pr-2 font-mono tabular-nums">{row.observedDay}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">
                      {cents(row.amountCents) ?? <NotRecorded>Unknown</NotRecorded>}
                    </td>
                    <td className="py-1.5 pl-3">
                      {row.firstAvailableAt ? (
                        instantLabel(row.firstAvailableAt)
                      ) : (
                        <NotRecorded>Not recorded</NotRecorded>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="pb-2 text-[13px] text-ink-secondary">No price rows were on file.</p>
        )}
      </details>

      {view.gaps.length > 0 ? (
        <section className="mt-5" aria-label="What was never recorded">
          <h3 className="text-[15px] font-medium text-ink-primary">What was never recorded</h3>
          <ul className="mt-2 divide-y divide-dashed divide-rule-strong border-y border-dashed border-rule-strong">
            {view.gaps.map((gap) => (
              <li
                key={gap.code}
                data-gap={gap.code}
                className="py-2 text-[13px] text-ink-secondary"
              >
                <span className="mr-1 font-medium text-ink-primary">Gap.</span>
                {gap.message}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}
