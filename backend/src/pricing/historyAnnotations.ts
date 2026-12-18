import {
  annotateDailyRows,
  rowEvidenceKey,
  type CompletedRun,
  type DailyRow,
} from './carryForward';
import { loadCompletedRuns } from './observationStore';
import { getCardQuote, summarize, type QuoteClock, type QuoteSummary } from './quoteService';
import type { pricing } from '@tcgtracker/shared';
import { logger } from '../utils/logger';

/**
 * Additions to the chart history response: each row says which finish it
 * prices and whether it is a real read or a restated figure, and the response
 * carries the resolved quote for the same print so the headline above a chart
 * and the chart agree by construction.
 */

export interface HistoryRowLike extends DailyRow {
  subTypeName?: string | null;
}

export interface HistoryRowAnnotation {
  /** Finish the row prices. Relay rows store no subtype; the mapping names it. */
  subTypeName: string;
  /** True when the row restates an earlier figure instead of reading a new one. */
  carriedForward: boolean;
  /** Day the figure was actually read. Equals `date` for a real read. */
  observedDay: string;
}

/** Pure: rows of one print, annotated. Order is preserved. */
export function annotateHistoryRows<T extends HistoryRowLike>(
  rows: readonly T[],
  variantKey: string,
  completedRuns: ReadonlyMap<string, CompletedRun>
): Array<T & HistoryRowAnnotation> {
  const daily = rows.map((row) => ({ ...row, date: String(row.date).slice(0, 10) }));
  const evidence = annotateDailyRows(daily, completedRuns);
  return rows.map((row, index) => {
    const found = evidence.get(rowEvidenceKey(daily[index]));
    return {
      ...row,
      subTypeName: row.subTypeName && row.subTypeName.trim() !== '' ? row.subTypeName : variantKey,
      carriedForward: found?.carriedForward ?? false,
      observedDay: found?.observedDay ?? daily[index].date,
    };
  });
}

export interface HistoryQuote {
  quote: QuoteSummary;
  receipt: pricing.QuoteReceipt;
}

export async function describeHistory<T extends HistoryRowLike>(
  rows: readonly T[],
  print: { cardId?: string | null; variantKey: string },
  clock: QuoteClock
): Promise<{ priceHistory: Array<T & HistoryRowAnnotation>; quote: HistoryQuote | null }> {
  const firstDay = rows.reduce<string | null>((earliest, row) => {
    const day = String(row.date).slice(0, 10);
    return earliest == null || day < earliest ? day : earliest;
  }, null);
  const runs = firstDay ? await loadCompletedRuns(firstDay) : new Map<string, CompletedRun>();
  const priceHistory = annotateHistoryRows(rows, print.variantKey, runs);

  let quote: HistoryQuote | null = null;
  if (print.cardId) {
    try {
      const result = await getCardQuote(
        { game: 'pokemon', cardId: print.cardId, finish: print.variantKey, purpose: 'market_mark' },
        clock
      );
      if (result) quote = { quote: summarize(result), receipt: result.receipt };
    } catch (error) {
      // The chart still renders; it just has no resolved headline to show.
      logger.warn('Quote for price history failed', {
        cardId: print.cardId,
        error: (error as Error).message,
      });
    }
  }
  return { priceHistory, quote };
}
