/**
 * The receipt is what a screen renders for a quote: one line at rest (amount,
 * finish, condition, date) and an expandable account of where the number came
 * from, what was left out and why this one won. Every string is built here so
 * every screen says the same thing about the same quote.
 */

import { formatMarketDay } from './days';
import {
  assetLabel,
  editionLabel,
  finishLabel,
  type AssetScope,
  type Edition,
  type Game,
} from './identity';
import { formatMoney, moneyToDecimalString, type CurrencyCode, type Money } from './money';
import type { FeedClass, Marketplace, ObservationKind, ObservationSample } from './observation';
import { QUOTE_POLICIES, type QuotePurpose } from './policies';
import type {
  FreshnessState,
  QuoteCoverage,
  RejectionReason,
  ResolvedQuote,
  SelectionReason,
} from './resolver';

export interface MoneyView {
  minor: number;
  currency: CurrencyCode;
  scale: number;
  /** Exact decimal, "2069.14". */
  decimal: string;
  /** Display string, "$2,069.14". */
  formatted: string;
}

export function moneyView(money: Money): MoneyView {
  return {
    minor: money.minor,
    currency: money.currency,
    scale: money.scale,
    decimal: moneyToDecimalString(money),
    formatted: formatMoney(money),
  };
}

export const KIND_LABELS: Record<ObservationKind, string> = {
  market_mark: 'Market price',
  listing_low: 'Lowest listing',
  listing_mid: 'Median listing',
  listing_high: 'Highest listing',
  ask: 'Asking price',
  sold_guide: 'Sold guide',
  sale: 'Sale',
  graded_guide: 'Graded sold guide',
  forecast_input: 'Forecast input',
  model_estimate: 'Model estimate',
  manual_mark: 'Your price',
};

const KIND_NOTES: Record<ObservationKind, string> = {
  market_mark: 'Published by the marketplace from its recent sales of this printing.',
  listing_low: 'The cheapest active listing. An asking price, not a sale.',
  listing_mid: 'The middle of active listings. Asking prices, not sales.',
  listing_high: 'The most expensive active listing. An asking price, not a sale.',
  ask: 'One listing that can be bought now. An asking price, not a sale.',
  sold_guide: 'A guide built from recent sold listings.',
  sale: 'One completed sale.',
  graded_guide: 'A guide built from recent sold listings of this exact grade and label.',
  forecast_input: 'A value a forecast used. Not a market price.',
  model_estimate: 'A computed estimate. Not an observation.',
  manual_mark: 'A price you entered.',
};

export const MARKETPLACE_LABELS: Record<Marketplace, string> = {
  tcgplayer: 'TCGplayer',
  cardmarket: 'Cardmarket',
  pricecharting: 'PriceCharting',
  ebay: 'eBay',
  manual: 'You',
  model: 'Model',
};

const FEED_LABELS: Record<string, string> = {
  tcgcsv: 'TCGplayer daily export',
  tcgplayer: 'TCGplayer listing',
  tcgdex: 'TCGdex relay',
  tcgdex_ja: 'TCGdex relay (Japanese)',
  optcg: 'OPTCG relay',
  catalog_fallback: 'Catalog copy',
  catalog_json: 'Catalog card record',
  cardmarket: 'Cardmarket via TCGdex',
  pricecharting: 'PriceCharting',
  pricecharting_sold: 'PriceCharting sold guide',
  pricecharting_raw: 'PriceCharting ungraded guide',
};

export function feedLabel(feed: string): string {
  return FEED_LABELS[feed] ?? feed;
}

const REJECTION_TEXT: Record<Exclude<RejectionReason, 'lower_priority_than_selected'>, string> = {
  different_game: 'Prices a card from another game.',
  different_language: 'Prices the print in another language.',
  different_set: 'Prices a different set or release.',
  different_card: 'Prices a different card.',
  different_number: 'Has a different collector number.',
  different_edition: 'Prices a different edition.',
  different_art: 'Prices a different art or parallel.',
  different_stamp: 'Prices a version with a different stamp.',
  different_signature: 'Prices a signed copy where an unsigned one was asked for, or the reverse.',
  different_finish: 'Prices a different finish.',
  different_asset_kind: 'Prices a graded slab where a raw card was asked for, or the reverse.',
  different_condition: 'Prices a different condition.',
  mixed_condition: 'Averages every condition, so it cannot stand for one condition.',
  unspecified_condition: 'Does not state a condition.',
  different_grading_company: 'Prices a slab from another grading company.',
  different_grade: 'Prices a different grade.',
  different_grade_designation:
    'Same number, different label (for example Black Label or Pristine).',
  kind_not_allowed_for_purpose: 'Not the kind of price this use calls for.',
  after_cutoff: 'Recorded after the cutoff.',
  point_in_time_unknown: 'No record of when this became available.',
  unknown_amount: 'The source had no price.',
  non_positive_amount: 'The source reported zero, which is treated as no price.',
  quarantined_mapping: 'The match to this product is under review.',
  marketplace_not_allowed: 'From a marketplace this use does not draw on.',
  feed_class_not_allowed: 'From a feed this use does not draw on.',
  carried_forward_not_allowed: 'Copied forward from an earlier day, not a new reading.',
  self_contradicting_quote:
    'Its market price is far below its own lowest listing, which points to a wrong product match.',
  guide_contradicts_last_sale:
    'The guide is more than double the last recorded sale of this exact slab, so it is withheld.',
  currency_not_convertible: 'In another currency, with no dated exchange rate to convert it.',
  insufficient_sample: 'Too few sales behind it.',
  too_old_for_purpose: 'Too old for this use.',
};

const LOWER_PRIORITY_TEXT: Record<string, string> = {
  kind: 'A less preferred kind of price for this use.',
  marketplace: 'From a lower-priority marketplace.',
  freshness: 'Older than the selected reading.',
  feed_class: 'A less direct feed than the selected one.',
  observation_day: 'An earlier reading.',
  tie_break: 'Tied with the selected reading; feeds are kept in a fixed order.',
};

const KIND_MISMATCH_TEXT: Partial<Record<ObservationKind, string>> = {
  listing_low: 'An asking price, not a completed sale or market price.',
  listing_mid: 'An asking price, not a completed sale or market price.',
  listing_high: 'An asking price, not a completed sale or market price.',
  ask: 'An asking price, not a completed sale or market price.',
  sale: 'A single sale, not a guide or market price.',
  sold_guide: 'A sold guide, not a market price or a single sale.',
  graded_guide: 'A guide for a graded slab, not a single sale or an asking price.',
  market_mark: 'A market price, not an asking price or a single sale.',
};

export function rejectionText(
  reason: RejectionReason,
  detail: string | null,
  kind: ObservationKind
): string {
  if (reason === 'lower_priority_than_selected') {
    return LOWER_PRIORITY_TEXT[detail ?? ''] ?? 'Ranked below the selected reading.';
  }
  if (reason === 'kind_not_allowed_for_purpose') {
    return KIND_MISMATCH_TEXT[kind] ?? REJECTION_TEXT[reason];
  }
  return REJECTION_TEXT[reason];
}

const SELECTION_TEXT: Record<SelectionReason, string> = {
  only_eligible_candidate: 'It is the only reading that matches this exact print and use.',
  preferred_kind: 'It is the preferred kind of price for this use.',
  preferred_marketplace: 'It comes from the preferred marketplace for this use.',
  fresher_than_alternatives: 'It is more recent than the other readings.',
  most_direct_feed: 'It comes from the most direct feed available.',
  most_recent_observation: 'It is the latest reading from its marketplace.',
  stable_tie_break: 'Feeds tied, so the first in a fixed order was kept.',
  stale_last_reliable_observation:
    'It is old, but it is the last reliable reading, so it is shown with its date.',
  carried_forward_shown_at_source_day:
    'The row was copied forward; it is dated to the day it was actually read.',
  mixed_condition_basis: 'It averages every condition and is labelled that way.',
  single_sale_basis:
    'It is one completed sale, shown as a sale: no usable guide is on file for this slab.',
  currency_converted: 'It was converted from the source currency at the rate shown.',
};

const UNKNOWN_TEXT: Record<NonNullable<ResolvedQuote['unknownReason']>, string> = {
  no_observations: 'No price has been recorded for this print.',
  no_eligible_observation: 'Prices exist, but none matches this exact print and use.',
};

export interface ReceiptExclusion {
  observationId: string;
  feed: string;
  feedLabel: string;
  kind: ObservationKind;
  kindLabel: string;
  /** Native amount as the source reported it. */
  amount: MoneyView | null;
  day: string;
  dayLabel: string | null;
  reason: RejectionReason;
  detail: string | null;
  text: string;
}

export interface QuoteReceipt {
  traceRef: string;
  status: 'resolved' | 'unknown';
  purpose: QuotePurpose;
  purposeLabel: string;
  purposeSummary: string;
  /** One line at rest. */
  line: {
    amount: string | null;
    finish: string;
    condition: string;
    /** ISO market day the value was observed. */
    day: string | null;
    date: string | null;
    stale: boolean;
    /** "$2,069.14 · Holofoil · Near Mint · Dec 5, 2026" */
    text: string;
  };
  source: {
    marketplace: Marketplace;
    marketplaceLabel: string;
    feed: string;
    feedLabel: string;
    feedClass: FeedClass;
    kind: ObservationKind;
    kindLabel: string;
    kindNote: string;
    sample: ObservationSample | null;
  } | null;
  print: {
    game: Game;
    language: string;
    setId: string;
    setName: string | null;
    cardId: string;
    name: string | null;
    /** Collector number exactly as printed. */
    number: string | null;
    edition: Edition;
    editionLabel: string;
    finish: string;
    finishLabel: string;
    art: string | null;
    stamp: string | null;
    signed: boolean;
    requestedAsset: AssetScope;
    requestedAssetLabel: string;
    /** What the selected reading actually prices; differs when the basis is mixed condition. */
    pricedAsset: AssetScope | null;
    pricedAssetLabel: string | null;
  };
  observation: {
    freshness: FreshnessState;
    ageDays: number;
    observedDay: string;
    observedLabel: string | null;
    /** Last day the same value was re-filed. */
    refreshDay: string;
    refreshLabel: string | null;
    /** When the price last changed, if the history shows it. */
    lastChangedDay: string | null;
    lastChangedLabel: string | null;
    carriedForward: boolean;
  } | null;
  lastSale: { amount: MoneyView; day: string; dayLabel: string | null } | null;
  amounts: {
    normalized: MoneyView | null;
    native: MoneyView | null;
    fx: {
      base: CurrencyCode;
      quote: CurrencyCode;
      rate: string;
      asOf: string | null;
      source: string;
    } | null;
  };
  spread: {
    day: string;
    dayLabel: string | null;
    low: MoneyView;
    high: MoneyView;
    feeds: Array<{ feed: string; feedLabel: string; amount: MoneyView }>;
  } | null;
  coverage: QuoteCoverage;
  why: Array<{ code: SelectionReason; text: string }>;
  excluded: ReceiptExclusion[];
  unknown: { reason: NonNullable<ResolvedQuote['unknownReason']>; text: string } | null;
}

export function buildReceipt(quote: ResolvedQuote): QuoteReceipt {
  const identity = quote.identity;
  const policy = QUOTE_POLICIES[quote.purpose];
  const pricedAsset = quote.basis ? quote.basis.asset : null;
  const lineFinish = finishLabel(quote.basis ? quote.basis.finish : identity.finish);
  const lineCondition = assetLabel(pricedAsset ?? identity.asset);
  const day = quote.freshness ? quote.freshness.observedDay : null;
  const date = formatMarketDay(day);
  const amountText = quote.amount ? formatMoney(quote.amount) : null;
  const lineParts = [amountText ?? 'No price', lineFinish, lineCondition];
  if (date) lineParts.push(date);

  return {
    traceRef: quote.traceRef,
    status: quote.status,
    purpose: quote.purpose,
    purposeLabel: policy.label,
    purposeSummary: policy.summary,
    line: {
      amount: amountText,
      finish: lineFinish,
      condition: lineCondition,
      day,
      date,
      stale: quote.freshness ? quote.freshness.state === 'stale' : false,
      text: lineParts.join(' · '),
    },
    source: quote.basis
      ? {
          marketplace: quote.basis.marketplace,
          marketplaceLabel: MARKETPLACE_LABELS[quote.basis.marketplace],
          feed: quote.basis.feed,
          feedLabel: feedLabel(quote.basis.feed),
          feedClass: quote.basis.feedClass,
          kind: quote.basis.kind,
          kindLabel: KIND_LABELS[quote.basis.kind],
          kindNote: KIND_NOTES[quote.basis.kind],
          sample: quote.basis.sample,
        }
      : null,
    print: {
      game: identity.game,
      language: identity.language,
      setId: identity.set.id,
      setName: identity.set.name,
      cardId: identity.card.catalogId,
      name: identity.card.name,
      number: identity.card.number ? identity.card.number.original : null,
      edition: identity.printing.edition,
      editionLabel: editionLabel(identity.printing.edition),
      finish: identity.finish,
      finishLabel: finishLabel(identity.finish),
      art: identity.printing.art,
      stamp: identity.printing.stamp,
      signed: identity.printing.signed,
      requestedAsset: identity.asset,
      requestedAssetLabel: assetLabel(identity.asset),
      pricedAsset,
      pricedAssetLabel: pricedAsset ? assetLabel(pricedAsset) : null,
    },
    observation: quote.freshness
      ? {
          freshness: quote.freshness.state,
          ageDays: quote.freshness.ageDays,
          observedDay: quote.freshness.observedDay,
          observedLabel: formatMarketDay(quote.freshness.observedDay),
          refreshDay: quote.freshness.refreshDay,
          refreshLabel: formatMarketDay(quote.freshness.refreshDay),
          lastChangedDay: quote.freshness.lastChangedDay,
          lastChangedLabel: formatMarketDay(quote.freshness.lastChangedDay),
          carriedForward: quote.freshness.carriedForward,
        }
      : null,
    lastSale: quote.lastSale
      ? {
          amount: moneyView(quote.lastSale.amount),
          day: quote.lastSale.day,
          dayLabel: formatMarketDay(quote.lastSale.day),
        }
      : null,
    amounts: {
      normalized: quote.amount ? moneyView(quote.amount) : null,
      native: quote.nativeAmount ? moneyView(quote.nativeAmount) : null,
      fx: quote.fx
        ? {
            base: quote.fx.base,
            quote: quote.fx.quote,
            rate: quote.fx.rate,
            asOf: quote.fx.asOf,
            source: quote.fx.source,
          }
        : null,
    },
    spread: quote.spread
      ? {
          day: quote.spread.day,
          dayLabel: formatMarketDay(quote.spread.day),
          low: moneyView(quote.spread.low),
          high: moneyView(quote.spread.high),
          feeds: quote.spread.feeds.map((f) => ({
            feed: f.feed,
            feedLabel: feedLabel(f.feed),
            amount: moneyView(f.amount),
          })),
        }
      : null,
    coverage: quote.coverage,
    why: quote.whySelected.map((code) => ({ code, text: SELECTION_TEXT[code] })),
    excluded: quote.rejected.map((r) => ({
      observationId: r.observationId,
      feed: r.feed,
      feedLabel: feedLabel(r.feed),
      kind: r.kind,
      kindLabel: KIND_LABELS[r.kind],
      amount: r.amount ? moneyView(r.amount) : null,
      day: r.observedDay,
      dayLabel: formatMarketDay(r.observedDay),
      reason: r.reason,
      detail: r.detail,
      text: rejectionText(r.reason, r.detail, r.kind),
    })),
    unknown: quote.unknownReason
      ? { reason: quote.unknownReason, text: UNKNOWN_TEXT[quote.unknownReason] }
      : null,
  };
}

export type BasisDifferenceCode =
  | 'print'
  | 'edition'
  | 'finish'
  | 'asset'
  | 'kind'
  | 'marketplace'
  | 'feed'
  | 'observed_day'
  | 'currency'
  | 'cutoff';

export interface BasisDifference {
  code: BasisDifferenceCode;
  a: string;
  b: string;
  /** "A is a market price; B is a sold guide." */
  text: string;
}

export interface QuoteComparison {
  /** Both quotes resolved in the same currency, so the gap can be stated. */
  comparable: boolean;
  /** b minus a, in minor units. `null` when not comparable. */
  deltaMinor: number | null;
  /** b relative to a, in basis points (1% = 100). `null` when not comparable or a is zero. */
  deltaBps: number | null;
  /** No difference in what the two numbers measure. */
  sameBasis: boolean;
  /**
   * Same basis yet different cents. The contract forbids this; if it is ever
   * true, one of the two screens did not go through the resolver.
   */
  sameBasisDisagreement: boolean;
  differences: BasisDifference[];
  /** One sentence naming why the two amounts differ. */
  headline: string;
}

function describeBasis(quote: ResolvedQuote): string {
  if (!quote.basis || !quote.freshness) return 'no price';
  const parts = [
    `${MARKETPLACE_LABELS[quote.basis.marketplace]} ${KIND_LABELS[quote.basis.kind].toLowerCase()}`,
    `${finishLabel(quote.basis.finish)}, ${assetLabel(quote.basis.asset)}`,
    formatMarketDay(quote.freshness.observedDay) ?? quote.freshness.observedDay,
  ];
  return parts.join(' · ');
}

/**
 * Reconciles two amounts for a card by naming what each one measures. Two
 * quotes that measure the same thing must agree to the cent.
 */
export function compareQuotes(a: ResolvedQuote, b: ResolvedQuote): QuoteComparison {
  const differences: BasisDifference[] = [];
  const add = (code: BasisDifferenceCode, av: string, bv: string, noun: string): void => {
    if (av === bv) return;
    differences.push({ code, a: av, b: bv, text: `${noun}: ${av} against ${bv}.` });
  };

  const printOf = (q: ResolvedQuote): string =>
    [
      q.identity.game,
      q.identity.language,
      q.identity.set.id,
      q.identity.card.catalogId,
      q.identity.printing.art ?? '-',
      q.identity.printing.stamp ?? '-',
      q.identity.printing.signed ? 'signed' : 'unsigned',
    ].join('/');
  add('print', printOf(a), printOf(b), 'Different print');

  const basisA = a.basis;
  const basisB = b.basis;
  if (basisA && basisB) {
    add('kind', KIND_LABELS[basisA.kind], KIND_LABELS[basisB.kind], 'Different kind of price');
    add(
      'marketplace',
      MARKETPLACE_LABELS[basisA.marketplace],
      MARKETPLACE_LABELS[basisB.marketplace],
      'Different marketplace'
    );
  }
  add(
    'edition',
    editionLabel(basisA ? basisA.edition : a.identity.printing.edition),
    editionLabel(basisB ? basisB.edition : b.identity.printing.edition),
    'Different edition'
  );
  add(
    'finish',
    finishLabel(basisA ? basisA.finish : a.identity.finish),
    finishLabel(basisB ? basisB.finish : b.identity.finish),
    'Different finish'
  );
  add(
    'asset',
    assetLabel(basisA ? basisA.asset : a.identity.asset),
    assetLabel(basisB ? basisB.asset : b.identity.asset),
    'Different condition or grade'
  );
  if (basisA && basisB) {
    add('feed', feedLabel(basisA.feed), feedLabel(basisB.feed), 'Different feed');
  }
  if (a.freshness && b.freshness) {
    add(
      'observed_day',
      formatMarketDay(a.freshness.observedDay) ?? a.freshness.observedDay,
      formatMarketDay(b.freshness.observedDay) ?? b.freshness.observedDay,
      'Read on different days'
    );
  }
  add('currency', a.currency, b.currency, 'Different currency');
  add('cutoff', a.cutoffDay, b.cutoffDay, 'Different as-of day');

  const comparable =
    a.amount != null && b.amount != null && a.amount.currency === b.amount.currency;
  const deltaMinor = comparable ? (b.amount as Money).minor - (a.amount as Money).minor : null;
  const baseMinor = comparable ? (a.amount as Money).minor : 0;
  const deltaBps =
    deltaMinor != null && baseMinor !== 0 ? Math.round((deltaMinor * 10000) / baseMinor) : null;
  const sameBasis = differences.length === 0;
  const sameBasisDisagreement = sameBasis && comparable && deltaMinor !== 0;

  let headline: string;
  if (a.status === 'unknown' || b.status === 'unknown') {
    headline = 'One of these has no price, so there is nothing to reconcile.';
  } else if (sameBasis) {
    headline = sameBasisDisagreement
      ? 'These claim to measure the same thing but differ. One of them is wrong.'
      : 'These measure the same thing and agree.';
  } else {
    const lead = differences[0];
    headline = `These measure different things. ${lead.text} First: ${describeBasis(a)}. Second: ${describeBasis(b)}.`;
  }

  return {
    comparable,
    deltaMinor,
    deltaBps,
    sameBasis,
    sameBasisDisagreement,
    differences,
    headline,
  };
}
