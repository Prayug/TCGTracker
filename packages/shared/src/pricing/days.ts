/**
 * Market days are calendar dates ("2026-12-18"), not instants. They are parsed
 * and printed from their digits so a date-only string can never slide a day
 * when a browser in another timezone renders it.
 */

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/;

/** The ingestion pipeline files each run under the US Eastern calendar day. */
export const MARKET_TIME_ZONE = 'America/New_York';

/** Day part of a date-only string, a SQLite timestamp or an ISO instant, read as written. */
export function isoDayOf(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = DAY_PATTERN.exec(value.trim());
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null;
}

function dayNumber(day: string): number | null {
  const match = DAY_PATTERN.exec(day);
  if (!match) return null;
  return Math.round(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000
  );
}

/** Whole calendar days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: string, to: string): number | null {
  const a = dayNumber(from);
  const b = dayNumber(to);
  return a == null || b == null ? null : b - a;
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** Building a formatter costs far more than using one, so each zone keeps its own. */
function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dayFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dayFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Calendar day of an instant in the market timezone. A date-only input is
 * returned as written.
 */
export function marketDayOfInstant(
  instant: string,
  timeZone: string = MARKET_TIME_ZONE
): string | null {
  const trimmed = instant.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  // A SQLite "YYYY-MM-DD HH:MM:SS" timestamp is UTC.
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return isoDayOf(trimmed);
  const parts = dayFormatter(timeZone).formatToParts(new Date(time));
  const pick = (type: string): string => {
    const part = parts.find((p) => p.type === type);
    return part ? part.value : '';
  };
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 18, 2026" from "2026-12-18", with no Date object in between. */
export function formatMarketDay(day: string | null | undefined): string | null {
  if (!day) return null;
  const match = DAY_PATTERN.exec(day);
  if (!match) return null;
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return null;
  return `${month} ${Number(match[3])}, ${match[1]}`;
}
