import { pricing } from '@tcgtracker/shared';

/**
 * `price_history` has no column that says whether a row was read from a
 * provider or copied from the day before (`carryForwardPricesToDate` copies
 * the latest row of every feed onto a missed day). This module recovers that
 * from two facts that are recorded:
 *
 *   1. `sync_runs`: a market day with a completed price update had a real
 *      provider read; a day without one can only hold copies.
 *   2. The row itself: a copy is identical to the row it was copied from, so
 *      its source is the nearest earlier row with the same figures.
 *
 * Pure: no database, no clock.
 */

export interface DailyRow {
  uniqueIdentifier: string;
  source: string;
  date: string;
  price?: number | null;
  marketPrice?: number | null;
  lowPrice?: number | null;
  highPrice?: number | null;
}

export interface CompletedRun {
  id: number;
  /** UTC timestamp the run finished, as stored by SQLite. */
  completedAt: string | null;
}

export interface RowEvidence {
  carriedForward: boolean;
  /** Day the figures were actually read. Equals the row's date for a real read. */
  observedDay: string;
  /** First day of the unbroken run of the same headline figure. */
  valueSinceDay: string;
  ingestionRun: string | null;
  /** When the run that read this row finished. `null` when no run is recorded. */
  firstAvailableAt: string | null;
}

const headline = (row: DailyRow): number | null =>
  row.marketPrice != null ? row.marketPrice : row.price != null ? row.price : null;

const sameFigures = (a: DailyRow, b: DailyRow): boolean =>
  headline(a) === headline(b) &&
  (a.lowPrice ?? null) === (b.lowPrice ?? null) &&
  (a.highPrice ?? null) === (b.highPrice ?? null);

const sqliteToIso = (value: string | null): string | null =>
  value == null ? null : /^\d{4}-\d{2}-\d{2} /.test(value) ? `${value.replace(' ', 'T')}Z` : value;

export const rowEvidenceKey = (row: {
  uniqueIdentifier: string;
  source: string;
  date: string;
}): string => `${row.uniqueIdentifier}\u0001${row.source}\u0001${row.date}`;

/**
 * Evidence for every row, keyed by `rowEvidenceKey`.
 *
 * - Copy and guide feeds (`catalog_fallback`, `pricecharting_*`) restate a
 *   figure they hold; an identical row adds no new reading, so the figure is
 *   dated to the first day of its run.
 * - Direct and relay feeds: a row on a day with a completed run is a real
 *   read. A row on a day without one is a copy, dated to the nearest earlier
 *   row with the same figures. That is usually the day before, but a later
 *   backfill can land real rows between a copy and its source, so the search
 *   goes back until the figures match.
 * - Run records only prove anything from the first recorded run onward;
 *   earlier rows, or a database with no run records, are taken as reads.
 */
export function annotateDailyRows(
  rows: readonly DailyRow[],
  completedRuns: ReadonlyMap<string, CompletedRun>
): Map<string, RowEvidence> {
  const series = new Map<string, DailyRow[]>();
  for (const row of rows) {
    const key = `${row.uniqueIdentifier}\u0001${row.source}`;
    const list = series.get(key);
    if (list) list.push(row);
    else series.set(key, [row]);
  }
  const runDays = Array.from(completedRuns.keys()).sort();
  const firstRunDay: string | null = runDays.length > 0 ? runDays[0] : null;

  const out = new Map<string, RowEvidence>();
  series.forEach((list) => {
    const sorted = [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const descriptor = pricing.LEGACY_FEEDS[sorted[0].source];
    const restating =
      descriptor != null && (descriptor.feedClass === 'copy' || descriptor.feedClass === 'guide');

    const observedDays: string[] = [];
    let valueSinceDay = sorted[0].date;
    for (let index = 0; index < sorted.length; index++) {
      const row = sorted[index];
      const previous = index > 0 ? sorted[index - 1] : null;
      if (previous != null && headline(previous) !== headline(row)) valueSinceDay = row.date;
      const run = completedRuns.get(row.date) ?? null;

      let carriedForward = false;
      let observedDay = row.date;
      if (restating) {
        if (previous != null && sameFigures(previous, row)) {
          carriedForward = true;
          observedDay = observedDays[index - 1];
        }
      } else if (firstRunDay != null && row.date >= firstRunDay && run == null) {
        carriedForward = true;
        let source = index - 1;
        while (source >= 0 && !sameFigures(sorted[source], row)) source -= 1;
        if (source >= 0) observedDay = observedDays[source];
        else if (index > 0) observedDay = observedDays[index - 1];
      }

      observedDays.push(observedDay);
      out.set(rowEvidenceKey(row), {
        carriedForward,
        observedDay,
        valueSinceDay,
        ingestionRun: !carriedForward && run ? `sync_runs:${run.id}` : null,
        firstAvailableAt: !carriedForward && run ? sqliteToIso(run.completedAt) : null,
      });
    }
  });
  return out;
}
