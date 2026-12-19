import sqlite3 from 'sqlite3';

let db: sqlite3.Database;

jest.mock('../../db/database', () => ({ getDb: () => db }));

import { fetchOnePieceScopeHistory } from '../setTrackerService';
import { MASTER_SCOPE, NUMBERED_SCOPE, customScope } from '../setScope';

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

/**
 * An invented One Piece set: three numbers, two of them with a parallel.
 *   OP91-001 Harbor Captain          + (Parallel)
 *   OP91-002 Navigator Wren          + (Parallel), first priced late
 *   OP91-003 Deckhand                  no parallel
 */
describe('One Piece scope history against a database', () => {
  const SET_ID = 'OP-91';
  const NOW = new Date('2026-12-18T12:00:00Z');
  const id = (imageId: string, name: string) => `${SET_ID}::${imageId}::${name}`;
  const CAPTAIN = id('OP91-001', 'Harbor Captain');
  const CAPTAIN_P = id('OP91-001_p1', 'Harbor Captain (Parallel)');
  const WREN = id('OP91-002', 'Navigator Wren');
  const WREN_P = id('OP91-002_p1', 'Navigator Wren (Parallel)');
  const DECKHAND = id('OP91-003', 'Deckhand');

  const addPrint = async (
    catalogId: string,
    number: string,
    imageId: string,
    name: string,
    rarity: string,
    today: number | null,
    quotes: [date: string, price: number][],
    setId = SET_ID
  ) => {
    await run(
      `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName, rarity, marketPrice)
       VALUES (?, ?, ?, ?, ?, 'Test Voyage', ?, ?)`,
      [catalogId, number, imageId, name, setId, rarity, today]
    );
    for (const [date, price] of quotes) {
      await run(
        `INSERT INTO onepiece_price_history (catalogId, date, marketPrice, source) VALUES (?, ?, ?, 'optcg')`,
        [catalogId, date, price]
      );
    }
  };

  beforeAll(async () => {
    db = new sqlite3.Database(':memory:');
    await run(`CREATE TABLE onepiece_catalog (
      catalogId TEXT PRIMARY KEY, cardSetId TEXT NOT NULL, cardImageId TEXT NOT NULL,
      cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL, rarity TEXT,
      marketPrice REAL, inventoryPrice REAL)`);
    await run(`CREATE TABLE onepiece_price_history (
      catalogId TEXT NOT NULL, date TEXT NOT NULL, marketPrice REAL, inventoryPrice REAL,
      source TEXT NOT NULL DEFAULT 'optcg', PRIMARY KEY (catalogId, date, source))`);

    await addPrint(CAPTAIN, 'OP91-001', 'OP91-001', 'Harbor Captain', 'L', 2.15, [
      ['2026-11-01', 2],
      ['2026-11-10', 2.15],
    ]);
    await addPrint(CAPTAIN_P, 'OP91-001', 'OP91-001_p1', 'Harbor Captain (Parallel)', 'L', 60, [
      ['2026-11-01', 55],
      ['2026-11-10', 60],
    ]);
    await addPrint(WREN, 'OP91-002', 'OP91-002', 'Navigator Wren', 'SR', 4, [
      ['2026-11-01', 4.5],
      ['2026-11-10', 4],
    ]);
    // The parallel's first quote arrives after the others started.
    await addPrint(WREN_P, 'OP91-002', 'OP91-002_p1', 'Navigator Wren (Parallel)', 'SR', 25, [
      ['2026-11-10', 25],
    ]);
    await addPrint(DECKHAND, 'OP91-003', 'OP91-003', 'Deckhand', 'C', 0.1, [
      ['2026-11-01', 0.12],
      ['2026-11-10', 0.1],
    ]);
    // A sold-listing row from another source must not bend the daily market series.
    await run(
      `INSERT INTO onepiece_price_history (catalogId, date, marketPrice, source)
       VALUES (?, '2026-11-05', 900, 'pricecharting_sold')`,
      [CAPTAIN]
    );
    // Another set's print with the same number format stays out.
    await addPrint(
      'OP-92::OP92-001::Stowaway',
      'OP92-001',
      'OP92-001',
      'Stowaway',
      'C',
      1,
      [['2026-11-01', 1]],
      'OP-92'
    );
  });

  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  it('follows the numbered checklist: one base print per number, parallels left out', async () => {
    const history = await fetchOnePieceScopeHistory(SET_ID, '90d', NUMBERED_SCOPE, null, NOW);
    expect(history?.requiredCount).toBe(3);
    expect(history?.value.points).toEqual([
      { date: '2026-11-01', valueCents: 200 + 450 + 12 },
      { date: '2026-11-10', valueCents: 215 + 400 + 10 },
    ]);
    expect(history?.value.meetsCoverageRule).toBe(true);
    expect(history?.completion).toBeNull();
  });

  it('counts every parallel in the master set and holds a late print to the coverage rule', async () => {
    const history = await fetchOnePieceScopeHistory(SET_ID, '90d', MASTER_SCOPE, null, NOW);
    expect(history?.requiredCount).toBe(5);
    // 4 of 5 slots were priced on Nov 1: under the 90% rule the series waits for the fifth.
    expect(history?.value.startDate).toBe('2026-11-10');
    expect(history?.value.points).toEqual([
      { date: '2026-11-10', valueCents: 215 + 6000 + 400 + 2500 + 10 },
    ]);
    expect(history?.value.meetsCoverageRule).toBe(false);
  });

  it('follows a basket of missing prints, parallels included', async () => {
    const history = await fetchOnePieceScopeHistory(
      SET_ID,
      '90d',
      customScope(['parallel'], null),
      [CAPTAIN_P],
      NOW
    );
    expect(history?.requiredCount).toBe(2);
    expect(history?.completion?.basketCount).toBe(1);
    expect(history?.completion?.points).toEqual([
      { date: '2026-11-01', valueCents: 5500 },
      { date: '2026-11-10', valueCents: 6000 },
    ]);
  });

  it('answers null for a set the local catalog does not hold', async () => {
    expect(await fetchOnePieceScopeHistory('OP-00', '90d', MASTER_SCOPE, null, NOW)).toBeNull();
  });
});
