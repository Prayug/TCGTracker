/**
 * The replay engine's entry points:
 *
 *   freezeRecord(request)            store what the app says now (frozenStore)
 *   replayAsOf(print, day, horizon)  rebuild what was knowable on a past day
 *   outcomeForDay / outcomeForRecord what happened next, once asked and mature
 */
import { journal, pricing } from '@tcgtracker/shared';
import { toIsoDate } from '../../research/labels/policy';
import { frozenRefsAsOf, seriesRefFor, storedPredictionAsOf } from './asOfReads';
import { getFrozenRecord, runningCodeVersion, systemClock, type ReplayClock } from './frozenStore';
import { outcomeFor } from './outcome';
import { buildAsOfView, gap } from './reconstruct';

export class ReplayInputError extends Error {}

const cents = (price: number | null): number | null =>
  typeof price === 'number' && Number.isFinite(price) && price > 0 ? Math.round(price * 100) : null;

export function isReplayHorizon(value: number): value is journal.ReplayHorizon {
  return (journal.REPLAY_HORIZONS as readonly number[]).indexOf(value) >= 0;
}

/** A replay day must be a real calendar day that is not in the future. */
export function replayDay(value: string, clock: ReplayClock): string {
  let day: string;
  try {
    day = toIsoDate(value);
  } catch {
    throw new ReplayInputError('date must be a YYYY-MM-DD day.');
  }
  const today = pricing.marketDayOfInstant(clock.now().toISOString()) as string;
  if (day > today) throw new ReplayInputError('date cannot be in the future.');
  return day;
}

async function rebuild(
  print: journal.PrintRef,
  day: string,
  horizonDays: number
): Promise<journal.AsOfView | null> {
  return buildAsOfView({
    print,
    asOf: day,
    horizonDays,
    includeCurrentState: false,
    codeVersion: runningCodeVersion(),
  });
}

/**
 * What was knowable about a print on `date`. The reconstruction is computed
 * now from rows dated on or before the day and is labelled as an experiment;
 * anything the app really said by then (a stored prediction, a frozen record)
 * is listed separately with its own creation time. Outcomes are not included.
 */
export async function replayAsOf(
  print: journal.PrintRef,
  date: string,
  horizonDays: number,
  clock: ReplayClock = systemClock
): Promise<journal.ReplayResponse | null> {
  const day = replayDay(date, clock);
  const view = await rebuild(print, day, horizonDays);
  if (!view) return null;

  const printed = view.quote.receipt.print;
  const ref = await seriesRefFor(print, printed.edition, view.quote.finish);
  const madeAtTheTime: journal.ReplayResponse['madeAtTheTime'] = [];
  const stored = await storedPredictionAsOf(
    print.cardId,
    ref ? ref.seriesId : null,
    day,
    horizonDays
  );
  if (stored) {
    madeAtTheTime.push({
      kind: 'stored_prediction',
      predictionDate: toIsoDate(stored.prediction_date),
      createdAt: stored.created_at,
      modelVersion: stored.model_version,
      currentCents: cents(stored.current_price),
      horizonDays,
      lowCents: cents(stored.low),
      midCents: cents(stored.mid),
      highCents: cents(stored.high),
      category: stored.category,
      suggestedAction: stored.suggested_action,
    });
  }
  madeAtTheTime.push(...(await frozenRefsAsOf(print, day)));
  if (madeAtTheTime.length === 0) view.gaps.push(gap('no_prediction_made'));

  return {
    reconstruction: {
      kind: 'reconstructed_experiment',
      computedAt: clock.now().toISOString(),
      view,
    },
    madeAtTheTime,
    outcome: (await outcomeFor({ view, reveal: false, now: clock.now() })) as Extract<
      journal.OutcomeView,
      { status: 'hidden' }
    >,
  };
}

/** The outcome of a rebuilt day. Hidden unless `reveal`; a state, not a number, until mature. */
export async function outcomeForDay(
  print: journal.PrintRef,
  date: string,
  horizonDays: number,
  reveal: boolean,
  clock: ReplayClock = systemClock
): Promise<journal.OutcomeView | null> {
  const view = await rebuild(print, replayDay(date, clock), horizonDays);
  return view ? outcomeFor({ view, reveal, now: clock.now() }) : null;
}

/** The outcome of a frozen record, judged against the record's own stored view. */
export async function outcomeForRecord(
  id: string,
  reveal: boolean,
  clock: ReplayClock = systemClock,
  paidCents: number | null = null
): Promise<journal.OutcomeView | null> {
  const record = await getFrozenRecord(id);
  return record
    ? outcomeFor({ view: record.payload.view, reveal, now: clock.now(), paidCents })
    : null;
}
