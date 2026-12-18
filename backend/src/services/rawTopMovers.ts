/**
 * Raw (ungraded) top movers. Selection, snapshot choice and storage live in
 * moverSummaryService; this module is the raw-basis entry point.
 *
 * Both endpoints of a series always come from the same feed (never TCGdex
 * today against a catalog price last month), and only from days that are a
 * complete, genuine observation for that feed.
 */

import { parseMoverGame, type MoverGame } from './moverFeeds';
import {
  getMovers,
  type MoverDeps,
  type MoverEntry,
  type MoversResponse,
} from './moverSummaryService';

export type RawMoverEntry = MoverEntry;
export type RawTopMoversResult = MoversResponse;

export interface RawTopMoversOptions {
  game?: MoverGame;
  /** Display floor in dollars; the server floor still applies. */
  minPrice?: number | null;
}

export async function getRawTopMovers(
  days: number,
  limit: number,
  options: RawTopMoversOptions = {},
  deps?: MoverDeps
): Promise<RawTopMoversResult> {
  return getMovers(
    {
      game: options.game ?? 'pokemon',
      basis: 'raw',
      days,
      limit,
      minPrice: options.minPrice ?? null,
    },
    deps
  );
}

export { parseMoverGame };
