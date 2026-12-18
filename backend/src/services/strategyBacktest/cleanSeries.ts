/**
 * Robust cleaner for scraped daily price series (PriceCharting slab marks).
 *
 * An audit of ~46k PSA 10 series (Aug–Oct 2026) found 97% of daily prints
 * unchanged, but 22% of >25% jumps reverting within a week, and 9% of liquid
 * series swinging >25% both ways (base1-4 PSA 10: 28.3k → 20.1k → 24.1k → 12.3k).
 * This rule removed 96% of those flip-flops while keeping 99.9% of moves that
 * held, at the cost of a ~5 day lag on genuine re-pricings:
 *
 *  - reference = median of the last K accepted log prices
 *  - a print within ±X of the reference is accepted
 *  - otherwise it opens (or extends) a pending level; prints within ±TOL of
 *    that level extend it, and once it has persisted D days the history resets to it
 *  - output = exp(median of the last K accepted)
 *
 * "The last K accepted" is about a week on a daily feed, which is what the
 * audit measured. On a series that prints rarely the same K prints reach back
 * months, so the window is also bounded in days: a print older than
 * `maxAgeDays` no longer counts, and a series quiet for longer than that is
 * judged against its last accepted print alone. Every value carries the date
 * of the accepted print it reports (`observedOn`), so a held-back print or a
 * lagging median is never mistaken for a price printed that day.
 *
 * It cannot fix multi-week regime switches, so a series with two
 * opposite-sign confirmed moves inside 30 days is flagged `lowConfidence`.
 */

export interface DailyPoint {
  date: string; // YYYY-MM-DD
  price: number;
}

export interface CleanPoint extends DailyPoint {
  /**
   * Date of the accepted print the value reports: the day itself for a print
   * that was accepted at the current level, earlier while a print is held back
   * or while the median still sits on an older print.
   */
  observedOn: string;
}

export interface CleanOptions {
  window: number;
  /** Accepted prints older than this many days before the current print leave the window. */
  maxAgeDays: number;
  maxDeviation: number; // in log space
  confirmDays: number;
  tolerance: number; // in log space
  flipWindowDays: number;
}

export const DEFAULT_CLEAN_OPTIONS: CleanOptions = {
  window: 7,
  maxAgeDays: 14,
  maxDeviation: Math.log(1.3),
  confirmDays: 5,
  tolerance: Math.log(1.15),
  flipWindowDays: 30,
};

export interface CleanResult {
  points: CleanPoint[];
  rejected: number;
  confirmedMoves: { date: string; direction: 1 | -1 }[];
  lowConfidence: boolean;
  /**
   * Date the flip-flop was confirmed, i.e. the first day the flag could have
   * been raised. Null when the series is not flagged.
   */
  lowConfidenceFrom: string | null;
}

const DAY_MS = 86_400_000;
const dayNum = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

interface Accepted {
  date: string;
  day: number;
  /** Log price. */
  x: number;
}

/**
 * Median log price of the accepted prints, and the date of the print it
 * reports: the newest print at the median level, or the older of the two
 * middle prints when the median falls between two different prices.
 */
function medianPrint(prints: Accepted[]): { x: number; observedOn: string } {
  const sorted = [...prints].sort((a, b) => a.x - b.x || a.day - b.day);
  const m = Math.floor(sorted.length / 2);
  const hi = sorted[m];
  const lo = sorted.length % 2 ? hi : sorted[m - 1];
  if (lo.x !== hi.x) {
    return { x: (lo.x + hi.x) / 2, observedOn: lo.day < hi.day ? lo.date : hi.date };
  }
  let newest = hi;
  for (const p of prints) if (p.x === hi.x && p.day > newest.day) newest = p;
  return { x: hi.x, observedOn: newest.date };
}

export function cleanDailySeries(
  input: DailyPoint[],
  options: CleanOptions = DEFAULT_CLEAN_OPTIONS
): CleanResult {
  const sorted = input
    .filter((p) => Number.isFinite(p.price) && p.price > 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  let history: Accepted[] = [];
  let pending: { start: string; level: number; prints: Accepted[] } | null = null;
  let rejected = 0;
  const confirmedMoves: CleanResult['confirmedMoves'] = [];
  const points: CleanPoint[] = [];

  /** Accepted prints that still count on `day`: at most `window`, none older than `maxAgeDays`. */
  const windowOn = (day: number): Accepted[] => {
    const tail = history.slice(-options.window);
    const recent = tail.filter((h) => day - h.day <= options.maxAgeDays);
    return recent.length > 0 ? recent : tail.slice(-1);
  };

  for (const p of sorted) {
    const print: Accepted = { date: p.date, day: dayNum(p.date), x: Math.log(p.price) };
    if (history.length === 0) {
      history.push(print);
    } else {
      const ref = medianPrint(windowOn(print.day)).x;
      if (Math.abs(print.x - ref) <= options.maxDeviation) {
        history.push(print);
        pending = null;
      } else if (pending && Math.abs(print.x - pending.level) <= options.tolerance) {
        pending.prints.push(print);
        if (print.day - dayNum(pending.start) >= options.confirmDays) {
          confirmedMoves.push({ date: p.date, direction: pending.level > ref ? 1 : -1 });
          history = [...pending.prints];
          pending = null;
        } else {
          rejected++;
        }
      } else {
        pending = { start: p.date, level: print.x, prints: [print] };
        rejected++;
      }
    }
    const reported = medianPrint(windowOn(print.day));
    points.push({
      date: p.date,
      price: Math.round(Math.exp(reported.x) * 100) / 100,
      observedOn: reported.observedOn,
    });
  }

  let lowConfidenceFrom: string | null = null;
  for (let i = 1; i < confirmedMoves.length && lowConfidenceFrom === null; i++) {
    for (let j = i - 1; j >= 0; j--) {
      const gap = dayNum(confirmedMoves[i].date) - dayNum(confirmedMoves[j].date);
      if (gap > options.flipWindowDays) break;
      if (confirmedMoves[i].direction !== confirmedMoves[j].direction) {
        lowConfidenceFrom = confirmedMoves[i].date;
        break;
      }
    }
  }

  return {
    points,
    rejected,
    confirmedMoves,
    lowConfidence: lowConfidenceFrom !== null,
    lowConfidenceFrom,
  };
}
