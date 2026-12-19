import sqlite3 from 'sqlite3';

let db: sqlite3.Database;

jest.mock('../../db/database', () => ({ getDb: () => db }));
jest.mock('../setCodeService', () => ({
  setCodeService: {
    initialize: () => Promise.reject(new Error('isolated: no upstream set metadata')),
    resolveApiSet: () => undefined,
    normalizeSetIdForImageUrl: () => null,
  },
}));

import {
  enrichSetById,
  getEnrichedSets,
  resetSetMetaFailure,
  setLanguageOf,
} from '../setListService';

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

const insert = (cardId: string, setId: string, setName: string, language: string) =>
  run(
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber, language)
     VALUES (?, ?, ?, ?, '2024/01/01', ?, ?)`,
    [cardId, cardId, setId, setName, cardId.split('-')[1], language]
  );

describe('set list language from the catalog', () => {
  beforeAll(async () => {
    db = new sqlite3.Database(':memory:');
    await run(`CREATE TABLE catalog_cards (
      cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
      setReleaseDate TEXT, cardNumber TEXT, language TEXT NOT NULL DEFAULT 'en')`);
    await insert('en1-1', 'en1', 'Harbor Lights', 'en');
    await insert('en1-2', 'en1', 'Harbor Lights', 'en');
    await insert('jp1-1', 'jp1', 'Kaigan no Hikari', 'ja');
    await insert('jp1-2', 'jp1', 'Kaigan no Hikari', 'ja');
    await insert('mix1-1', 'mix1', 'Bilingual Box', 'en');
    await insert('mix1-2', 'mix1', 'Bilingual Box', 'ja');
  });

  beforeEach(() => resetSetMetaFailure());
  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  it('labels each set with the language its catalog rows carry', async () => {
    const sets = await getEnrichedSets();
    const byId = Object.fromEntries(sets.map((s) => [s.id, s.language]));
    expect(byId).toEqual({ en1: 'en', jp1: 'ja', mix1: 'mixed' });
  });

  it('labels a single set looked up by id or name the same way', async () => {
    expect((await enrichSetById('jp1'))?.language).toBe('ja');
    expect((await enrichSetById('Harbor Lights'))?.language).toBe('en');
    expect((await enrichSetById('mix1'))?.language).toBe('mixed');
  });

  it('says nothing about language when the catalog does not record it', () => {
    expect(setLanguageOf({ total: 3, jaCount: null })).toBeUndefined();
    expect(setLanguageOf({ total: 0, jaCount: 0 })).toBeUndefined();
    expect(setLanguageOf({ total: 3, jaCount: 0 })).toBe('en');
    expect(setLanguageOf({ total: 3, jaCount: 3 })).toBe('ja');
    expect(setLanguageOf({ total: 3, jaCount: 1 })).toBe('mixed');
  });
});

describe('set lookup on a catalog without a language column', () => {
  beforeAll(async () => {
    db = new sqlite3.Database(':memory:');
    await run(`CREATE TABLE catalog_cards (
      cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
      setReleaseDate TEXT, cardNumber TEXT)`);
    await run(
      `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber)
       VALUES ('old1-1', 'Lantern', 'old1', 'Old Harbor', '1999/01/09', '1')`
    );
  });

  beforeEach(() => resetSetMetaFailure());
  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  it('still finds the set and leaves its language out', async () => {
    const set = await enrichSetById('old1');
    expect(set?.name).toBe('Old Harbor');
    expect(set && 'language' in set).toBe(false);
  });
});
