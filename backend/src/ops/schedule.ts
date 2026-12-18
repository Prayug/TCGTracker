/**
 * Schedule arithmetic, pure and clock-free.
 *
 * A wall-clock schedule names local times in a time zone ("02:00 in New
 * York"). Each local date and time is one occurrence with a stable key, so a
 * daylight-saving change can neither run a job twice nor lose it:
 *   - a time that does not exist (spring forward) fires at the instant the
 *     clocks jump, the first real moment at or after it;
 *   - a time that happens twice (fall back) fires at the first of the two.
 */

export interface WallClockSchedule {
  kind: 'wallClock';
  timeZone: string;
  /** Local times as "HH:MM", 24-hour. */
  times: string[];
  /** 0 = Sunday. Omit for every day. */
  weekdays?: number[];
}

export interface IntervalSchedule {
  kind: 'interval';
  everyMs: number;
  /** Wait this long after the process starts before the first run. */
  initialDelayMs: number;
}

export type Schedule = WallClockSchedule | IntervalSchedule;

export interface Occurrence {
  /** Sortable and unique per schedule: "2026-03-08T02:00". */
  key: string;
  /** The instant it is due, in epoch milliseconds. */
  at: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const formatters = new Map<string, Intl.DateTimeFormat>();

const formatterFor = (timeZone: string): Intl.DateTimeFormat => {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
};

export interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** The wall-clock reading of an instant in a zone. */
export function localParts(timeZone: string, at: number): LocalParts & { second: number } {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(at))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

/** Zone offset from UTC at an instant, in milliseconds (negative west of Greenwich). */
export function zoneOffsetMs(timeZone: string, at: number): number {
  const p = localParts(timeZone, at);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(at / 1000) * 1000;
}

/**
 * The instant a local wall time happens. A skipped time resolves to the
 * instant the clocks change; a repeated time resolves to its first pass.
 */
export function wallTimeToInstant(timeZone: string, wall: LocalParts): number {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  // Offsets in force safely before and after the local time; one of them is
  // the answer unless a transition sits between them.
  const candidates = [
    ...new Set([
      asUtc - zoneOffsetMs(timeZone, asUtc - 26 * HOUR),
      asUtc - zoneOffsetMs(timeZone, asUtc + 26 * HOUR),
    ]),
  ];
  const valid = candidates.filter((t) => zoneOffsetMs(timeZone, t) === asUtc - t);
  if (valid.length > 0) return Math.min(...valid);

  // The local time was skipped. Find the instant the offset changes.
  let lo = Math.min(...candidates);
  let hi = Math.max(...candidates);
  const after = zoneOffsetMs(timeZone, hi);
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000;
    if (zoneOffsetMs(timeZone, mid) === after) hi = mid;
    else lo = mid;
  }
  return hi;
}

const pad = (n: number): string => String(n).padStart(2, '0');

const parseTime = (time: string): { hour: number; minute: number } => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error(`Invalid schedule time "${time}" (expected HH:MM)`);
  return { hour: Number(match[1]), minute: Number(match[2]) };
};

export function validateSchedule(schedule: Schedule): void {
  if (schedule.kind === 'interval') {
    if (!(schedule.everyMs > 0)) throw new Error('interval schedule needs a positive everyMs');
    if (schedule.initialDelayMs < 0) throw new Error('initialDelayMs cannot be negative');
    return;
  }
  if (schedule.times.length === 0) throw new Error('wall-clock schedule needs at least one time');
  schedule.times.forEach(parseTime);
  formatterFor(schedule.timeZone);
  for (const day of schedule.weekdays ?? []) {
    if (!Number.isInteger(day) || day < 0 || day > 6) throw new Error(`Invalid weekday ${day}`);
  }
}

/** Occurrences of a wall-clock schedule on one local calendar date, in time order. */
function occurrencesOn(
  schedule: WallClockSchedule,
  date: { year: number; month: number; day: number }
): Occurrence[] {
  const weekday = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  if (schedule.weekdays && !schedule.weekdays.includes(weekday)) return [];
  const dateKey = `${date.year}-${pad(date.month)}-${pad(date.day)}`;
  return [...schedule.times]
    .sort()
    .map((time) => ({
      key: `${dateKey}T${time}`,
      at: wallTimeToInstant(schedule.timeZone, { ...date, ...parseTime(time) }),
    }));
}

const shiftDate = (date: { year: number; month: number; day: number }, days: number) => {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
};

/** The most recent occurrence due at or before `now`, looking back up to eight days. */
export function latestOccurrence(schedule: WallClockSchedule, now: number): Occurrence | null {
  const today = localParts(schedule.timeZone, now);
  for (let back = 0; back <= 8; back += 1) {
    const due = occurrencesOn(schedule, shiftDate(today, -back)).filter((o) => o.at <= now);
    if (due.length > 0) return due[due.length - 1];
  }
  return null;
}

/** The first occurrence strictly after `after`, looking ahead up to eight days. */
export function nextOccurrence(schedule: WallClockSchedule, after: number): Occurrence | null {
  const today = localParts(schedule.timeZone, after);
  for (let ahead = 0; ahead <= 8; ahead += 1) {
    const upcoming = occurrencesOn(schedule, shiftDate(today, ahead)).filter((o) => o.at > after);
    if (upcoming.length > 0) return upcoming[0];
  }
  return null;
}

/** Delay before retry number `attempt` (1 = first retry): doubling, capped. */
export function backoffDelayMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.min(exponent, 30));
}
