/**
 * What happened after a replayed day. Nothing dated after the day is read
 * unless the caller asked to reveal it AND the label policy says the window
 * has closed; until then the answer is a state with a date, never a number.
 */
import { journal } from '@tcgtracker/shared';
import {
  LABEL_POLICY_VERSION,
  daysBetween,
  isLabelMature,
  labelWindow,
  resolveLabel,
  toIsoDate,
  type ForecastLabel,
  type LabelObservation,
} from '../../research/labels/policy';
import { lastCompleteDay } from '../../research/labels/sources';
import { rawSeriesAfter, seriesRefFor } from './asOfReads';

export interface OutcomeRequest {
  /** The view the call was made from: rebuilt, or read back from a frozen record. */
  view: journal.AsOfView;
  reveal: boolean;
  now: Date;
  /** What was actually paid, when the caller recorded it. */
  paidCents?: number | null;
}

const toCents = (price: number): number => Math.round(price * 100);

async function labelFor(
  seriesId: string,
  asOf: string,
  horizonDays: number,
  entry: { day: string; cents: number },
  basis: string,
  nowDay: string
): Promise<{ label: ForecastLabel; after: LabelObservation[] }> {
  const window = labelWindow(asOf, horizonDays);
  const after = await rawSeriesAfter(seriesId, asOf, window.windowEnd);
  const label = resolveLabel({
    asOf,
    horizonDays,
    entry: { date: entry.day, price: entry.cents / 100, basis },
    observations: after,
    now: nowDay,
  });
  return { label, after };
}

export async function outcomeFor(request: OutcomeRequest): Promise<journal.OutcomeView> {
  const { view } = request;
  const asOf = toIsoDate(view.asOfDay);
  const window = labelWindow(asOf, view.horizonDays);
  // Today's feeds may still be arriving, so the evaluation clock is yesterday.
  const nowDay = lastCompleteDay(request.now);
  const mature = isLabelMature(asOf, view.horizonDays, nowDay);
  if (!request.reveal) return { status: 'hidden', maturesOn: window.maturesOn, mature };
  if (!mature) {
    return {
      status: 'immature',
      maturesOn: window.maturesOn,
      daysUntilMature: daysBetween(nowDay, window.maturesOn),
    };
  }

  const { forecast } = view;
  if (forecast.entryCents == null || forecast.entryDay == null || forecast.basis == null) {
    return { status: 'missing', maturesOn: window.maturesOn, reason: 'no_entry' };
  }
  const printed = view.quote.receipt.print;
  const ref = await seriesRefFor(view.print, printed.edition, view.quote.finish);
  if (!ref) return { status: 'missing', maturesOn: window.maturesOn, reason: 'no_entry' };

  const entry = { day: forecast.entryDay, cents: forecast.entryCents };
  const { label, after } = await labelFor(
    ref.seriesId,
    asOf,
    view.horizonDays,
    entry,
    forecast.basis,
    nowDay
  );
  if (label.status !== 'resolved' || label.exitPrice == null || label.exitDate == null) {
    return {
      status: 'missing',
      maturesOn: window.maturesOn,
      reason:
        label.reason === 'in_window' || label.reason === 'window_open'
          ? 'no_quote_after_entry'
          : label.reason,
    };
  }

  const costs = view.entry.costs;
  const exitCents = toCents(label.exitPrice);
  const result = journal.resultAfterCosts(entry.cents, exitCents, costs);
  const path: journal.PathPoint[] = [{ day: entry.day, cents: entry.cents }];
  for (const o of after) {
    const day = toIsoDate(o.date);
    if (o.basis !== forecast.basis || day > label.exitDate || !(toCents(o.price) > 0)) continue;
    path.push({ day, cents: toCents(o.price) });
  }

  const peer = view.peers.length > 0 ? view.peers[0] : null;
  let alternative: journal.AlternativeOutcome = {
    rule: journal.MATCH_RULE,
    peer,
    status: 'none',
    result: null,
    versusCents: null,
  };
  if (peer) {
    const other = await labelFor(
      peer.seriesId,
      asOf,
      view.horizonDays,
      { day: peer.day, cents: peer.priceCents },
      forecast.basis,
      nowDay
    );
    if (other.label.status === 'resolved' && other.label.exitPrice != null) {
      const otherResult = journal.resultAfterCosts(
        peer.priceCents,
        toCents(other.label.exitPrice),
        costs
      );
      alternative = {
        ...alternative,
        status: 'resolved',
        result: otherResult,
        versusCents: result.netResultCents - otherResult.netResultCents,
      };
    } else {
      alternative = { ...alternative, status: 'missing' };
    }
  }

  const explanation = journal.explainGap({
    expected: forecast.interval
      ? {
          entryCents: entry.cents,
          exitLowCents: forecast.interval.lowCents,
          exitMidCents: forecast.interval.midCents,
          exitHighCents: forecast.interval.highCents,
        }
      : null,
    actual: { entryCents: request.paidCents ?? entry.cents, exitCents },
    costs,
  });

  return {
    status: 'resolved',
    asOfDay: asOf,
    horizonDays: view.horizonDays,
    maturesOn: window.maturesOn,
    labelPolicy: LABEL_POLICY_VERSION,
    basis: forecast.basis,
    exitDay: label.exitDate,
    lagDays: label.realizedLagDays ?? 0,
    unchangedSinceEntry: label.unchangedSinceEntry,
    path,
    result,
    versusPassCents: result.netResultCents,
    alternative,
    explanation,
  };
}
