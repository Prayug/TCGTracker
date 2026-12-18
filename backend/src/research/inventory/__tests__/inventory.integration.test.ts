/**
 * End-to-end inventory on a small synthetic database with hand-checked totals.
 * Every card, date and price here is invented.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import sqlite3 from 'sqlite3';
import { ReadOnlyDb } from '../db';
import { guardResearchDatabase } from '../guard';
import { buildDataInventory, type DataInventory } from '../inventory';
import { compactJson, renderInventoryMarkdown } from '../report';

const DAY_MS = 86_400_000;
const day = (base: string, offset: number) =>
  new Date(Date.parse(`${base}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);

function exec(db: sqlite3.Database, sql: string): Promise<void> {
  return new Promise((resolve, reject) => db.exec(sql, (err) => (err ? reject(err) : resolve())));
}

const SCHEMA = `
CREATE TABLE price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL, source TEXT NOT NULL,
  price REAL, marketPrice REAL, lowPrice REAL, highPrice REAL, volume INTEGER,
  PRIMARY KEY (uniqueIdentifier, date, source));
CREATE TABLE canonical_price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL, price REAL NOT NULL,
  marketPrice REAL, lowPrice REAL, highPrice REAL, volume INTEGER, source TEXT NOT NULL, updatedAt TEXT,
  PRIMARY KEY (uniqueIdentifier, date));
CREATE INDEX idx_canonical_price_date ON canonical_price_history(date);
CREATE TABLE onepiece_price_history (catalogId TEXT NOT NULL, date TEXT NOT NULL, marketPrice REAL,
  inventoryPrice REAL, source TEXT NOT NULL DEFAULT 'optcg', PRIMARY KEY (catalogId, date, source));
CREATE TABLE graded_price_history (cardId TEXT NOT NULL, variantKey TEXT NOT NULL DEFAULT 'normal', date TEXT NOT NULL,
  grader TEXT NOT NULL, grade TEXT NOT NULL, price REAL, soldListings INTEGER DEFAULT 0, listedCount INTEGER,
  verified INTEGER DEFAULT 0, PRIMARY KEY (cardId, variantKey, date, grader, grade));
CREATE TABLE graded_prices (id INTEGER PRIMARY KEY, cardId TEXT NOT NULL, variantKey TEXT NOT NULL DEFAULT 'normal',
  grader TEXT NOT NULL, grade TEXT NOT NULL, price REAL, soldListings INTEGER DEFAULT 0, fetchedAt TEXT,
  verified INTEGER DEFAULT 0, lastSoldDate TEXT, listedCount INTEGER, listedFetchedAt TEXT);
CREATE TABLE population_history (cardId TEXT NOT NULL, date TEXT NOT NULL, psaTotal INTEGER, psa10 INTEGER,
  psa9 INTEGER, cgcTotal INTEGER, cgc10 INTEGER, verified INTEGER DEFAULT 0, PRIMARY KEY (cardId, date));
CREATE TABLE card_mappings (id INTEGER PRIMARY KEY, cardId TEXT NOT NULL, uniqueIdentifier TEXT NOT NULL UNIQUE,
  language TEXT NOT NULL DEFAULT 'en');
CREATE TABLE catalog_cards (cardId TEXT PRIMARY KEY, language TEXT NOT NULL DEFAULT 'en');
CREATE TABLE onepiece_catalog (catalogId TEXT PRIMARY KEY);
CREATE TABLE sync_runs (id INTEGER PRIMARY KEY, runType TEXT NOT NULL, runDate TEXT, status TEXT NOT NULL, startedAt TEXT);
CREATE TABLE prediction_runs (id INTEGER PRIMARY KEY, created_at TEXT, model_version TEXT);
CREATE TABLE card_predictions (id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL, card_id TEXT NOT NULL,
  prediction_date TEXT NOT NULL);
CREATE TABLE prediction_results (id INTEGER PRIMARY KEY, prediction_id INTEGER NOT NULL UNIQUE,
  actual_7d_return REAL, actual_30d_return REAL, status TEXT);
CREATE TABLE backtest_runs (id INTEGER PRIMARY KEY, backtest_date TEXT NOT NULL, window_days INTEGER,
  cards_tested INTEGER, rank_ic REAL, created_at TEXT);
CREATE TABLE calibration_samples (id INTEGER PRIMARY KEY, horizon INTEGER NOT NULL, card_id TEXT NOT NULL,
  source TEXT NOT NULL, prediction_date TEXT, created_at TEXT);
CREATE TABLE calibration_model (horizon INTEGER PRIMARY KEY, model_json TEXT NOT NULL, sample_count INTEGER, built_at TEXT);
CREATE TABLE external_market_signals (id INTEGER PRIMARY KEY, card_id TEXT, source_type TEXT, created_at TEXT, expires_at TEXT);
CREATE TABLE buy_thesis_backtests (id INTEGER PRIMARY KEY, card_id TEXT NOT NULL, created_at TEXT);
`;

function seedSql(): string {
  const rows: string[] = [];
  const start = '2026-03-01';
  // Card A (English): 15 daily tcgcsv quotes, $2.00 for 8 days then $2.50; also 3 tcgdex quotes.
  for (let i = 0; i < 15; i++) {
    const p = i < 8 ? 2 : 2.5;
    rows.push(
      `INSERT INTO price_history VALUES ('a|normal', '${day(start, i)}', 'tcgcsv', ${p}, ${p}, NULL, NULL, NULL);`
    );
  }
  for (const i of [0, 7, 14]) {
    rows.push(
      `INSERT INTO price_history VALUES ('a|normal', '${day(start, i)}', 'tcgdex', 3, NULL, 2.8, 3.4, NULL);`
    );
  }
  // Card B (Japanese): tcgcsv on days 0, 1 and 20 at a flat $150; one row with no usable price.
  for (const i of [0, 1, 20]) {
    rows.push(
      `INSERT INTO price_history VALUES ('b|holo', '${day(start, i)}', 'tcgcsv', 150, 150, NULL, NULL, NULL);`
    );
  }
  rows.push(
    `INSERT INTO price_history VALUES ('b|holo', '${day(start, 2)}', 'tcgcsv', 0, NULL, NULL, NULL, NULL);`
  );
  rows.push(
    `INSERT INTO card_mappings (cardId, uniqueIdentifier, language) VALUES ('a', 'a|normal', 'en'), ('b', 'b|holo', 'ja');`,
    `INSERT INTO catalog_cards VALUES ('a', 'en'), ('b', 'ja');`
  );
  // A completed sync on the day for days 0..9; days 10..20 arrived by backfill.
  for (let i = 0; i < 10; i++) {
    rows.push(
      `INSERT INTO sync_runs (runType, runDate, status, startedAt) VALUES ('price_update', '${day(start, i)}', 'completed', '${day(start, i)} 06:00:00');`
    );
  }
  // Canonical: card A only, 4 days, all rebuilt on 10 March.
  for (let i = 0; i < 4; i++) {
    rows.push(
      `INSERT INTO canonical_price_history VALUES ('a|normal', '${day(start, i)}', 2, 2, NULL, NULL, NULL, 'tcgcsv', '2026-03-10 09:00:00');`
    );
  }
  // One Piece: one card, weekly for 5 weeks, price moves once.
  [1, 1, 1.2, 1.2, 1.2].forEach((p, i) => {
    rows.push(
      `INSERT INTO onepiece_price_history VALUES ('OP-01::OP01-001::Invented Captain', '${day(start, i * 7)}', ${p}, ${p}, 'optcg');`
    );
  });
  rows.push(`INSERT INTO onepiece_catalog VALUES ('OP-01::OP01-001::Invented Captain');`);
  // Graded: card A PSA 10 daily for 6 days (first fetch 3 March), plus one back-filled month in 2025.
  rows.push(
    `INSERT INTO graded_price_history VALUES ('a', 'normal', '2025-06-01', 'psa', '10', 40, 0, NULL, 0);`
  );
  for (let i = 2; i < 8; i++) {
    rows.push(
      `INSERT INTO graded_price_history VALUES ('a', 'normal', '${day(start, i)}', 'psa', '10', ${i < 5 ? 55 : 60}, 3, NULL, 1);`
    );
  }
  rows.push(
    `INSERT INTO graded_price_history VALUES ('OP-01::OP01-001::Invented Captain (Alt)', 'normal', '${day(start, 2)}', 'psa', '10', NULL, 0, NULL, 1);`,
    `INSERT INTO graded_prices (cardId, grader, grade, price, soldListings, fetchedAt, verified, lastSoldDate, listedCount)
       VALUES ('a', 'psa', '10', 60, 3, '2026-03-03 02:30:00', 1, '2026-03-02', NULL),
              ('a', 'cgc', '10', NULL, 0, '2026-03-08 02:30:00', 1, NULL, 4);`
  );
  // Population: card A on three days (10 → 10 → 12), card B once.
  rows.push(
    `INSERT INTO population_history VALUES ('a', '2026-03-01', 50, 10, 20, NULL, NULL, 1),
       ('a', '2026-03-05', 50, 10, 20, NULL, NULL, 1), ('a', '2026-03-09', 55, 12, 22, NULL, NULL, 1),
       ('b', '2026-03-02', NULL, NULL, NULL, 7, 1, 1);`
  );
  // Predictions: runs 5 and 6 survive (ids 1-4 were purged); 3 predictions, 2 resolved at 7d.
  rows.push(
    `INSERT INTO prediction_runs VALUES (5, '2026-03-01 07:00:00', '5.0.0'), (6, '2026-03-02 07:00:00', '5.0.0');`,
    `INSERT INTO card_predictions VALUES (11, 5, 'a', '2026-03-01'), (12, 5, 'b', '2026-03-01'), (13, 6, 'a', '2026-03-02');`,
    `INSERT INTO prediction_results VALUES (1, 11, 0.02, NULL, 'hit'), (2, 12, -0.01, NULL, 'missed');`,
    `INSERT INTO backtest_runs VALUES (1, '2026-02-01', 30, 120, 0.05, '2026-03-01 05:00:00');`,
    // One sample entered the set before its 30-day label could have matured.
    `INSERT INTO calibration_samples VALUES (1, 7, 'a', 'forward_test', '2026-03-01', '2026-03-09 07:00:00'),
       (2, 30, 'a', 'forward_test', '2026-03-01', '2026-03-10 07:00:00');`,
    `INSERT INTO calibration_model VALUES (7, '{}', 1, '2026-03-09T07:10:00.000Z');`,
    `INSERT INTO external_market_signals VALUES (1, NULL, 'video', '2026-03-09 09:00:00', '2026-03-12T09:00:00.000Z');`
  );
  return rows.join('\n');
}

describe('data inventory on a synthetic database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-test-'));
  const file = path.join(dir, 'synthetic.db');
  let inventory: DataInventory;

  beforeAll(async () => {
    const writer = new sqlite3.Database(file);
    await exec(writer, SCHEMA);
    await exec(writer, seedSql());
    await new Promise<void>((resolve, reject) => writer.close((e) => (e ? reject(e) : resolve())));

    const guarded = guardResearchDatabase(file);
    const db = await ReadOnlyDb.open(guarded.uri);
    try {
      inventory = await buildDataInventory(
        db,
        { file: path.basename(guarded.path), sizeBytes: guarded.sizeBytes },
        { seriesSampleTarget: 0, seed: 1 }
      );
    } finally {
      await db.close();
    }
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const priceTable = (name: string) => inventory.priceTables.find((t) => t.table === name)!;
  const otherTable = (name: string) => inventory.otherTables.find((t) => t.table === name)!;

  it('reports exact calendar coverage and gaps per source', () => {
    const ph = priceTable('price_history');
    expect(ph.seriesUniverse).toBe(2);
    expect(ph.sampleStride).toBe(1);
    expect(ph.calendar).toEqual([
      {
        key: 'tcgcsv',
        rows: 19,
        firstDate: '2026-03-01',
        lastDate: '2026-03-21',
        daysWithData: 16,
        calendarDays: 21,
        missingDays: 5,
        longestGaps: [{ after: '2026-03-15', before: '2026-03-21', missingDays: 5 }],
        monthly: [{ month: '2026-03', rows: 19, days: 16 }],
      },
      {
        key: 'tcgdex',
        rows: 3,
        firstDate: '2026-03-01',
        lastDate: '2026-03-15',
        daysWithData: 3,
        calendarDays: 15,
        missingDays: 12,
        longestGaps: [
          { after: '2026-03-01', before: '2026-03-08', missingDays: 6 },
          { after: '2026-03-08', before: '2026-03-15', missingDays: 6 },
        ],
        monthly: [{ month: '2026-03', rows: 3, days: 3 }],
      },
    ]);
  });

  it('measures field gaps and per-series evidence by cohort', () => {
    const ph = priceTable('price_history');
    expect(ph.fieldMissingness).toEqual({
      usablePrice: { rows: 22, missing: 1, share: 0.0455 },
      marketPrice: { rows: 22, missing: 4, share: 0.1818 },
      lowPrice: { rows: 22, missing: 19, share: 0.8636 },
      highPrice: { rows: 22, missing: 19, share: 0.8636 },
      volume: { rows: 22, missing: 22, share: 1 },
    });

    const bySource = Object.fromEntries(ph.cohorts.source.map((r) => [r.key, r]));
    // tcgcsv: card A (15 obs, 1 change) + card B (3 obs over 21 days, no change).
    expect(bySource.tcgcsv).toMatchObject({
      seriesSampled: 2,
      observationsSampled: 18,
      firstDate: '2026-03-01',
      lastDate: '2026-03-21',
      independentPriceChanges: 1,
      seriesWithAnyChange: 1,
      // A: days 0-7 fresh, days 8-14 within a week of the change on day 8 → 15. B: days 0, 1 → 2.
      nonStaleObservations: 17,
      // 18 observations across 15 + 21 series-days.
      missingShare: 0.5,
    });
    const week = bySource.tcgcsv.effectiveSample.find((e) => e.horizonDays === 7)!;
    // A resolves day 0→7 (flat) and day 7→14 ($2.00 → $2.50). B has nothing a week apart.
    expect(week).toMatchObject({
      resolvedWindows: 2,
      movedWindows: 1,
      seriesWithWindow: 1,
      dateBlocks: 2,
    });
    expect(bySource.tcgdex).toMatchObject({ seriesSampled: 1, observationsSampled: 3 });

    expect(ph.cohorts.gameLanguage.map((r) => [r.key, r.seriesSampled])).toEqual([
      ['Pokemon, English', 2],
      ['Pokemon, Japanese', 1],
    ]);
    expect(ph.cohorts.priceTier.map((r) => [r.key, r.seriesSampled])).toEqual([
      ['$1 to $5', 2],
      ['$100 to $500', 1],
    ]);
    expect(ph.cohorts.liquidityProxy.map((r) => [r.key, r.seriesSampled])).toEqual([
      ['never changes', 2],
      ['changes on under 10% of observations', 1],
    ]);
    expect(ph.cohorts.overall[0]).toMatchObject({ key: 'all series', seriesSampled: 3 });
  });

  it('says how much of each price table is point-in-time, with measured evidence', () => {
    const ph = priceTable('price_history');
    expect(ph.pointInTime.verdict).toBe('observation_date_only');
    expect(ph.pointInTime.observationColumns).toEqual(['date']);
    expect(ph.pointInTime.ingestionColumns).toEqual([]);
    expect(ph.pointInTime.evidence[1]).toBe(
      'Of 16 tcgcsv market dates, 10 have a completed price sync started within a day of that date, 0 were synced two or more days late, and 6 have no sync run at all (loaded from the dated archive afterwards).'
    );

    const canonical = priceTable('canonical_price_history');
    expect(canonical.pointInTime.verdict).toBe('rewritten_in_place');
    expect(canonical.pointInTime.ingestionColumns).toEqual(['updatedAt']);
    expect(canonical.pointInTime.evidence[1]).toMatch(
      /^On 4 sampled rows, 100% were last written after their market date and 100% more than three days after it/
    );

    const graded = priceTable('graded_price_history');
    expect(graded.calendar[0]).toMatchObject({ key: 'psa 10', rows: 8, firstDate: '2025-06-01' });
    expect(graded.pointInTime.evidence).toContain(
      "1 of 8 rows are dated in months before the first graded fetch on 2026-03-03: that older history was back-filled from the provider's chart, so it is the provider's later view of those dates. Rows from 2026-03-03 on were written as daily snapshots."
    );
    expect(graded.fieldMissingness.price).toEqual({ rows: 8, missing: 1, share: 0.125 });
    expect(graded.cohorts.gameLanguage.map((r) => r.key)).toEqual(['Pokemon, English']);
    expect(graded.cohorts.grade[0]).toMatchObject({
      key: 'psa 10',
      seriesSampled: 1,
      observationsSampled: 7,
      independentPriceChanges: 2,
    });

    const onePiece = priceTable('onepiece_price_history');
    expect(onePiece.cohorts.gameLanguage[0]).toMatchObject({
      key: 'One Piece',
      observationsSampled: 5,
      independentPriceChanges: 1,
    });
    const opWeek = onePiece.cohorts.overall[0].effectiveSample.find((e) => e.horizonDays === 7)!;
    expect(opWeek).toMatchObject({ resolvedWindows: 4, movedWindows: 1 });
  });

  it('summarises snapshot, prediction and calibration tables', () => {
    expect(otherTable('graded_prices')).toMatchObject({
      rows: 2,
      facts: {
        cards: 1,
        firstFetchedAt: '2026-03-03 02:30:00',
        lastFetchedAt: '2026-03-08 02:30:00',
      },
      pointInTime: { verdict: 'current_snapshot_only' },
    });
    expect(otherTable('population_history').facts).toMatchObject({
      rows: 4,
      cards: 2,
      dates: 4,
      missingPsa10: 1,
      medianSnapshotsPerCard: 1,
      cardsWithTwoOrMoreSnapshots: 1,
      consecutiveSnapshotPairs: 2,
      psa10Changes: 1,
      cardsWithAnyPsa10Change: 1,
    });

    const predictions = otherTable('card_predictions');
    expect(predictions.rows).toBe(3);
    expect(predictions.pointInTime.verdict).toBe('point_in_time');
    expect(predictions.pointInTime.evidence).toEqual([
      '3 predictions across 2 retained runs, dated 2026-03-01 to 2026-03-02.',
      'Run ids reach 6 but only 2 runs remain: earlier runs and their predictions were deleted, so they cannot be re-scored.',
      "100% of predictions carry the same date as their run's creation time, so the prediction date is when it was made.",
    ]);

    const results = otherTable('prediction_results');
    expect(results.facts).toEqual({ results: 2, 'status:hit': 1, 'status:missed': 1 });
    expect(results.breakdown).toEqual([
      {
        horizonDays: 7,
        resolved: 2,
        cards: 2,
        predictionDates: 1,
        firstPredictionDate: '2026-03-01',
        lastPredictionDate: '2026-03-01',
        nonOverlappingPeriods: 1,
      },
      {
        horizonDays: 30,
        resolved: 0,
        cards: 0,
        predictionDates: 0,
        firstPredictionDate: null,
        lastPredictionDate: null,
        nonOverlappingPeriods: 0,
      },
    ]);

    const samples = otherTable('calibration_samples');
    expect(samples.facts).toEqual({ samples: 2, createdBeforeLabelMatured: 1 });
    expect(otherTable('external_market_signals').pointInTime.verdict).toBe('current_snapshot_only');
    expect(otherTable('buy_thesis_backtests')).toMatchObject({
      rows: 0,
      pointInTime: { verdict: 'empty' },
    });
  });

  it('reports tables that do not exist instead of failing', () => {
    expect(otherTable('slab_predictions')).toMatchObject({ present: false, rows: 0 });
    expect(otherTable('slab_backtest_runs')).toMatchObject({ present: false });
  });

  it('is deterministic and renders a report with no per-card rows', async () => {
    const guarded = guardResearchDatabase(file);
    const db = await ReadOnlyDb.open(guarded.uri);
    let again: DataInventory;
    try {
      again = await buildDataInventory(
        db,
        { file: path.basename(guarded.path), sizeBytes: guarded.sizeBytes },
        { seriesSampleTarget: 0, seed: 1 }
      );
    } finally {
      await db.close();
    }
    expect(again).toEqual(inventory);
    expect(inventory.database.fingerprint).toMatch(/^[0-9a-f]{16}$/);

    const markdown = renderInventoryMarkdown(inventory);
    expect(renderInventoryMarkdown(again)).toBe(markdown);
    expect(markdown).toContain('# Data inventory');
    expect(markdown).toContain(
      '| tcgcsv | 19 | 2026-03-01 | 2026-03-21 | 16 | 5 | 5 days after 2026-03-15 |'
    );
    expect(markdown).toContain('Observation date only: no record of when a row arrived');
    expect(markdown).not.toMatch(/a\|normal|b\|holo|Invented Captain/);
    expect(markdown).toContain(
      '- **price_history**, largest cohort "tcgcsv" (2026-03-01 to 2026-03-21): 50.0% of its series ever change price'
    );
  });

  it('writes JSON that round-trips, one record per line, with no card ids', () => {
    const json = compactJson(inventory);
    expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(inventory)));
    expect(json).toContain('{"month":"2026-03","rows":19,"days":16}');
    expect(json).not.toMatch(/a\|normal|b\|holo|Invented Captain/);
    expect(compactJson({ a: [1, 2], b: { c: null, d: [{ e: 'x' }] } })).toBe(
      '{\n  "a": [1,2],\n  "b": {\n    "c": null,\n    "d": [\n      {"e":"x"}\n    ]\n  }\n}'
    );
  });
});
