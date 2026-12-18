/**
 * Builds the compact sample database from a read-only source database.
 *
 * The output keeps the source schema exactly (tables, indexes, triggers, views
 * and the migration ledger) and copies rows unchanged, so anything the app
 * computes from the sample is computed from real observations. Selection is a
 * pure function of the source and the spec: no clock, no randomness. The
 * fingerprint is a hash of the logical content, so two builds from the same
 * source can be compared without relying on SQLite's page layout.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sqlite3 from 'sqlite3';
import { isIsolatedDatabasePath } from '../isolated/isolation';
import { DEFAULT_SAMPLE_SPEC, PERSONAL_TABLES, type SampleSpec } from './sampleSpec';

export interface SampleBuildResult {
  outputPath: string;
  bytes: number;
  rowCounts: Record<string, number>;
  fingerprint: string;
  selection: { prints: number; cohortPrints: number; cards: number; latestDate: string | null };
}

interface MasterRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

const quote = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`;

const realPathOrSelf = (p: string): string => {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    // The output file does not exist yet: resolve its directory instead.
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
};

/**
 * Both ends must be isolated locations. The live database is never a valid
 * source: take a snapshot first and point this at the snapshot.
 */
export function assertSamplePaths(sourcePath: string, outputPath: string): void {
  const source = realPathOrSelf(sourcePath);
  const output = realPathOrSelf(outputPath);
  if (!isIsolatedDatabasePath(source) || !isIsolatedDatabasePath(path.resolve(sourcePath))) {
    throw new Error(
      `Refusing to read "${sourcePath}": the source must be a snapshot under an .isolated/ directory or the temp directory, never the live database.`
    );
  }
  if (!isIsolatedDatabasePath(output) || !isIsolatedDatabasePath(path.resolve(outputPath))) {
    throw new Error(
      `Refusing to write "${outputPath}": the output must be under an .isolated/ directory or the temp directory.`
    );
  }
  if (source === output) {
    throw new Error('Source and output are the same file.');
  }
  if (!fs.existsSync(source)) {
    throw new Error(`No source database at "${sourcePath}".`);
  }
  const wal = `${source}-wal`;
  if (fs.existsSync(wal) && fs.statSync(wal).size > 0) {
    throw new Error(
      `"${sourcePath}" has a non-empty write-ahead log, so reading the main file alone could miss committed rows. Checkpoint it or take a fresh snapshot first.`
    );
  }
}

class Db {
  constructor(private readonly handle: sqlite3.Database) {}

  static open(file: string): Promise<Db> {
    return new Promise((resolve, reject) => {
      const handle = new sqlite3.Database(
        file,
        sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE | sqlite3.OPEN_URI,
        (err) => (err ? reject(err) : resolve(new Db(handle)))
      );
    });
  }

  run(sql: string, params: unknown[] = []): Promise<number> {
    return new Promise((resolve, reject) => {
      this.handle.run(sql, params, function (err) {
        if (err) reject(new Error(`${err.message} (${sql.replace(/\s+/g, ' ').slice(0, 160)})`));
        else resolve(this.changes);
      });
    });
  }

  all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return new Promise((resolve, reject) => {
      this.handle.all(sql, params, (err, rows) =>
        err ? reject(new Error(`${err.message} (${sql.slice(0, 160)})`)) : resolve(rows as T[])
      );
    });
  }

  each(sql: string, onRow: (row: Record<string, unknown>) => void): Promise<number> {
    return new Promise((resolve, reject) => {
      this.handle.each(
        sql,
        [],
        (err, row) => {
          if (!err) onRow(row as Record<string, unknown>);
        },
        (err, count) => (err ? reject(err) : resolve(count))
      );
    });
  }

  close(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.handle.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

const placeholders = (items: unknown[]): string => items.map(() => '?').join(', ');

async function tableExists(db: Db, name: string): Promise<boolean> {
  const rows = await db.all<{ n: number }>(
    `SELECT COUNT(*) AS n FROM src.sqlite_master WHERE type = 'table' AND name = ?`,
    [name]
  );
  return (rows[0]?.n ?? 0) > 0;
}

async function latestDates(db: Db, table: string, count: number): Promise<string[]> {
  if (count <= 0) return [];
  // Walks the date index backwards instead of grouping the whole table.
  const dates: string[] = [];
  let before: string | null = null;
  while (dates.length < count) {
    const rows: Array<{ d: string | null }> = await db.all<{ d: string | null }>(
      before
        ? `SELECT MAX(date) AS d FROM src.${quote(table)} WHERE date < ?`
        : `SELECT MAX(date) AS d FROM src.${quote(table)}`,
      before ? [before] : []
    );
    const next: string | null = rows[0]?.d ?? null;
    if (!next) break;
    dates.push(next);
    before = next;
  }
  return dates;
}

/** Hash of the schema and every row of every table, in a stable order. */
export async function fingerprintDatabase(
  file: string
): Promise<{ fingerprint: string; rowCounts: Record<string, number> }> {
  const db = await Db.open(`file:${encodeURI(path.resolve(file))}?mode=ro`);
  try {
    const hash = crypto.createHash('sha256');
    const master = await db.all<MasterRow>(
      `SELECT type, name, tbl_name, sql FROM sqlite_master
       WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`
    );
    for (const row of master) hash.update(`${row.type}\u0000${row.name}\u0000${row.sql ?? ''}\n`);

    const rowCounts: Record<string, number> = {};
    for (const table of master.filter((m) => m.type === 'table')) {
      const columns = await db.all<{ name: string }>(`PRAGMA table_info(${quote(table.name)})`);
      const order = columns.map((_, index) => index + 1).join(', ');
      hash.update(`\u0001${table.name}\n`);
      rowCounts[table.name] = await db.each(
        `SELECT * FROM ${quote(table.name)} ORDER BY ${order}`,
        (row) => hash.update(`${JSON.stringify(Object.values(row))}\n`)
      );
    }
    return { fingerprint: hash.digest('hex'), rowCounts };
  } finally {
    await db.close();
  }
}

export async function buildSampleDatabase(options: {
  sourcePath: string;
  outputPath: string;
  spec?: SampleSpec;
  log?: (message: string) => void;
}): Promise<SampleBuildResult> {
  const spec = options.spec ?? DEFAULT_SAMPLE_SPEC;
  const log = options.log ?? (() => undefined);
  assertSamplePaths(options.sourcePath, options.outputPath);
  const source = realPathOrSelf(options.sourcePath);
  const output = path.resolve(options.outputPath);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    fs.rmSync(`${output}${suffix}`, { force: true });
  }

  const db = await Db.open(output);
  try {
    await db.run('PRAGMA page_size = 4096');
    await db.run('PRAGMA journal_mode = OFF');
    await db.run('PRAGMA synchronous = OFF');
    await db.run('PRAGMA temp_store = MEMORY');
    await db.run(`ATTACH DATABASE ? AS src`, [`file:${encodeURI(source)}?mode=ro&immutable=1`]);

    const master = await db.all<MasterRow>(
      `SELECT type, name, tbl_name, sql FROM src.sqlite_master
       WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY rowid`
    );
    const tables = master.filter((m) => m.type === 'table');
    for (const table of tables) await db.run(table.sql as string);
    const has = new Set(tables.map((t) => t.name));

    // ---- selection --------------------------------------------------------
    await db.run('CREATE TEMP TABLE sel_uid (u TEXT PRIMARY KEY) WITHOUT ROWID');
    await db.run('CREATE TEMP TABLE sel_cohort (u TEXT PRIMARY KEY) WITHOUT ROWID');
    await db.run('CREATE TEMP TABLE sel_card (c TEXT PRIMARY KEY) WITHOUT ROWID');
    await db.run('CREATE TEMP TABLE sel_history_uid (u TEXT PRIMARY KEY) WITHOUT ROWID');

    const cardIds = spec.cards.map((c) => c.cardId);
    if (has.has('card_mappings')) {
      await db.run(
        `INSERT OR IGNORE INTO sel_uid
         SELECT uniqueIdentifier FROM src.card_mappings
         WHERE setId IN (${placeholders(spec.sets)})
            OR catalogSetId IN (${placeholders(spec.sets)})
            OR cardId IN (${placeholders(cardIds)})`,
        [...spec.sets, ...spec.sets, ...cardIds]
      );
    }
    // Slab, population and prediction rows are keyed by catalog card id. Legacy
    // product-keyed duplicates of a set's mappings keep their raw history (via
    // sel_uid) but not a second copy of the slab tables.
    for (const cardId of cardIds)
      await db.run('INSERT OR IGNORE INTO sel_card VALUES (?)', [cardId]);
    if (has.has('catalog_cards')) {
      await db.run(
        `INSERT OR IGNORE INTO sel_card
         SELECT cardId FROM src.catalog_cards WHERE setId IN (${placeholders(spec.sets)})`,
        spec.sets
      );
    }

    const rawTail = has.has('price_history')
      ? await latestDates(db, 'price_history', spec.catalogTailDates)
      : [];
    const canonicalTail = has.has('canonical_price_history')
      ? await latestDates(db, 'canonical_price_history', spec.catalogTailDates)
      : [];
    const latestDate = rawTail[0] ?? null;

    if (latestDate && spec.cohortStride > 0) {
      await db.run(
        `INSERT OR IGNORE INTO sel_cohort
         SELECT u FROM (
           SELECT u, ROW_NUMBER() OVER (ORDER BY u) AS rn FROM (
             SELECT DISTINCT uniqueIdentifier AS u FROM src.price_history
             WHERE date = ? AND COALESCE(marketPrice, price, 0) >= ?
               AND uniqueIdentifier IS NOT NULL AND TRIM(uniqueIdentifier) <> ''
           )
         ) WHERE rn % ? = 0`,
        [latestDate, spec.cohortMinPrice, spec.cohortStride]
      );
    }
    await db.run('INSERT OR IGNORE INTO sel_history_uid SELECT u FROM sel_uid');
    await db.run('INSERT OR IGNORE INTO sel_history_uid SELECT u FROM sel_cohort');

    // ---- copy -------------------------------------------------------------
    const copied = new Set<string>();
    const copy = async (table: string, where = '', params: unknown[] = []): Promise<void> => {
      if (!has.has(table)) return;
      const columns = await db.all<{ name: string }>(`PRAGMA table_info(${quote(table)})`);
      const order = columns.map((_, index) => index + 1).join(', ');
      const changes = await db.run(
        `INSERT OR IGNORE INTO main.${quote(table)}
         SELECT * FROM src.${quote(table)} ${where} ORDER BY ${order}`,
        params
      );
      copied.add(table);
      log(`  ${table}: +${changes}`);
    };

    for (const table of [
      'migrations',
      'catalog_cards',
      'card_mappings',
      'set_id_aliases',
      'pc_set_mappings',
      'onepiece_catalog',
      'price_snapshots',
      'sync_runs',
      'calibration_model',
      'backtest_runs',
      'slab_backtest_runs',
      'prediction_runs',
      'slab_prediction_runs',
      'data_quality_checks',
    ]) {
      await copy(table);
    }

    const inHistory = 'uniqueIdentifier IN (SELECT u FROM sel_history_uid)';
    await copy('price_history', `WHERE ${inHistory}`);
    if (rawTail.length) {
      await copy('price_history', `WHERE date IN (${placeholders(rawTail)})`, rawTail);
    }
    await copy('canonical_price_history', `WHERE ${inHistory}`);
    if (canonicalTail.length) {
      await copy(
        'canonical_price_history',
        `WHERE date IN (${placeholders(canonicalTail)})`,
        canonicalTail
      );
    }

    if (has.has('onepiece_price_history') && has.has('onepiece_catalog')) {
      const numbers = spec.onePieceNumbers.map((n) => n.cardSetId);
      await copy(
        'onepiece_price_history',
        `WHERE catalogId IN (
           SELECT catalogId FROM src.onepiece_catalog WHERE cardSetId IN (${placeholders(numbers)})
         )`,
        numbers
      );
      if (spec.onePieceCohortStride > 0) {
        await copy(
          'onepiece_price_history',
          `WHERE catalogId IN (
             SELECT catalogId FROM (
               SELECT catalogId, ROW_NUMBER() OVER (ORDER BY catalogId) AS rn
               FROM src.onepiece_catalog
             ) WHERE rn % ? = 0
           )`,
          [spec.onePieceCohortStride]
        );
      }
      if (spec.onePieceTailPerPrint > 0) {
        await copy(
          'onepiece_price_history',
          `WHERE (catalogId, date) IN (
             SELECT catalogId, date FROM (
               SELECT catalogId, date,
                      DENSE_RANK() OVER (PARTITION BY catalogId ORDER BY date DESC) AS recency
               FROM src.onepiece_price_history
             ) WHERE recency <= ?
           )`,
          [spec.onePieceTailPerPrint]
        );
      }
    }

    const inCards = (column: string) => `WHERE ${column} IN (SELECT c FROM sel_card)`;
    await copy('graded_prices', inCards('cardId'));
    await copy('graded_price_history', inCards('cardId'));
    await copy('graded_refresh_queue', inCards('cardId'));
    await copy('population_cache', inCards('cardId'));
    await copy('population_history', inCards('cardId'));
    await copy('calibration_samples', inCards('card_id'));
    await copy(
      'external_market_signals',
      'WHERE card_id IS NULL OR card_id IN (SELECT c FROM sel_card)'
    );

    const runs = Math.max(0, spec.latestPredictionRuns);
    await copy('card_predictions', inCards('card_id'));
    if (runs > 0) {
      await copy(
        'card_predictions',
        `WHERE run_id IN (SELECT id FROM src.prediction_runs ORDER BY id DESC LIMIT ${runs})`
      );
    }
    await copy(
      'prediction_results',
      'WHERE prediction_id IN (SELECT id FROM main.card_predictions)'
    );
    // Slab predictions stay with the cards that also have slab prices here; a
    // prediction for a card with no slab rows would describe nothing.
    await copy('slab_predictions', inCards('card_id'));
    await copy(
      'slab_prediction_results',
      'WHERE prediction_id IN (SELECT id FROM main.slab_predictions)'
    );

    // ---- indexes, triggers, views -----------------------------------------
    for (const item of master.filter((m) => m.type !== 'table')) await db.run(item.sql as string);

    // ---- checks -----------------------------------------------------------
    for (const table of PERSONAL_TABLES) {
      if (!has.has(table)) continue;
      const rows = await db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM main.${quote(table)}`);
      if ((rows[0]?.n ?? 0) !== 0) throw new Error(`Personal table ${table} is not empty.`);
    }
    const missing: string[] = [];
    if (has.has('card_mappings')) {
      for (const cardId of cardIds) {
        const rows = await db.all<{ n: number }>(
          'SELECT COUNT(*) AS n FROM main.card_mappings WHERE cardId = ?',
          [cardId]
        );
        if ((rows[0]?.n ?? 0) === 0) missing.push(cardId);
      }
      for (const setId of spec.sets) {
        const rows = await db.all<{ n: number }>(
          'SELECT COUNT(*) AS n FROM main.card_mappings WHERE setId = ? OR catalogSetId = ?',
          [setId, setId]
        );
        if ((rows[0]?.n ?? 0) === 0) missing.push(`set ${setId}`);
      }
    }
    if (await tableExists(db, 'onepiece_catalog')) {
      for (const entry of spec.onePieceNumbers) {
        const rows = await db.all<{ n: number }>(
          'SELECT COUNT(*) AS n FROM main.onepiece_catalog WHERE cardSetId = ?',
          [entry.cardSetId]
        );
        if ((rows[0]?.n ?? 0) < entry.minPrints) missing.push(entry.cardSetId);
      }
    }
    if (missing.length) {
      throw new Error(`The source is missing curated prints: ${missing.join(', ')}`);
    }

    const count = async (table: string): Promise<number> =>
      (await db.all<{ n: number }>(`SELECT COUNT(*) AS n FROM temp.${table}`))[0]?.n ?? 0;
    const selection = {
      prints: await count('sel_uid'),
      cohortPrints: await count('sel_cohort'),
      cards: await count('sel_card'),
      latestDate,
    };

    await db.run('DETACH DATABASE src');
    // The second pass over each history table lands out of key order; repack.
    await db.run('VACUUM');
    await db.close();

    const { fingerprint, rowCounts } = await fingerprintDatabase(output);
    return {
      outputPath: output,
      bytes: fs.statSync(output).size,
      rowCounts,
      fingerprint,
      selection,
    };
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}
