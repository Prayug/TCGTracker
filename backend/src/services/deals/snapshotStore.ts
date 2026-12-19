/**
 * The last crawl that finished cleanly, per feed.
 *
 * The in-memory pool only keeps listings for a few hours and empties on a
 * restart, so a reader who opened Deals in the morning used to get an empty
 * page until a new crawl produced something. The snapshot stays until the next
 * clean crawl replaces it and is served with its age, so there is always a
 * last known feed to browse while a crawl revalidates it.
 */
import { dbGet, dbRun } from '../../db/promisified';
import { logger } from '../../utils/logger';
import { normalizeTally, type CrawlTally } from './crawlTally';

export const SNAPSHOT_MAX_DEALS = 1_000;

export interface SnapshotEntry<T> {
  deal: T;
  seenAt: number;
}

export interface FeedSnapshot<T> {
  key: string;
  game: string;
  cardId: string | null;
  startedAt: number;
  completedAt: number;
  scanMode: string;
  trigger: string;
  truncated: boolean;
  listingsScanned: number;
  listingsFetched: number;
  tally: CrawlTally;
  entries: Array<SnapshotEntry<T>>;
}

interface SnapshotRow {
  cache_key: string;
  game: string;
  card_id: string | null;
  started_at: number;
  completed_at: number;
  scan_mode: string;
  crawl_trigger: string;
  truncated: number;
  listings_scanned: number;
  listings_fetched: number;
  tally_json: string;
  deals_json: string;
}

const memory = new Map<string, FeedSnapshot<unknown> | null>();
const loading = new Map<string, Promise<FeedSnapshot<unknown> | null>>();
let warned = false;

function warnOnce(action: string, error: unknown): void {
  if (warned) return;
  warned = true;
  logger.warn(`Deal feed snapshot ${action} failed`, { error: (error as Error).message });
}

function parseRow<T>(row: SnapshotRow): FeedSnapshot<T> | null {
  try {
    const entries = JSON.parse(row.deals_json) as Array<SnapshotEntry<T>>;
    if (!Array.isArray(entries)) return null;
    return {
      key: row.cache_key,
      game: row.game,
      cardId: row.card_id,
      startedAt: row.started_at,
      completedAt: row.completed_at,
      scanMode: row.scan_mode,
      trigger: row.crawl_trigger,
      truncated: row.truncated === 1,
      listingsScanned: row.listings_scanned,
      listingsFetched: row.listings_fetched,
      tally: normalizeTally(JSON.parse(row.tally_json)),
      entries: entries.filter((entry) => entry && entry.deal && Number.isFinite(entry.seenAt)),
    };
  } catch {
    return null;
  }
}

export async function loadFeedSnapshot<T>(key: string): Promise<FeedSnapshot<T> | null> {
  if (memory.has(key)) return memory.get(key) as FeedSnapshot<T> | null;
  let pending = loading.get(key);
  if (!pending) {
    pending = (async () => {
      try {
        const row = await dbGet<SnapshotRow>(
          'SELECT * FROM deal_feed_snapshots WHERE cache_key = ?',
          [key]
        );
        const snapshot = row ? parseRow<unknown>(row) : null;
        // A save that landed while this read was in flight is newer.
        if (!memory.has(key)) memory.set(key, snapshot);
        return memory.get(key) ?? null;
      } catch (error) {
        warnOnce('load', error);
        return null;
      } finally {
        loading.delete(key);
      }
    })();
    loading.set(key, pending);
  }
  return (await pending) as FeedSnapshot<T> | null;
}

export async function saveFeedSnapshot<T extends { dealScore?: number }>(
  snapshot: FeedSnapshot<T>
): Promise<void> {
  const entries = [...snapshot.entries]
    .sort((a, b) => (b.deal.dealScore ?? 0) - (a.deal.dealScore ?? 0))
    .slice(0, SNAPSHOT_MAX_DEALS);
  const stored: FeedSnapshot<T> = { ...snapshot, entries };
  memory.set(snapshot.key, stored as FeedSnapshot<unknown>);
  try {
    await dbRun(
      `INSERT INTO deal_feed_snapshots (
         cache_key, game, card_id, started_at, completed_at, scan_mode, crawl_trigger,
         truncated, listings_scanned, listings_fetched, tally_json, deals_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         started_at = excluded.started_at,
         completed_at = excluded.completed_at,
         scan_mode = excluded.scan_mode,
         crawl_trigger = excluded.crawl_trigger,
         truncated = excluded.truncated,
         listings_scanned = excluded.listings_scanned,
         listings_fetched = excluded.listings_fetched,
         tally_json = excluded.tally_json,
         deals_json = excluded.deals_json`,
      [
        stored.key,
        stored.game,
        stored.cardId,
        stored.startedAt,
        stored.completedAt,
        stored.scanMode,
        stored.trigger,
        stored.truncated ? 1 : 0,
        stored.listingsScanned,
        stored.listingsFetched,
        JSON.stringify(stored.tally),
        JSON.stringify(entries),
      ]
    );
  } catch (error) {
    warnOnce('save', error);
  }
}

export function resetFeedSnapshotsForTests(): void {
  memory.clear();
  loading.clear();
  warned = false;
}
