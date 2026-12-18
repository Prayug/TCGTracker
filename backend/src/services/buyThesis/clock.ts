/**
 * The analysis clock: one cutoff that every buy-thesis function measures from.
 *
 * Nothing below `systemClock` reads the machine's time, so an analysis pinned to
 * a cutoff reads the same today, tomorrow and next year. Evidence is counted
 * only when it can be shown to have been known by the cutoff.
 */

const DAY_MS = 86_400_000;

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface AnalysisClock {
  /** Cutoff instant (ISO-8601, UTC). Nothing first known after it may be used. */
  asOf: string;
  /** Cutoff calendar day (UTC, YYYY-MM-DD). */
  asOfDate: string;
  /** Cutoff day as whole days since 1970-01-01 UTC. */
  asOfDay: number;
  asOfMs: number;
  /** True when the caller named the cutoff; false when it came from the system clock. */
  explicit: boolean;
}

export type Stamp = string | number | Date | null | undefined;

interface ParsedStamp {
  ms: number;
  day: number;
  /** A bare calendar date carries no time of day. */
  dateOnly: boolean;
}

const DATE_ONLY = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/;
const SQL_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Parse the stamp shapes that appear in this codebase: `YYYY-MM-DD`,
 * `YYYY/MM/DD`, SQLite `YYYY-MM-DD HH:MM:SS` (UTC), ISO-8601, epoch
 * milliseconds and Date. Anything else is undatable.
 */
export function parseStamp(stamp: Stamp): ParsedStamp | null {
  if (stamp == null) return null;
  if (stamp instanceof Date) {
    const ms = stamp.getTime();
    return Number.isNaN(ms) ? null : { ms, day: Math.floor(ms / DAY_MS), dateOnly: false };
  }
  if (typeof stamp === 'number') {
    if (!Number.isFinite(stamp) || stamp <= 0) return null;
    return { ms: stamp, day: Math.floor(stamp / DAY_MS), dateOnly: false };
  }
  const text = stamp.trim();
  if (!text) return null;
  const dateOnly = DATE_ONLY.exec(text);
  if (dateOnly) {
    const [year, month, dayOfMonth] = [
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3]),
    ];
    const ms = Date.UTC(year, month - 1, dayOfMonth);
    const check = new Date(ms);
    // Reject impossible dates such as 2026-02-31 instead of rolling them over.
    if (
      Number.isNaN(ms) ||
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== dayOfMonth
    ) {
      return null;
    }
    return { ms, day: Math.floor(ms / DAY_MS), dateOnly: true };
  }
  const iso = SQL_DATETIME.test(text) ? `${text.replace(' ', 'T')}Z` : text;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return { ms, day: Math.floor(ms / DAY_MS), dateOnly: false };
}

/** Whole days since the epoch for a stamp's UTC calendar day, or null if undatable. */
export function toDayNumber(stamp: Stamp): number | null {
  return parseStamp(stamp)?.day ?? null;
}

export function dayToIsoDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** "30 Jun 2026": fixed format so copy never depends on the machine's locale. */
export function formatDay(day: number): string {
  const d = new Date(day * DAY_MS);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * Pin the clock to a cutoff. A bare date means the end of that day, so evidence
 * dated on the cutoff day counts.
 */
export function createClock(asOf: string | Date, explicit = true): AnalysisClock {
  const parsed = parseStamp(asOf);
  if (!parsed) {
    throw new Error(`Buy thesis cutoff is not a date: ${String(asOf)}`);
  }
  const asOfMs = parsed.dateOnly ? parsed.ms + DAY_MS - 1 : parsed.ms;
  return {
    asOf: new Date(asOfMs).toISOString(),
    asOfDate: dayToIsoDate(parsed.day),
    asOfDay: parsed.day,
    asOfMs,
    explicit,
  };
}

/**
 * The only wall-clock read in the buy thesis. Used when a caller asks for a
 * live read without naming a cutoff.
 */
export function systemClock(now: Date = new Date()): AnalysisClock {
  return createClock(now, false);
}

export type Availability = 'known' | 'after_cutoff' | 'undated';

/**
 * Was something stamped `stamp` known by the cutoff? A bare date is compared by
 * calendar day (daily marks are published under their own date); a full
 * timestamp is compared to the instant.
 */
export function availabilityAt(clock: AnalysisClock, stamp: Stamp): Availability {
  const parsed = parseStamp(stamp);
  if (!parsed) return 'undated';
  if (parsed.dateOnly) return parsed.day <= clock.asOfDay ? 'known' : 'after_cutoff';
  return parsed.ms <= clock.asOfMs ? 'known' : 'after_cutoff';
}

/** Whole days from the stamp's day to the cutoff day (negative if it is later). */
export function ageInDays(clock: AnalysisClock, stamp: Stamp): number | null {
  const day = toDayNumber(stamp);
  return day == null ? null : clock.asOfDay - day;
}
