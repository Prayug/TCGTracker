import type { Database } from 'sqlite3';
import type { Migration } from '../../db/migrationTypes';

/**
 * Research migrations 160–169: label provenance on calibration samples and
 * forward-test results, versioned calibration artifacts and evaluation
 * metadata on backtest runs.
 * All additive and idempotent; nothing is dropped or rewritten.
 */

const run = (db: Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });

const all = <T>(db: Database, sql: string): Promise<T[]> =>
  new Promise((resolve, reject) => {
    db.all(sql, (err, rows) => (err ? reject(err) : resolve((rows || []) as T[])));
  });

async function tableExists(db: Database, table: string): Promise<boolean> {
  const rows = await all<{ name: string }>(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = '${table}'`
  );
  return rows.length > 0;
}

async function addColumnIfMissing(
  db: Database,
  table: string,
  column: string,
  definition: string
): Promise<void> {
  if (!(await tableExists(db, table))) return;
  const columns = await all<{ name: string }>(db, `PRAGMA table_info(${table})`);
  if (columns.some((c) => c.name === column)) return;
  await run(db, `ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

const keepData = async (): Promise<void> => {
  // Rolling back would discard research provenance; the columns and table stay.
};

export const labelMigrations: Migration[] = [
  {
    id: 160,
    name: 'research_calibration_sample_provenance',
    up: async (db) => {
      // Which asset a sample belongs to, when its outcome became known, and
      // which label policy produced it. Legacy rows keep NULL provenance.
      await addColumnIfMissing(db, 'calibration_samples', 'asset', "TEXT NOT NULL DEFAULT 'raw'");
      await addColumnIfMissing(db, 'calibration_samples', 'label_observed_on', 'TEXT');
      await addColumnIfMissing(db, 'calibration_samples', 'label_policy_version', 'TEXT');
    },
    down: keepData,
  },
  {
    id: 161,
    name: 'research_calibration_artifacts',
    up: async (db) => {
      await run(
        db,
        `CREATE TABLE IF NOT EXISTS calibration_artifacts (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           asset TEXT NOT NULL,
           horizon INTEGER NOT NULL,
           version TEXT NOT NULL,
           purpose TEXT NOT NULL DEFAULT 'live',
           is_active INTEGER NOT NULL DEFAULT 0,
           model_json TEXT NOT NULL,
           sample_count INTEGER NOT NULL DEFAULT 0,
           training_cutoff TEXT,
           eligible_label_cutoff TEXT NOT NULL,
           label_policy_version TEXT NOT NULL,
           sample_fingerprint TEXT NOT NULL,
           built_at TEXT NOT NULL,
           UNIQUE(asset, horizon, version, purpose)
         )`
      );
      await run(
        db,
        `CREATE INDEX IF NOT EXISTS idx_calibration_artifacts_active
           ON calibration_artifacts(asset, horizon, is_active)`
      );
    },
    down: keepData,
  },
  {
    id: 162,
    name: 'research_backtest_evaluation_meta',
    up: async (db) => {
      // Label policy, coverage, sample seed and calibration basis for each run.
      await addColumnIfMissing(db, 'backtest_runs', 'evaluation_json', 'TEXT');
      await addColumnIfMissing(db, 'slab_backtest_runs', 'evaluation_json', 'TEXT');
    },
    down: keepData,
  },
  {
    id: 163,
    name: 'research_forward_result_label_policy',
    up: async (db) => {
      // Evaluation date on which the shared label policy first scored a row.
      // Windows that were already filled before then keep their legacy outcome.
      await addColumnIfMissing(db, 'prediction_results', 'label_policy_since', 'TEXT');
      await addColumnIfMissing(db, 'slab_prediction_results', 'label_policy_since', 'TEXT');
    },
    down: keepData,
  },
];
