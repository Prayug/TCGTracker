/**
 * PSA 10 slab top movers: the graded basis of the shared mover selection,
 * read from graded_price_history (a sold-price guide, not asks).
 */

import type { MoverGame } from './moverFeeds';
import {
  getMovers,
  type MoverDeps,
  type MoverEntry,
  type MoversResponse,
} from './moverSummaryService';

export { calendarDaysBetween, minSpanDaysForPeriod } from './topMoversQuality';
export { slabSeriesKey as seriesKey } from './moverFeeds';

export type SlabMoverEntry = MoverEntry;
export type SlabTopMoversResult = MoversResponse;

/** Unknown product ids are compatible; two known ids must match. */
export function productIdsMatch(a?: string | number | null, b?: string | number | null): boolean {
  if (a == null || b == null || a === '' || b === '') return true;
  return String(a) === String(b);
}

export function seriesHasSingleProduct(
  points: Array<{ productId?: string | number | null }>
): boolean {
  const ids = new Set(
    points
      .map((p) => p.productId)
      .filter((id) => id != null && id !== '')
      .map(String)
  );
  return ids.size <= 1;
}

export async function getSlabTopMovers(
  days: number,
  limit: number,
  options: { game?: MoverGame; minPrice?: number | null } = {},
  deps?: MoverDeps
): Promise<SlabTopMoversResult> {
  return getMovers(
    {
      game: options.game ?? 'pokemon',
      basis: 'psa10',
      days,
      limit,
      minPrice: options.minPrice ?? null,
    },
    deps
  );
}
