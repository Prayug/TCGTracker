/** Time-axis ticks for observed-price charts. Times are UTC milliseconds; nothing reads a clock. */

const DAY = 86_400_000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface TimeTick {
  t: number;
  label: string;
  /** How the label sits on its tick so the first and last are never clipped. */
  anchor: 'start' | 'middle' | 'end';
}

/** Spans up to this many days are labelled by day; longer ones by month. */
export const DAY_LABEL_SPAN = 70;

function dayLabel(t: number): string {
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * Ticks for the span `tMin`..`tMax`.
 *
 * Up to 70 days: whole days labelled month and day ("Nov 3"), evenly spaced,
 * never two with the same label, the first on the first day (label starts at
 * the tick) and the last on the last day (label ends at the tick).
 *
 * Longer: month starts labelled by month name, with the year on the first
 * tick and on every January ("Jan 2027"), so a label is never mistaken for a
 * day number. Every label carries the year when ticks are six months apart.
 */
export function timeTicks(tMin: number, tMax: number, maxTicks = 5): TimeTick[] {
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return [];
  if (!(tMax > tMin)) return [{ t: tMin, label: dayLabel(tMin), anchor: 'middle' }];
  const spanDays = Math.round((tMax - tMin) / DAY);
  if (spanDays <= DAY_LABEL_SPAN) {
    const count = Math.max(2, Math.min(Math.floor(maxTicks), spanDays + 1));
    const ticks: TimeTick[] = [];
    for (let i = 0; i < count; i += 1) {
      const last = i === count - 1;
      const t = last ? tMax : tMin + Math.round((spanDays * i) / (count - 1)) * DAY;
      const label = dayLabel(t);
      if (ticks.some((k) => k.label === label)) {
        // The last day always keeps its tick; an interior duplicate gives way.
        if (last)
          ticks.splice(
            ticks.findIndex((k) => k.label === label),
            1
          );
        else continue;
      }
      ticks.push({ t, label, anchor: i === 0 ? 'start' : last ? 'end' : 'middle' });
    }
    return ticks;
  }
  const stepMonths = spanDays > 540 ? 6 : spanDays > 200 ? 2 : 1;
  const ticks: TimeTick[] = [];
  const d = new Date(tMin);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  while (d.getTime() <= tMax) {
    const withYear = stepMonths >= 6 || ticks.length === 0 || d.getUTCMonth() === 0;
    ticks.push({
      t: d.getTime(),
      label: withYear
        ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
        : MONTHS[d.getUTCMonth()],
      anchor: 'middle',
    });
    d.setUTCMonth(d.getUTCMonth() + stepMonths);
  }
  return ticks;
}
