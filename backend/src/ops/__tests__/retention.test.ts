import sqlite3 from 'sqlite3';
import { allDbRows, runDb } from '../../utils/dbAsync';

let db: sqlite3.Database;
jest.mock('../../db/database', () => ({ getDb: () => db }));

import {
  estimateRetention,
  MIN_PRICE_HISTORY_DAYS,
  runRetentionPolicies,
} from '../../services/retentionService';

const count = async (table: string): Promise<number> =>
  (await allDbRows<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`))[0].n;

const day = (offset: number): string =>
  new Date(Date.UTC(2026, 11, 18) - offset * 86_400_000).toISOString().slice(0, 10);

describe('retention policies', () => {
  beforeEach(async () => {
    db = new sqlite3.Database(':memory:');
    await runDb(db, `CREATE TABLE prediction_runs (id INTEGER PRIMARY KEY)`);
    await runDb(db, `CREATE TABLE card_predictions (id INTEGER PRIMARY KEY, run_id INTEGER)`);
    await runDb(
      db,
      `CREATE TABLE prediction_results (id INTEGER PRIMARY KEY, prediction_id INTEGER)`
    );
    await runDb(db, `CREATE TABLE data_quality_checks (id INTEGER PRIMARY KEY, checked_at TEXT)`);
    await runDb(db, `CREATE TABLE price_history (card_id TEXT, date TEXT, price_cents INTEGER)`);
    for (let run = 1; run <= 40; run += 1) {
      await runDb(db, `INSERT INTO prediction_runs (id) VALUES (?)`, [run]);
      await runDb(db, `INSERT INTO card_predictions (id, run_id) VALUES (?, ?)`, [run, run]);
      await runDb(db, `INSERT INTO prediction_results (prediction_id) VALUES (?)`, [run]);
    }
    // 600 days of history for one card: older than the 400-day floor on purpose.
    for (let offset = 0; offset < 600; offset += 50) {
      await runDb(db, `INSERT INTO price_history VALUES ('base1-4', ?, 1000)`, [day(offset)]);
    }
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => db.close(() => resolve()));
  });

  it('keeps every original forecast decision unless pruning is asked for', async () => {
    const result = await runRetentionPolicies();
    expect(result.deletedPredictionRuns).toBe(0);
    expect(result.skippedPredictionPruneReason).toMatch(/forecast decisions are kept/);
    expect(await count('prediction_runs')).toBe(40);
    expect(await count('card_predictions')).toBe(40);
    expect(await count('prediction_results')).toBe(40);
  });

  it('never touches price history by default, however old it is', async () => {
    const result = await runRetentionPolicies();
    expect(result.priceHistoryPruned).toBe(0);
    expect(await count('price_history')).toBe(12);
  });

  it('treats the 400-day floor as a floor when price pruning is asked for', async () => {
    const result = await runRetentionPolicies({
      prunePriceHistory: true,
      keepPriceHistoryDays: 10,
    });
    const oldest = (
      await allDbRows<{ d: string }>(db, `SELECT MIN(date) AS d FROM price_history`)
    )[0].d;
    // Kept everything inside the floor, not just the 10 days asked for.
    expect(oldest >= day(MIN_PRICE_HISTORY_DAYS)).toBe(true);
    expect(await count('price_history')).toBe(9);
    expect(result.priceHistoryPruned).toBe(3);
  });

  it('estimates what each prune would delete without deleting anything', async () => {
    const estimate = await estimateRetention({ keepPredictionRuns: 30, keepPriceHistoryDays: 10 });
    expect(estimate).toEqual({
      predictionRunsBeyondKeep: 10,
      dataQualityRowsBeyondKeep: 0,
      priceHistoryRowsBeyondFloor: 3,
      priceHistoryCutoff: day(MIN_PRICE_HISTORY_DAYS),
    });
    expect(await count('prediction_runs')).toBe(40);
    expect(await count('price_history')).toBe(12);
    // The estimate and the opted-in prune agree.
    const result = await runRetentionPolicies({
      prunePredictionRuns: true,
      keepPredictionRuns: 30,
      prunePriceHistory: true,
      keepPriceHistoryDays: 10,
    });
    expect(result.deletedPredictionRuns).toBe(estimate.predictionRunsBeyondKeep);
    expect(result.priceHistoryPruned).toBe(estimate.priceHistoryRowsBeyondFloor);
  });

  it('prunes old prediction runs only on an explicit opt-in', async () => {
    const result = await runRetentionPolicies({
      prunePredictionRuns: true,
      keepPredictionRuns: 30,
    });
    expect(result.deletedPredictionRuns).toBe(10);
    expect(result.skippedPredictionPruneReason).toBeUndefined();
    expect(await count('prediction_runs')).toBe(30);
  });
});
