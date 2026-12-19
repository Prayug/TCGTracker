/**
 * The outcome rules the backtests used before the shared label policy, kept
 * only so a research run can measure how much the headline numbers moved.
 * Nothing in the product scores with these.
 */
import { dbAll } from '../../db/promisified';
import { PREDICTION_SOURCES_SQL } from '../../services/predictionSources';
import { addDays } from './policy';
import { SLAB_LABEL_GRADE, SLAB_LABEL_GRADER } from './sources';

export interface LegacyOutcome {
  price: number | null;
  /** Date of the quote the old rule picked. */
  date: string | null;
}

/**
 * Old raw rule: the last mark anywhere from the cutoff through the target, on
 * any feed. A history that ends at the cutoff therefore "resolved" to the
 * entry price itself (a 0% outcome).
 */
export async function legacyRawOutcome(
  uniqueIdentifier: string,
  cutoff: string,
  windowDays: number
): Promise<LegacyOutcome> {
  const rows = await dbAll<{
    date: string;
    marketPrice: number | null;
    price: number | null;
    source: string;
  }>(
    `SELECT date, marketPrice, price, source FROM price_history
     WHERE uniqueIdentifier = ? AND source IN (${PREDICTION_SOURCES_SQL})
       AND date >= ? AND date <= ?
     ORDER BY date ASC`,
    [uniqueIdentifier, cutoff, addDays(cutoff, windowDays)]
  );
  const sourceRank: Record<string, number> = { tcgdex: 0, catalog_fallback: 1, tcgcsv: 2 };
  const byDate = new Map<string, { price: number; rank: number }>();
  for (const r of rows) {
    const price = r.marketPrice ?? r.price;
    if (!price || price <= 0) continue;
    const date = r.date.slice(0, 10);
    const rank = sourceRank[r.source] ?? 9;
    const existing = byDate.get(date);
    if (!existing || rank < existing.rank) byDate.set(date, { price, rank });
  }
  const days = [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (days.length === 0) return { price: null, date: null };
  const [date, last] = days[days.length - 1];
  return { price: last.price, date };
}

/**
 * Old slab rule: the first PSA 10 quote from the target to 14 days after it,
 * from whichever finish sorted first.
 */
export async function legacySlabOutcome(
  cardId: string,
  cutoff: string,
  windowDays: number
): Promise<LegacyOutcome> {
  const target = addDays(cutoff, windowDays);
  const rows = await dbAll<{ price: number; date: string }>(
    `SELECT price, date FROM graded_price_history
     WHERE cardId = ? AND LOWER(grader) = ? AND grade = ? AND price > 0
       AND date >= ? AND date <= ?
     ORDER BY date ASC
     LIMIT 1`,
    [cardId, SLAB_LABEL_GRADER, SLAB_LABEL_GRADE, target, addDays(target, 14)]
  );
  return rows[0]
    ? { price: rows[0].price, date: rows[0].date.slice(0, 10) }
    : { price: null, date: null };
}
