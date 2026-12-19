/**
 * Remembers which listing id carried each seller's item, so a card that ends
 * unsold and comes back under a new listing id is shown as a relist and not as
 * a newly found deal.
 */
import { dbGet, dbRun } from '../../db/promisified';
import { logger } from '../../utils/logger';
import { applySighting, itemFingerprint, type SightingRecord } from './listingIdentity';

interface SightingRow {
  fingerprint: string;
  listing_id: string;
  first_listing_id: string;
  first_seen_at: number;
  last_seen_at: number;
  relist_count: number;
}

const memory = new Map<string, SightingRecord>();
const MEMORY_MAX = 20_000;
let warned = false;

function warnOnce(error: unknown): void {
  if (warned) return;
  warned = true;
  logger.warn('Deal listing sightings unavailable', { error: (error as Error).message });
}

async function load(fingerprint: string): Promise<SightingRecord | null> {
  const cached = memory.get(fingerprint);
  if (cached) return cached;
  try {
    const row = await dbGet<SightingRow>(
      'SELECT * FROM deal_listing_sightings WHERE fingerprint = ?',
      [fingerprint]
    );
    if (!row) return null;
    return {
      fingerprint: row.fingerprint,
      listingId: row.listing_id,
      firstListingId: row.first_listing_id,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      relistCount: row.relist_count,
    };
  } catch (error) {
    warnOnce(error);
    return null;
  }
}

/**
 * Record that a matched listing was seen. Returns what is known about the item,
 * or null when the listing has no seller to tie it to.
 */
export async function recordSighting(input: {
  game: string;
  listingId: string;
  sellerUsername: string | null;
  listingTitle: string;
  cardId: string;
  gradeLabel: string;
  seenAt: number;
}): Promise<SightingRecord | null> {
  const fingerprint = itemFingerprint(input);
  if (!fingerprint) return null;
  const previous = await load(fingerprint);
  const next = applySighting(previous, {
    fingerprint,
    listingId: input.listingId,
    seenAt: input.seenAt,
  });
  if (memory.size >= MEMORY_MAX) memory.clear();
  memory.set(fingerprint, next);
  try {
    await dbRun(
      `INSERT INTO deal_listing_sightings (
         fingerprint, game, listing_id, first_listing_id, first_seen_at, last_seen_at, relist_count
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(fingerprint) DO UPDATE SET
         listing_id = excluded.listing_id,
         last_seen_at = excluded.last_seen_at,
         relist_count = excluded.relist_count`,
      [
        fingerprint,
        input.game,
        next.listingId,
        next.firstListingId,
        next.firstSeenAt,
        next.lastSeenAt,
        next.relistCount,
      ]
    );
  } catch (error) {
    warnOnce(error);
  }
  return next;
}

export function resetSightingsForTests(): void {
  memory.clear();
  warned = false;
}
