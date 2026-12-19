import sqlite3 from 'sqlite3';

let db: sqlite3.Database;
const initialize = jest.fn<Promise<void>, []>();

jest.mock('../../db/database', () => ({ getDb: () => db }));
jest.mock('../setCodeService', () => ({
  setCodeService: {
    initialize: () => initialize(),
    resolveApiSet: () => {
      throw new Error('set metadata must not be read when it failed to load');
    },
    normalizeSetIdForImageUrl: () => {
      throw new Error('set metadata must not be read when it failed to load');
    },
  },
}));

import { enrichSetById, getEnrichedSets, resetSetMetaFailure } from '../setListService';

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

describe('set list when the upstream set metadata cannot be loaded', () => {
  beforeAll(async () => {
    db = new sqlite3.Database(':memory:');
    await run(`CREATE TABLE catalog_cards (
      cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
      setReleaseDate TEXT, cardNumber TEXT)`);
    for (const n of [1, 2, 3]) {
      await run(
        `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber)
         VALUES (?, ?, 'tst1', 'Test Harbor', '2026/01/01', ?)`,
        [`tst1-${n}`, `Card ${n}`, String(n)]
      );
    }
  });

  beforeEach(() => {
    resetSetMetaFailure();
    initialize.mockReset();
    initialize.mockRejectedValue(new Error('Pokemon TCG API returned no sets'));
  });

  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  it('still lists the sets the local catalog holds', async () => {
    const sets = await getEnrichedSets();
    expect(sets.map((s) => [s.id, s.name, s.total, s.releaseDate])).toEqual([
      ['tst1', 'Test Harbor', 3, '2026/01/01'],
    ]);
  });

  it('still resolves one set, and does not retry the upstream on every request', async () => {
    expect((await enrichSetById('tst1'))?.total).toBe(3);
    expect(await enrichSetById('nope')).toBeNull();
    await getEnrichedSets();
    expect(initialize).toHaveBeenCalledTimes(1);
  });
});
