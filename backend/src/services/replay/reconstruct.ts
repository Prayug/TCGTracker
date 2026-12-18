/**
 * As-of reconstruction: what was knowable about one print on one day, rebuilt
 * from rows dated on or before that day. Nothing here reads a clock or a table
 * directly; the day comes in as an argument and every read goes through
 * `asOfReads`. Two runs for the same print and day return the same view no
 * matter what was filed afterwards.
 */
import { cost, journal, pricing } from '@tcgtracker/shared';
import { resolveCardQuote } from '../../pricing/quoteService';
import {
  LABEL_POLICY_VERSION,
  daysBetween,
  labelSeries,
  toIsoDate,
  toleranceDaysForHorizon,
  type LabelObservation,
} from '../../research/labels/policy';
import {
  isCurrentState,
  loadKnowableObservations,
  populationAsOf,
  rawSeriesAsOf,
  seriesRefFor,
  setCohortAsOf,
  slabSeriesAsOf,
  snapshotIdAsOf,
} from './asOfReads';

export const HISTORY_LOOKBACK_DAYS = 730;
export const SLAB_LOOKBACK_DAYS = 120;
export const PEER_WINDOW_DAYS = 14;
export const MAX_PEERS = 6;
/** Fewer finished moves than this, or fewer separate periods, and no range is stated. */
export const MIN_RESOLVED_SAMPLES = 8;
export const MIN_INDEPENDENT_PERIODS = 3;
const MAX_EVIDENCE = 40;

export interface SeriesPointCents {
  date: string;
  cents: number;
}

const toCents = (price: number): number => Math.round(price * 100);

const GAP_MESSAGES: Record<journal.ReplayGapCode, string> = {
  first_seen_not_recorded:
    'These prices are filed under dates on or before this day, but when each row arrived was not recorded. A correction filed later under an old date cannot be told apart.',
  present_day_catalog_metadata:
    "The card's name, set, finishes and any quarantined price series come from today's catalog, which keeps no history. Tables that are overwritten in place are left out of a past date.",
  no_quote_on_date: 'No usable price for this print was on file on or before this day.',
  listing_book_not_recorded:
    "Asking prices for this day were never stored. Today's listings are not used to stand in for them.",
  grade_premium_not_recorded: 'No PSA 10 price for this print was on file on or before this day.',
  population_not_recorded: 'No graded population count was on file on or before this day.',
  peers_not_recorded:
    'No other print of this set had a comparable price on file in the two weeks before this day.',
  forecast_withheld:
    'Too few finished price moves were on file by this day to state a range, so none is given.',
  no_prediction_made:
    'Nothing the app said about this print on or before this day was stored. Everything shown is rebuilt now from the data of that day.',
  code_version_not_recorded: 'The running build did not report its version.',
};

export const gap = (code: journal.ReplayGapCode): journal.ReplayGap => ({
  code,
  message: GAP_MESSAGES[code],
});

/** One priced point per day on one basis, oldest first. */
export function seriesOnBasis(
  observations: readonly LabelObservation[],
  basis: string
): SeriesPointCents[] {
  const byDay = new Map<string, number>();
  for (const o of observations) {
    if (o.basis !== basis) continue;
    const cents = toCents(o.price);
    if (!(cents > 0)) continue;
    byDay.set(toIsoDate(o.date), cents);
  }
  return Array.from(byDay.entries())
    .map(([date, cents]) => ({ date, cents }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** The basis the featured quote reads when the series has it, else the newest row's. */
export function chooseBasis(
  observations: readonly LabelObservation[],
  preferred: string | null
): string | null {
  const usable = observations.filter((o) => toCents(o.price) > 0);
  if (usable.length === 0) return null;
  if (preferred && usable.some((o) => o.basis === preferred)) return preferred;
  const newest = usable.reduce((best, o) =>
    o.date > best.date || (o.date === best.date && o.basis < best.basis) ? o : best
  );
  return newest.basis;
}

const METHOD_LABEL = (horizonDays: number): string =>
  `The range of this print's own ${horizonDays}-day price moves that had already finished by this day: the 10th, 50th and 90th percentile, applied to the price on the day.`;

/**
 * Base-rate range from the print's own finished moves. Walk-forward labels
 * come from the shared label policy with the replay day as its clock, so a
 * move still in progress on that day is not counted.
 */
export function baseRateForecast(
  points: readonly SeriesPointCents[],
  asOf: string,
  horizonDays: number,
  basis: string | null
): journal.ReplayForecast {
  const base: journal.ReplayForecast = {
    horizonDays,
    method: 'own_history_base_rate',
    methodLabel: METHOD_LABEL(horizonDays),
    interval: null,
    withheldReason: 'no_entry_price',
    resolvedSamples: 0,
    independentPeriods: 0,
    historyFrom: points.length > 0 ? points[0].date : null,
    historyTo: points.length > 0 ? points[points.length - 1].date : null,
    basis,
    entryCents: null,
    entryDay: null,
  };
  if (points.length === 0) return base;
  const entry = points[points.length - 1];
  const withEntry = { ...base, entryCents: entry.cents, entryDay: entry.date };
  if (daysBetween(entry.date, asOf) > toleranceDaysForHorizon(horizonDays)) {
    return { ...withEntry, withheldReason: 'stale_entry_price' };
  }

  const labels = labelSeries(
    points.map((p) => ({ date: p.date, price: p.cents / 100 })),
    horizonDays,
    { now: asOf }
  );
  const returnsPpm: number[] = [];
  let firstDecision: string | null = null;
  let lastExit: string | null = null;
  for (const label of labels) {
    if (label.status !== 'resolved') continue;
    const from = points[label.index];
    const to = points[label.exitIndex];
    returnsPpm.push(cost.divRound((to.cents - from.cents) * cost.PPM, from.cents, 'half-up'));
    if (firstDecision == null) firstDecision = from.date;
    if (lastExit == null || to.date > lastExit) lastExit = to.date;
  }
  const independentPeriods =
    firstDecision && lastExit ? Math.floor(daysBetween(firstDecision, lastExit) / horizonDays) : 0;
  const counted = { ...withEntry, resolvedSamples: returnsPpm.length, independentPeriods };
  if (returnsPpm.length < MIN_RESOLVED_SAMPLES || independentPeriods < MIN_INDEPENDENT_PERIODS) {
    return { ...counted, withheldReason: 'insufficient_matured_history' };
  }
  returnsPpm.sort((a, b) => a - b);
  const at = (share: number): { ppm: number; cents: number } => {
    const ppm = journal.quantile(returnsPpm, share);
    return {
      ppm,
      cents: Math.max(0, entry.cents + cost.divRound(entry.cents * ppm, cost.PPM, 'half-up')),
    };
  };
  const low = at(10);
  const mid = at(50);
  const high = at(90);
  return {
    ...counted,
    withheldReason: null,
    interval: {
      lowCents: low.cents,
      midCents: mid.cents,
      highCents: high.cents,
      lowReturnPpm: low.ppm,
      midReturnPpm: mid.ppm,
      highReturnPpm: high.ppm,
    },
  };
}

export function entryFor(
  quoteCents: number | null,
  forecast: journal.ReplayForecast,
  costs: journal.ReplayCostTerms
): journal.ReplayEntry {
  const maxEntryCents = forecast.interval
    ? journal.maxEntryForExit(forecast.interval.midCents, costs)
    : null;
  return {
    quoteCents,
    maxEntryCents,
    stance:
      maxEntryCents == null || quoteCents == null
        ? 'withheld'
        : quoteCents <= maxEntryCents
          ? 'at_or_below_entry'
          : 'above_entry',
    costs,
  };
}

export function uncertaintyFor(
  forecast: journal.ReplayForecast,
  freshness: journal.ReplayQuote['freshness'],
  knowledge: journal.ReplayUncertainty['knowledge']
): journal.ReplayUncertainty {
  const reasons: string[] = [
    `${forecast.resolvedSamples} finished ${forecast.horizonDays}-day moves across ${forecast.independentPeriods} separate periods.`,
  ];
  if (freshness) reasons.push(`The price on the day was ${freshness}.`);
  if (knowledge === 'retrospective') {
    reasons.push('Arrival times were not recorded, so this is today’s account of that day.');
  }
  if (!forecast.interval || forecast.entryCents == null) {
    return { level: 'withheld', intervalWidthPpm: null, knowledge, reasons };
  }
  const widthPpm = cost.divRound(
    (forecast.interval.highCents - forecast.interval.lowCents) * cost.PPM,
    forecast.entryCents,
    'half-up'
  );
  const level: journal.ReplayUncertainty['level'] =
    freshness === 'stale' || widthPpm > 500_000
      ? 'high'
      : widthPpm <= 200_000 && forecast.resolvedSamples >= 30
        ? 'low'
        : 'medium';
  return { level, intervalWidthPpm: widthPpm, knowledge, reasons };
}

function usdCents(amount: pricing.Money | null): number | null {
  return amount && amount.currency === 'USD' && amount.scale === 2 ? amount.minor : null;
}

function evidenceFrom(
  quote: pricing.ResolvedQuote,
  observations: readonly pricing.PriceObservation[],
  asOf: string
): journal.ReplayEvidenceItem[] {
  const key = pricing.identityKey(quote.identity);
  const selectedDay = quote.freshness ? quote.freshness.observedDay : null;
  return observations
    .filter(
      (o) =>
        o.id === quote.selectedObservationId ||
        (pricing.identityKey(o.identity) === key &&
          (o.asOfDay === asOf || o.asOfDay === selectedDay))
    )
    .map(
      (o): journal.ReplayEvidenceItem => ({
        id: o.id,
        role: o.id === quote.selectedObservationId ? 'selected' : 'considered',
        kind: o.kind,
        feed: o.feed,
        day: o.asOfDay,
        observedDay: pricing.observedDayOf(o),
        amountCents: usdCents(o.amount) ?? usdCents(o.preConverted ? o.preConverted.amount : null),
        firstAvailableAt: o.firstAvailableAt,
      })
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_EVIDENCE);
}

export interface ViewRequest {
  print: journal.PrintRef;
  asOf: string;
  horizonDays: number;
  /** True only for a record frozen today: in-place tables then count, as in the live quote. */
  includeCurrentState: boolean;
  codeVersion: string | null;
}

/** `null` when the catalog does not know the print. */
export async function buildAsOfView(request: ViewRequest): Promise<journal.AsOfView | null> {
  const asOf = toIsoDate(request.asOf);
  const { print, horizonDays } = request;
  const known = await loadKnowableObservations(print, asOf, request.includeCurrentState);
  if (!known) return null;

  const snapshotId = await snapshotIdAsOf(asOf);
  const cardQuote = resolveCardQuote(
    { game: print.game, cardId: print.cardId, finish: print.finish, purpose: 'market_mark' },
    known.loaded,
    asOf,
    snapshotId
  );
  const resolved = cardQuote.quote;
  const quote: journal.ReplayQuote = {
    status: resolved.status,
    purpose: resolved.purpose,
    amountCents: usdCents(resolved.amount),
    finish: resolved.identity.finish,
    kind: resolved.basis ? resolved.basis.kind : null,
    feed: resolved.basis ? resolved.basis.feed : null,
    freshness: resolved.freshness ? resolved.freshness.state : null,
    observedDay: resolved.freshness ? resolved.freshness.observedDay : null,
    unknownReason: resolved.unknownReason,
    policyVersion: resolved.policyVersion,
    traceRef: resolved.traceRef,
    receipt: cardQuote.receipt,
  };

  const ref = await seriesRefFor(print, resolved.identity.printing.edition, quote.finish);
  const rawRows = ref ? await rawSeriesAsOf(ref.seriesId, asOf, HISTORY_LOOKBACK_DAYS) : [];
  const prefix = print.game === 'onepiece' ? 'op' : 'raw';
  const basis = chooseBasis(rawRows, quote.feed ? `${prefix}:${quote.feed}` : null);
  const points = basis ? seriesOnBasis(rawRows, basis) : [];
  const forecast = baseRateForecast(points, asOf, horizonDays, basis);
  const costs = journal.replayCostTerms();
  const entry = entryFor(quote.amountCents ?? forecast.entryCents, forecast, costs);

  const featuredCents = forecast.entryCents ?? quote.amountCents;
  const cohort =
    ref && basis && featuredCents != null
      ? await setCohortAsOf(print, ref, basis.slice(basis.indexOf(':') + 1), asOf, PEER_WINDOW_DAYS)
      : [];
  const peers: journal.ReplayPeer[] =
    featuredCents == null
      ? []
      : journal
          .matchAlternatives(
            featuredCents,
            cohort.map((row) => ({ ...row, priceCents: toCents(row.price) }))
          )
          .slice(0, MAX_PEERS)
          .map((row) => ({
            cardId: row.cardId,
            seriesId: row.seriesId,
            name: row.name,
            number: row.number,
            finish: row.finish,
            priceCents: row.priceCents,
            day: row.day,
          }));

  const slabRows = (await slabSeriesAsOf(print.cardId, asOf, SLAB_LOOKBACK_DAYS)).filter(
    (o) =>
      toCents(o.price) > 0 && pricing.parseVariantKey(o.basis.split(':')[1]).finish === quote.finish
  );
  const slab = slabRows.reduce<LabelObservation | null>(
    (best, o) =>
      !best || o.date > best.date || (o.date === best.date && o.basis < best.basis) ? o : best,
    null
  );
  const population = await populationAsOf(print.cardId, asOf);
  const gradePremium: journal.ReplayGradePremium | null =
    slab && featuredCents != null && featuredCents > 0
      ? {
          grader: 'psa',
          grade: '10',
          slabCents: toCents(slab.price),
          slabDay: toIsoDate(slab.date),
          rawCents: featuredCents,
          premiumCents: toCents(slab.price) - featuredCents,
          multiplePpm: cost.divRound(toCents(slab.price) * cost.PPM, featuredCents, 'half-up'),
          population,
        }
      : null;

  const knowledge: journal.ReplayUncertainty['knowledge'] =
    known.missingFirstSeen || rawRows.length > 0 ? 'retrospective' : 'as_known';
  const gaps: journal.ReplayGap[] = [];
  if (knowledge === 'retrospective') gaps.push(gap('first_seen_not_recorded'));
  if (!request.includeCurrentState) gaps.push(gap('present_day_catalog_metadata'));
  if (quote.status !== 'resolved') gaps.push(gap('no_quote_on_date'));
  gaps.push(gap('listing_book_not_recorded'));
  if (!gradePremium) gaps.push(gap('grade_premium_not_recorded'));
  if (population == null) gaps.push(gap('population_not_recorded'));
  if (peers.length === 0) gaps.push(gap('peers_not_recorded'));
  if (!forecast.interval) gaps.push(gap('forecast_withheld'));
  if (!request.codeVersion) gaps.push(gap('code_version_not_recorded'));

  const fingerprintOf = (observations: readonly pricing.PriceObservation[]): string =>
    journal.contentFingerprint({
      observations: observations
        .map((o) => [
          o.id,
          o.amount ? `${o.amount.minor}${o.amount.currency}` : null,
          o.asOfDay,
          o.observedAt,
          o.firstAvailableAt,
          o.flags.quarantined,
          o.flags.carriedForward,
        ])
        .sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)),
      series: points.map((p) => [p.date, p.cents]),
      slab: slabRows.map((o) => [o.date, o.basis, toCents(o.price)]),
      cohort: cohort.map((row) => [row.seriesId, row.day, toCents(row.price)]),
      population,
      snapshotId,
    });
  const dataFingerprint = fingerprintOf(known.loaded.observations);
  const historyFingerprint = fingerprintOf(
    known.loaded.observations.filter((o) => !isCurrentState(o))
  );

  return {
    print,
    asOfDay: asOf,
    horizonDays,
    quote,
    peers,
    gradePremium,
    evidence: evidenceFrom(resolved, known.loaded.observations, asOf),
    forecast,
    entry,
    uncertainty: uncertaintyFor(forecast, quote.freshness, knowledge),
    gaps,
    versions: {
      recordSchema: journal.FROZEN_RECORD_SCHEMA,
      replayEngine: journal.REPLAY_ENGINE_VERSION,
      quotePolicy: pricing.QUOTE_POLICY_VERSION,
      labelPolicy: LABEL_POLICY_VERSION,
      code: request.codeVersion,
    },
    dataFingerprint,
    historyFingerprint,
  };
}
