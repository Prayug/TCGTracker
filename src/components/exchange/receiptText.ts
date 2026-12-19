import type { pricing } from '@tcgtracker/shared';

/** What a price receipt says, as plain strings, so every screen words it the same way. */

type Receipt = pricing.QuoteReceipt;

const SHORT_CONDITION: Record<string, string> = {
  'Near Mint': 'NM',
  'Lightly Played': 'LP',
  'Moderately Played': 'MP',
  'Heavily Played': 'HP',
  Damaged: 'DMG',
};

/**
 * The receipt's one line at rest: "Holofoil · NM · Dec 18" (or "1st Edition
 * Holofoil · NM · Dec 18" for an edition other than the plain print). The amount is
 * left out by default because the receipt sits directly under the figure it
 * explains; pass `amount` where it stands alone. Raw conditions are
 * abbreviated; a grade ("PSA 10") is kept as written.
 */
export function receiptRestLine(
  receipt: Receipt,
  opts: {
    amount?: boolean;
    short?: boolean;
    /**
     * The finish as the page names it ("Unlimited Holofoil" beside a 1st
     * Edition sibling). Used only when the figure prices that very finish, so
     * a substituted figure is never relabelled.
     */
    finishLabel?: string;
  } = {}
): string {
  const { line } = receipt;
  const short = opts.short ?? true;
  const condition = short ? (SHORT_CONDITION[line.condition] ?? line.condition) : line.condition;
  const date = line.date ? (short ? line.date.replace(/,\s*\d{4}$/, '') : line.date) : null;
  // Name the edition when it is not the plain print ("1st Edition Holofoil"),
  // so the line always says which print the figure prices.
  const edition =
    receipt.print && receipt.print.edition !== 'unlimited' ? receipt.print.editionLabel : null;
  const samePrint = !!receipt.print && line.finish === receipt.print.finishLabel;
  const finish =
    opts.finishLabel && samePrint
      ? opts.finishLabel
      : edition && line.finish && !line.finish.toLowerCase().includes(edition.toLowerCase())
        ? `${edition} ${line.finish}`
        : line.finish;
  const parts = [finish, condition];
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
              source.sample.count != null
                ? `${plural(source.sample.count, 'sale')} behind it`
                : null,
              source.sample.windowDays != null
                ? `over ${plural(source.sample.windowDays, 'day')}`
                : null,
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
