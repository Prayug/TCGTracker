/**
 * Pure helpers for the replay screen: day arithmetic for the scrubber, the
 * address of a replay, the pacing of the reveal, and the plain words for each
 * state the engine can return. No clock, no network.
 */
import { journal, pricing } from '@tcgtracker/shared';

const DAY_MS = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** How far back the scrubber reaches. Older days are reachable through the date field. */
export const SCRUB_SPAN_DAYS = 365;
/** PageUp, PageDown and Shift+Arrow move a week. */
export const SCRUB_PAGE_DAYS = 7;

function utcOf(day: string): number {
  const m = DAY_RE.exec(day);
  if (!m) return Number.NaN;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Reject days the calendar does not have ("2026-02-31").
  return new Date(t).toISOString().slice(0, 10) === day ? t : Number.NaN;
}

export function isDay(value: string | null | undefined): value is string {
  return typeof value === 'string' && !Number.isNaN(utcOf(value));
}

export function addDays(day: string, days: number): string {
  return new Date(utcOf(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** `to` minus `from` in whole days. */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcOf(to) - utcOf(from)) / DAY_MS);
}

/** The market day of an instant, as the server counts it. */
export function marketDayOf(now: Date): string {
  return pricing.marketDayOfInstant(now.toISOString()) ?? now.toISOString().slice(0, 10);
}

/** "Friday, November 20, 2026". Locale-independent so the spoken value never varies. */
export function longDate(day: string): string {
  const t = utcOf(day);
  if (Number.isNaN(t)) return day;
  const d = new Date(t);
  return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** "Nov 20, 2026". */
export function mediumDate(day: string): string {
  const t = utcOf(day.slice(0, 10));
  if (Number.isNaN(t)) return day;
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

/** "Nov 20, 2026, 15:04 UTC" for an ISO instant; the input when it is not one. */
export function instantLabel(iso: string | null): string {
  if (!iso) return 'Not recorded';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const d = new Date(t);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mediumDate(d.toISOString().slice(0, 10))}, ${hh}:${mm} UTC`;
}

export interface ScrubRange {
  min: string;
  max: string;
}

/** The scrubber runs from a year back to today, widened to include `selected` when it is older. */
export function scrubRange(today: string, selected?: string | null): ScrubRange {
  const floor = addDays(today, -SCRUB_SPAN_DAYS);
  return { min: isDay(selected) && selected < floor ? selected : floor, max: today };
}

export function clampDay(day: string, range: ScrubRange): string {
  return day < range.min ? range.min : day > range.max ? range.max : day;
}

/**
 * The day a key press moves the scrubber to, or `null` when the key is not one
 * of the scrubber's. Arrows move a day (a week with Shift), PageUp and
 * PageDown a week, Home and End to the ends.
 */
export function dayForKey(
  key: string,
  day: string,
  range: ScrubRange,
  shift = false
): string | null {
  const step = shift ? SCRUB_PAGE_DAYS : 1;
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return clampDay(addDays(day, -step), range);
    case 'ArrowRight':
    case 'ArrowUp':
      return clampDay(addDays(day, step), range);
    case 'PageDown':
      return clampDay(addDays(day, -SCRUB_PAGE_DAYS), range);
    case 'PageUp':
      return clampDay(addDays(day, SCRUB_PAGE_DAYS), range);
    case 'Home':
      return range.min;
    case 'End':
      return range.max;
    default:
      return null;
  }
}

export interface ReplayAddress {
  print: journal.PrintRef;
  date: string;
  horizonDays: journal.ReplayHorizon;
  /** A frozen record to show beside the reconstruction. */
  recordId: string | null;
}

const isHorizon = (value: number): value is journal.ReplayHorizon =>
  (journal.REPLAY_HORIZONS as readonly number[]).indexOf(value) >= 0;

/**
 * Whether something stored for `other` may be shown for `print`: same game and
 * card, and the same finish unless either side names none (the server lists
 * finish-less records for every finish of the card).
 */
export function samePrint(other: journal.PrintRef, print: journal.PrintRef): boolean {
  return (
    other.game === print.game &&
    other.cardId === print.cardId &&
    (other.finish == null || print.finish == null || other.finish === print.finish)
  );
}

/** Reads a replay address. A missing, malformed or future date falls back to today. */
export function parseReplayAddress(
  cardId: string,
  search: URLSearchParams,
  today: string
): ReplayAddress {
  const game = search.get('game') === 'onepiece' ? 'onepiece' : 'pokemon';
  const finish = search.get('finish');
  const date = search.get('date');
  const horizon = Number(search.get('horizon'));
  const record = search.get('record');
  return {
    print: { game, cardId, finish: finish && finish.trim() !== '' ? finish : null },
    date: isDay(date) && date <= today ? date : today,
    horizonDays: isHorizon(horizon) ? horizon : 30,
    recordId: record && record.trim() !== '' ? record : null,
  };
}

/** The address of a replay: `/replay/<card>?game=…&finish=…&date=…&horizon=…&record=…`. */
export function replayPath(
  print: journal.PrintRef,
  options: { date?: string | null; horizonDays?: number | null; recordId?: string | null } = {}
): string {
  const search = new URLSearchParams();
  if (print.game !== 'pokemon') search.set('game', print.game);
  if (print.finish) search.set('finish', print.finish);
  if (options.date) search.set('date', options.date);
  if (options.horizonDays && options.horizonDays !== 30) {
    search.set('horizon', String(options.horizonDays));
  }
  if (options.recordId) search.set('record', options.recordId);
  const query = search.toString();
  return `/replay/${encodeURIComponent(print.cardId)}${query ? `?${query}` : ''}`;
}

export const REVEAL_MIN_STEP_MS = 120;
export const REVEAL_MAX_STEP_MS = 220;
const REVEAL_MAX_STEPS = 24;
const REVEAL_TARGET_MS = 3_200;

export interface RevealPlan {
  /** Points visible after each step. The entry point is visible before the first step. */
  counts: number[];
  /** Pause before each step, always between 120 and 220 ms. */
  stepMs: number;
}

/**
 * How an observed path of `points` marks is revealed: the entry first, then
 * the rest in at most 24 even steps, so a 90-day path does not take longer
 * than a 30-day one.
 */
export function revealPlan(points: number): RevealPlan {
  const rest = Math.max(0, Math.floor(points) - 1);
  if (rest === 0) return { counts: [], stepMs: REVEAL_MIN_STEP_MS };
  const steps = Math.min(rest, REVEAL_MAX_STEPS);
  const counts = Array.from({ length: steps }, (_, i) => 1 + Math.ceil(((i + 1) * rest) / steps));
  const stepMs = Math.min(
    REVEAL_MAX_STEP_MS,
    Math.max(REVEAL_MIN_STEP_MS, Math.round(REVEAL_TARGET_MS / steps))
  );
  return { counts, stepMs };
}

/** "+12.3%" from parts per million. */
export function percentOfPpm(ppm: number, signed = true): string {
  const tenths = Math.round(ppm / 1_000);
  const abs = Math.abs(tenths);
  const body = `${Math.floor(abs / 10)}.${abs % 10}%`;
  if (!signed) return tenths < 0 ? `-${body}` : body;
  return tenths > 0 ? `+${body}` : tenths < 0 ? `-${body}` : body;
}

/** "4.0x" from parts per million. */
export function multipleOfPpm(ppm: number): string {
  const tenths = Math.round(ppm / 100_000);
  return `${Math.floor(tenths / 10)}.${tenths % 10}x`;
}

export const WITHHELD_REASON: Record<journal.ForecastWithheldReason, string> = {
  no_entry_price: 'There was no usable price for this print on the date, so no range can start.',
  stale_entry_price:
    'The last price on the date was already old, so a range from it would mislead.',
  insufficient_matured_history:
    'Too few moves of this length had finished by the date to state a range.',
};

export const MISSING_REASON: Record<journal.OutcomeMissingReason, string> = {
  no_entry: 'There was no usable price on the date, so there is nothing to measure from.',
  stale_entry: 'The price on the date was already old, so a result from it would mislead.',
  no_quote_after_entry: 'No price was recorded for this print after the date.',
  outside_tolerance: 'The nearest later price falls too far from the target day to count.',
  insufficient_elapsed: 'The only later prices came too soon after the date to count.',
  stale_copy: 'Later rows only repeat the price from the date; nothing new was observed.',
  basis_mismatch: 'Later prices come from a different feed than the price on the date.',
};

export const UNCERTAINTY_LEVEL: Record<journal.ReplayUncertainty['level'], string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  withheld: 'Not stated',
};

export const ENTRY_STANCE: Record<journal.ReplayEntry['stance'], string> = {
  at_or_below_entry: 'The quote was at or below the entry ceiling',
  above_entry: 'The quote was above the entry ceiling',
  withheld: 'No entry ceiling was stated',
};

export const ADVICE_STANCE: Record<journal.AdviceStance, string> = {
  buy: 'Buy',
  pass: 'Pass',
  withheld: 'No call',
};

export const FREEZE_SOURCE: Record<journal.FreezeSource, string> = {
  research: 'card research',
  investments: 'investments',
  show: 'show mode',
  journal: 'the journal',
  alerts: 'an alert',
  trade: 'a trade',
};

export const BROKEN_ASSUMPTION: Record<journal.BrokenAssumptionCode, string> = {
  price_direction: 'Price went the other way',
  price_beyond_range: 'Price left the stated range',
  entry_price: 'Paid a different price than quoted',
  range_held: 'Range held',
  no_expectation: 'No range was stated',
};

export const CONTRIBUTION: Record<journal.GapContribution['code'], string> = {
  price_path: 'Where the price ended',
  entry_price: 'The price paid',
};

/** Whether the made-at-the-time list holds anything recorded, as opposed to rebuilt. */
export function splitMadeAtTheTime(items: journal.ReplayResponse['madeAtTheTime']): {
  predictions: journal.StoredPrediction[];
  records: journal.FrozenRecordRef[];
} {
  const predictions: journal.StoredPrediction[] = [];
  const records: journal.FrozenRecordRef[] = [];
  for (const item of items) {
    if (item.kind === 'stored_prediction') predictions.push(item);
    else records.push(item);
  }
  return { predictions, records };
}
