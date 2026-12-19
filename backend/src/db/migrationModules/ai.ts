import type { Database } from 'sqlite3';
import type { Migration } from '../migrationTypes';

/**
 * AI explanations, evidence and caches.
 * Reserved migration ids: 340–359. Add entries in ascending id order.
 * Migrations must be idempotent (CREATE ... IF NOT EXISTS, column checks) and
 * must never drop or rewrite existing user data.
 */

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, (err) => (err ? reject(err) : resolve())));

const columnsOf = (db: Database, table: string): Promise<string[]> =>
  new Promise((resolve, reject) =>
    db.all(`PRAGMA table_info(${table})`, (err, rows: Array<{ name: string }>) =>
      err ? reject(err) : resolve((rows || []).map((row) => row.name))
    )
  );

async function addColumns(db: Database, table: string, columns: Array<[string, string]>) {
  const existing = new Set(await columnsOf(db, table));
  for (const [name, definition] of columns) {
    if (!existing.has(name)) await run(db, `ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

/**
 * Where a stored signal came from and how often it was repeated. One
 * `external_market_signals` row is one story; every outlet, repost or copy
 * that carried it is a row in `external_signal_sources`.
 */
const SIGNAL_PROVENANCE_COLUMNS: Array<[string, string]> = [
  // Hash of the normalized headline and entity: the identity of the story.
  ['story_key', 'TEXT'],
  // When the source says it was published. NULL when the source gave no date.
  ['published_at', 'TEXT'],
  // 'exact' | 'day' | 'approximate': how much of published_at is real.
  ['published_precision', 'TEXT'],
  ['first_seen_at', 'TEXT'],
  ['last_seen_at', 'TEXT'],
  ['entity_type', 'TEXT'],
  ['entity_key', 'TEXT'],
  // Every outlet or account that carried the story, copies included.
  ['source_count', 'INTEGER NOT NULL DEFAULT 1'],
  // Sources that count as separate voices once copies are removed.
  ['independent_source_count', 'INTEGER NOT NULL DEFAULT 1'],
  // Independent sources leaning each way; both non-zero means they disagree.
  ['positive_sources', 'INTEGER NOT NULL DEFAULT 0'],
  ['negative_sources', 'INTEGER NOT NULL DEFAULT 0'],
  // 1 when the same text arrived repeatedly from one account or many copies.
  ['repetition_flag', 'INTEGER NOT NULL DEFAULT 0'],
];

export const aiMigrations: Migration[] = [
  {
    id: 340,
    name: 'ai_output_cache',
    up: async (db) => {
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS ai_output_cache (
           cache_key TEXT PRIMARY KEY,
           task TEXT NOT NULL,
           scope TEXT NOT NULL,
           schema_version TEXT NOT NULL,
           input_version TEXT NOT NULL,
           provider TEXT NOT NULL,
           mode TEXT NOT NULL CHECK (mode IN ('model', 'deterministic')),
           result_json TEXT NOT NULL,
           created_at INTEGER NOT NULL,
           expires_at INTEGER NOT NULL
         )`
      );
      await run(
        db,
        'CREATE INDEX IF NOT EXISTS idx_ai_output_cache_expires ON ai_output_cache(expires_at)'
      );
    },
    down: async (db) => {
      await run(db, 'DROP TABLE IF EXISTS ai_output_cache');
    },
  },
  {
    id: 341,
    name: 'ai_run_log',
    up: async (db) => {
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS ai_run_log (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           task TEXT NOT NULL,
           user_id INTEGER,
           mode TEXT NOT NULL CHECK (mode IN ('model', 'deterministic')),
           fallback_reason TEXT,
           provider TEXT,
           model TEXT,
           latency_ms INTEGER NOT NULL,
           accepted_claims INTEGER NOT NULL,
           withheld_claims INTEGER NOT NULL,
           withheld_codes TEXT NOT NULL DEFAULT '[]',
           input_version TEXT NOT NULL,
           cached INTEGER NOT NULL DEFAULT 0,
           created_at TEXT NOT NULL
         )`
      );
      await run(
        db,
        'CREATE INDEX IF NOT EXISTS idx_ai_run_log_task_created ON ai_run_log(task, created_at)'
      );
    },
    down: async (db) => {
      await run(db, 'DROP TABLE IF EXISTS ai_run_log');
    },
  },
  {
    id: 342,
    name: 'external_signal_provenance',
    up: async (db) => {
      // The base schema normally creates this table before migrations run. If
      // it has not, create the same shape so the columns below always land.
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS external_market_signals (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           card_id TEXT,
           source_url TEXT,
           source_type TEXT,
           title TEXT,
           summary TEXT,
           sentiment_score INTEGER DEFAULT 0,
           relevance_score INTEGER DEFAULT 0,
           risk_type TEXT,
           card_name TEXT,
           set_name TEXT,
           created_at TEXT DEFAULT (datetime('now')),
           expires_at TEXT
         )`
      );
      await addColumns(db, 'external_market_signals', SIGNAL_PROVENANCE_COLUMNS);
      await run(
        db,
        'CREATE INDEX IF NOT EXISTS idx_external_signals_story ON external_market_signals(story_key)'
      );
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS external_signal_sources (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           signal_id INTEGER NOT NULL,
           -- Canonical link, or NULL when the source does not permit storing one.
           url TEXT,
           url_key TEXT NOT NULL,
           source_type TEXT NOT NULL,
           outlet TEXT NOT NULL,
           author_key TEXT,
           published_at TEXT,
           published_precision TEXT,
           sentiment_score INTEGER NOT NULL DEFAULT 0,
           -- 1 when this source repeats another one's words rather than adding a voice.
           is_copy INTEGER NOT NULL DEFAULT 0,
           first_seen_at TEXT NOT NULL,
           last_seen_at TEXT NOT NULL,
           times_seen INTEGER NOT NULL DEFAULT 1,
           UNIQUE (signal_id, url_key),
           FOREIGN KEY (signal_id) REFERENCES external_market_signals(id) ON DELETE CASCADE
         )`
      );
      await run(
        db,
        'CREATE INDEX IF NOT EXISTS idx_external_signal_sources_signal ON external_signal_sources(signal_id)'
      );
    },
    // Added columns stay: SQLite cannot drop them safely and they hold no user data.
    down: async (db) => {
      await run(db, 'DROP TABLE IF EXISTS external_signal_sources');
    },
  },
];
