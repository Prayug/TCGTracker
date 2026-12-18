import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { pricing } from '@tcgtracker/shared';
import { cn } from '@/lib/utils';

type Receipt = pricing.QuoteReceipt;

const SHORT_CONDITION: Record<string, string> = {
  'Near Mint': 'NM',
  'Lightly Played': 'LP',
  'Moderately Played': 'MP',
  'Heavily Played': 'HP',
  Damaged: 'DMG',
};

/**
 * The receipt's one line at rest: "Holofoil · NM · Dec 18". The amount is
 * left out by default because the receipt sits directly under the figure it
 * explains; pass `amount` where it stands alone. Raw conditions are
 * abbreviated; a grade ("PSA 10") is kept as written.
 */
export function receiptRestLine(
  receipt: Receipt,
  opts: { amount?: boolean; short?: boolean } = {}
): string {
  const { line } = receipt;
  const short = opts.short ?? true;
  const condition = short ? (SHORT_CONDITION[line.condition] ?? line.condition) : line.condition;
  const date = line.date ? (short ? line.date.replace(/,\s*\d{4}$/, '') : line.date) : null;
  const parts = [line.finish, condition];
  if (date) parts.push(line.stale ? `${date}, old` : date);
  else parts.push('no date');
  if (opts.amount) parts.unshift(line.amount ?? 'No price');
  return parts.join(' · ');
}

export interface ReceiptFact {
  key:
    | 'source'
    | 'kind'
    | 'print'
    | 'observed'
    | 'amounts'
    | 'spread'
    | 'last-sale'
    | 'coverage'
    | 'unknown';
  label: string;
  /** The fact itself. */
  value: string;
  /** A second, quieter sentence. */
  note?: string;
}

const LANGUAGES: Record<string, string> = { en: 'English', ja: 'Japanese' };

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** The opened receipt as plain facts, in reading order. Only what the receipt states is listed. */
export function receiptFacts(receipt: Receipt): ReceiptFact[] {
  const facts: ReceiptFact[] = [];
  const { source, print, observation, amounts, spread, lastSale, coverage } = receipt;
  if (receipt.unknown) {
    facts.push({ key: 'unknown', label: 'No price', value: receipt.unknown.text });
  }
  if (source) {
    facts.push({
      key: 'source',
      label: 'Source',
      value: `${source.marketplaceLabel} · ${source.feedLabel}`,
      note:
        source.sample && (source.sample.count != null || source.sample.windowDays != null)
          ? [
              source.sample.count != null ? `${plural(source.sample.count, 'sale')} behind it` : null,
              source.sample.windowDays != null ? `over ${plural(source.sample.windowDays, 'day')}` : null,
            ]
              .filter(Boolean)
              .join(' ')
          : undefined,
    });
    facts.push({ key: 'kind', label: 'Kind', value: source.kindLabel, note: source.kindNote });
  }
  const printParts = [
    print.name,
    print.setName ?? print.setId,
    print.number ? `No. ${print.number}` : null,
    print.edition === 'unlimited' ? null : print.editionLabel,
    print.finishLabel,
    print.art,
    print.stamp,
    print.signed ? 'Signed' : null,
    LANGUAGES[print.language] ?? print.language,
  ].filter((p): p is string => Boolean(p));
  facts.push({
    key: 'print',
    label: 'Print',
    value: printParts.join(' · '),
    note:
      print.pricedAssetLabel && print.pricedAssetLabel !== print.requestedAssetLabel
        ? `Asked for ${print.requestedAssetLabel}; this reading prices ${print.pricedAssetLabel}.`
        : `Priced as ${print.pricedAssetLabel ?? print.requestedAssetLabel}.`,
  });
  if (observation) {
    const age =
      observation.ageDays === 0
        ? 'today'
        : `${plural(observation.ageDays, 'day')} before the as-of day`;
    const notes: string[] = [];
    if (observation.carriedForward && observation.refreshLabel) {
      notes.push(`Copied forward unchanged through ${observation.refreshLabel}.`);
    }
    if (observation.lastChangedLabel) notes.push(`Last changed ${observation.lastChangedLabel}.`);
    if (observation.freshness === 'stale') notes.push('Old: treat it as the last known reading.');
    facts.push({
      key: 'observed',
      label: 'Observed',
      value: `${observation.observedLabel ?? observation.observedDay} (${age})`,
      note: notes.join(' ') || undefined,
    });
  }
  if (amounts.normalized) {
    const converted =
      amounts.native && amounts.fx && amounts.native.currency !== amounts.normalized.currency;
    facts.push({
      key: 'amounts',
      label: 'Amount',
      value: converted
        ? `${amounts.normalized.formatted} from ${amounts.native?.formatted}`
        : amounts.normalized.formatted,
      note:
        converted && amounts.fx
          ? `1 ${amounts.fx.base} = ${amounts.fx.rate} ${amounts.fx.quote}${amounts.fx.asOf ? ` on ${amounts.fx.asOf}` : ''}, ${amounts.fx.source}.`
          : `Reported in ${amounts.normalized.currency}; no conversion.`,
    });
  }
  if (spread) {
    facts.push({
      key: 'spread',
      label: 'Feeds',
      value: `${spread.low.formatted} to ${spread.high.formatted}${spread.dayLabel ? ` on ${spread.dayLabel}` : ''}`,
      note: spread.feeds.map((f) => `${f.feedLabel} ${f.amount.formatted}`).join(' · '),
    });
  }
  if (lastSale) {
    facts.push({
      key: 'last-sale',
      label: 'Last sale',
      value: `${lastSale.amount.formatted}${lastSale.dayLabel ? ` on ${lastSale.dayLabel}` : ''}`,
    });
  }
  facts.push({
    key: 'coverage',
    label: 'Coverage',
    value: `${plural(coverage.eligible, 'reading')} of ${coverage.candidates} matched this print and use`,
    note: `${plural(coverage.observations, 'observation')} in ${plural(coverage.series, 'series', 'series')} from ${plural(coverage.feedsSeen.length, 'feed')}${coverage.afterCutoffRows ? `; ${plural(coverage.afterCutoffRows, 'row')} filed after the as-of day were not used` : ''}.`,
  });
  return facts;
}

/** Two amounts and what `pricing.compareQuotes` or `compareFigures` found between them. */
export interface ReceiptComparison {
  a: { label: string; amount: string | null };
  b: { label: string; amount: string | null };
  result: {
    comparable: boolean;
    sameBasis: boolean;
    sameBasisDisagreement: boolean;
    headline: string;
    differences: Array<{ code: string; a: string; b: string; text: string }>;
    /** b minus a in minor units (`pricing.QuoteComparison`). */
    deltaMinor?: number | null;
    /** b minus a in cents (`compareFigures`). */
    deltaCents?: number | null;
  };
}

const DIFFERENCE_NOUN: Record<string, string> = {
  print: 'Print',
  edition: 'Edition',
  finish: 'Finish',
  asset: 'Condition or grade',
  condition: 'Condition',
  kind: 'Kind of price',
  marketplace: 'Marketplace',
  feed: 'Feed',
  observed_day: 'Read on',
  currency: 'Currency',
  cutoff: 'As of',
};

function gapText(cents: number): string {
  const abs = Math.abs(cents);
  const text = `$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
  return cents === 0 ? 'No gap' : `${text} ${cents > 0 ? 'higher' : 'lower'}`;
}

/** Reconciles two different dollar amounts by naming what each one measures. */
export function ReceiptReconcile({
  comparison,
  className,
}: {
  comparison: ReceiptComparison;
  className?: string;
}) {
  const { a, b, result } = comparison;
  const delta = result.deltaMinor ?? result.deltaCents ?? null;
  return (
    <div className={cn('text-[12.5px] leading-snug', className)}>
      <p
        className={cn(
          'text-[13px] text-ink-primary',
          result.sameBasisDisagreement && 'font-semibold text-loss'
        )}
      >
        {result.headline}
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[300px] border-collapse text-left">
          <caption className="sr-only">
            What {a.label} and {b.label} each measure
          </caption>
          <thead>
            <tr className="border-b border-rule-strong text-ink-muted">
              <th scope="col" className="py-1 pr-2 font-normal">
                Measures
              </th>
              <th scope="col" className="py-1 pr-2 font-medium text-ink-secondary">
                {a.label}
              </th>
              <th scope="col" className="py-1 font-medium text-ink-secondary">
                {b.label}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-rule">
              <th scope="row" className="py-1 pr-2 font-normal text-ink-muted">
                Amount
              </th>
              <td className="py-1 pr-2 font-mono tabular-nums text-ink-primary">
                {a.amount ?? 'No price'}
              </td>
              <td className="py-1 font-mono tabular-nums text-ink-primary">
                {b.amount ?? 'No price'}
              </td>
            </tr>
            {result.differences.map((d) => (
              <tr key={d.code} className="border-b border-rule">
                <th scope="row" className="py-1 pr-2 font-normal text-ink-muted">
                  {DIFFERENCE_NOUN[d.code] ?? d.code}
                </th>
                <td className="py-1 pr-2 text-ink-secondary">{d.a}</td>
                <td className="py-1 text-ink-secondary">{d.b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 text-ink-muted">
        {result.comparable && delta != null
          ? `${b.label} is ${gapText(delta).toLowerCase()}${delta === 0 ? '' : ` than ${a.label}`}. ${
              result.sameBasis
                ? 'Nothing differs in what they measure.'
                : `${result.differences.length} thing${result.differences.length === 1 ? '' : 's'} differ in what they measure, so the gap is not a discount.`
            }`
          : 'A gap cannot be stated: one side has no price or they are in different currencies.'}
      </p>
    </div>
  );
}

function Rows({ rows }: { rows: Array<[string, ReactNode, ReactNode?]> }) {
  return (
    <dl className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-[12.5px] leading-snug">
      {rows.map(([label, value, note]) => (
        <div key={label} className="contents">
          <dt className="text-ink-muted">{label}</dt>
          <dd className="min-w-0 text-ink-primary">
            {value}
            {note ? <span className="block text-ink-muted">{note}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A price receipt as a slip with a dashed edge: one line at rest, opened in
 * place (nothing navigates, nothing overlays) to the source, kind, matching
 * print, observation time, coverage, why this reading won and what was left
 * out, with native and normalised amounts. `comparison` adds a reconciliation
 * of two different dollar amounts.
 */
export function PriceReceipt({
  receipt,
  fallback,
  comparison,
  label = 'Receipt',
  showAmount = false,
  open: controlled,
  defaultOpen = false,
  onOpenChange,
  excludedLimit = 4,
  className,
}: {
  /** The shared-contract receipt (`HeadlineQuote.receipt`, `/api/quotes`). */
  receipt: Receipt | null;
  /** What to show when no receipt is on file: the resting line and plain facts. */
  fallback?: { line: string; rows: Array<[label: string, value: ReactNode]> };
  comparison?: ReceiptComparison;
  /** The quiet word at the slip's left edge. */
  label?: string;
  /** Put the amount in the resting line (use where the slip is not under its figure). */
  showAmount?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Left-out readings listed before "Show all". */
  excludedLimit?: number;
  className?: string;
}) {
  const id = useId();
  const [own, setOwn] = useState(defaultOpen);
  const [allExcluded, setAllExcluded] = useState(false);
  const open = controlled ?? own;
  if (!receipt && !fallback) return null;
  const line = receipt ? receiptRestLine(receipt, { amount: showAmount }) : (fallback?.line ?? '');
  const toggle = () => {
    setOwn(!open);
    onOpenChange?.(!open);
  };
  const excluded = receipt?.excluded ?? [];
  const shownExcluded = allExcluded ? excluded : excluded.slice(0, excludedLimit);
  return (
    <div
      className={cn('border-y border-dashed border-rule-strong', className)}
      data-receipt={receipt?.traceRef}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
        className="flex min-h-[44px] w-full items-center gap-2 py-1.5 text-left hover:bg-surface-hover/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
      >
        <span className="w-[4.75rem] shrink-0 text-meta text-ink-muted">{label}</span>
        <span className="min-w-0 flex-1 font-mono text-[12.5px] tabular-nums text-ink-primary">
          {line}
          {receipt?.line.stale ? <span className="sr-only"> (old reading)</span> : null}
        </span>
        <span className="hidden shrink-0 text-meta text-ink-muted sm:inline">
          {open ? 'Close' : 'Where this comes from'}
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            'h-4 w-4 shrink-0 text-ink-muted transition-transform duration-150 motion-reduce:transition-none',
            open && 'rotate-180'
          )}
        />
      </button>
      {open ? (
        <div id={id} className="space-y-3 pb-3 pt-1">
          {receipt ? (
            <>
              <Rows rows={receiptFacts(receipt).map((f) => [f.label, f.value, f.note])} />
              {receipt.why.length ? (
                <div className="text-[12.5px] leading-snug">
                  <p className="text-ink-muted">Why this reading</p>
                  <ul className="mt-1 space-y-0.5 text-ink-primary">
                    {receipt.why.map((w) => (
                      <li key={w.code}>{w.text}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <div className="text-[12.5px] leading-snug">
                <p className="text-ink-muted">
                  {excluded.length
                    ? `Left out (${excluded.length})`
                    : 'Left out: nothing. Every reading on file was usable.'}
                </p>
                {excluded.length ? (
                  <ul className="mt-1 divide-y divide-rule">
                    {shownExcluded.map((x) => (
                      <li
                        key={x.observationId}
                        className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-2 py-1"
                      >
                        <span className="font-mono tabular-nums text-ink-secondary">
                          {x.amount?.formatted ?? 'No price'}
                        </span>
                        <span className="min-w-0 text-ink-secondary">
                          {x.kindLabel} · {x.feedLabel}
                          {x.dayLabel ? ` · ${x.dayLabel}` : ''}
                          <span className="block text-ink-muted">{x.text}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {excluded.length > excludedLimit ? (
                  <button
                    type="button"
                    onClick={() => setAllExcluded((v) => !v)}
                    className="mt-1 min-h-[32px] text-accent underline-offset-2 hover:underline"
                  >
                    {allExcluded ? 'Show fewer' : `Show all ${excluded.length}`}
                  </button>
                ) : null}
              </div>
              <p className="break-all font-mono text-[11px] text-ink-muted">
                {receipt.purposeLabel} · trace {receipt.traceRef}
              </p>
            </>
          ) : fallback ? (
            <Rows rows={fallback.rows.map(([l, v]) => [l, v])} />
          ) : null}
          {comparison ? (
            <ReceiptReconcile
              comparison={comparison}
              className="border-t border-dashed border-rule-strong pt-3"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
