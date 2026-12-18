import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';
import { missingBasisColumns } from '../../services/deals/savedDealColumns';

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

/**
 * Deal crawl snapshots, review queue and match feedback.
 * Reserved migration ids: 260–279. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */
export const dealsMigrations: Migration[] = [
  {
    id: 260,
    name: 'deal_feed_snapshots',
    up: async (db) => {
      // The last crawl that finished cleanly, per feed. Readers browse it while
      // a new crawl revalidates, however old it is; its age is always shown.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS deal_feed_snapshots (
           cache_key TEXT PRIMARY KEY,
           game TEXT NOT NULL,
           card_id TEXT,
           started_at INTEGER NOT NULL,
           completed_at INTEGER NOT NULL,
           scan_mode TEXT NOT NULL,
           crawl_trigger TEXT NOT NULL,
           truncated INTEGER NOT NULL DEFAULT 0,
           listings_scanned INTEGER NOT NULL DEFAULT 0,
           listings_fetched INTEGER NOT NULL DEFAULT 0,
           tally_json TEXT NOT NULL,
           deals_json TEXT NOT NULL
         )`
      );
    },
    down: async () => {
      // Snapshots are a cache, but down migrations never drop tables here.
    },
  },
  {
    id: 261,
    name: 'deal_match_feedback',
    up: async (db) => {
      // One reviewed match per person and listing: confirmed, or rejected with
      // a reason. card_json keeps the catalog print it was matched to so the
      // precision benchmark can replay the pair against the current matcher.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS deal_match_feedback (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           user_id INTEGER NOT NULL,
           game TEXT NOT NULL,
           ebay_listing_id TEXT NOT NULL,
           card_id TEXT NOT NULL,
           verdict TEXT NOT NULL CHECK (verdict IN ('correct', 'incorrect')),
           reason TEXT,
           listing_title TEXT NOT NULL,
           item_country TEXT,
           card_json TEXT NOT NULL,
           match_confidence REAL,
           feed TEXT,
           created_at TEXT NOT NULL DEFAULT (datetime('now')),
           updated_at TEXT NOT NULL DEFAULT (datetime('now')),
           UNIQUE(user_id, ebay_listing_id)
         )`
      );
      await run(
        db,
        'CREATE INDEX IF NOT EXISTS idx_deal_match_feedback_game ON deal_match_feedback(game, verdict, reason)'
      );
    },
    down: async () => {
      // Reviewed matches are user data: never dropped.
    },
  },
  {
    id: 262,
    name: 'deal_listing_sightings',
    up: async (db) => {
      // Which listing id last carried a seller's item, so a relist of the same
      // card under a new id is recognised instead of counted as a new listing.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS deal_listing_sightings (
           fingerprint TEXT PRIMARY KEY,
           game TEXT NOT NULL,
           listing_id TEXT NOT NULL,
           first_listing_id TEXT NOT NULL,
           first_seen_at INTEGER NOT NULL,
           last_seen_at INTEGER NOT NULL,
           relist_count INTEGER NOT NULL DEFAULT 0
         )`
      );
      await run(
        db,
        'CREATE INDEX IF NOT EXISTS idx_deal_listing_sightings_seen ON deal_listing_sightings(last_seen_at)'
      );
    },
    down: async () => {
      // Sightings are a cache, but down migrations never drop tables here.
    },
  },
  {
    id: 263,
    name: 'saved_deal_basis',
    up: async (db) => {
      // What a saved listing was compared with (raw, or a company and grade)
      // and its names, so a saved slab is never set against the raw price.
      // Nullable columns only; rows saved earlier keep every value they had.
      const columns = await new Promise<string[]>((resolve, reject) => {
        db.all('PRAGMA table_info(saved_ebay_deals)', (err, rows: Array<{ name: string }>) =>
          err ? reject(err) : resolve(rows.map((row) => row.name))
        );
      });
      if (columns.length === 0) return;
      for (const statement of missingBasisColumns(columns)) await run(db, statement);
    },
    down: async () => {
      // Saved deals are user data: columns are never dropped.
    },
  },
];
