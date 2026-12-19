import type { Database } from 'sqlite3';
import { getDb } from '../../db/database';
import {
  ensureCanonicalPriceTable,
  getLatestCanonicalPriceByCardId,
} from '../canonicalPriceService';

/**
 * A card's price is a price for one finish. The lookup used to take the most
 * expensive finish on the newest day. Invented card and figures.
 */

const exec = (db: Database, sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())));

const SCHEMA = [
  `CREATE TABLE catalog_cards (cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL,
     setName TEXT NOT NULL, cardNumber TEXT, tcgplayerPrices TEXT, syncedAt TEXT,
     language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE card_mappings (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL, cardNumber TEXT,
     uniqueIdentifier TEXT NOT NULL UNIQUE, variantKey TEXT DEFAULT 'normal',
     language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL,
     source TEXT NOT NULL, productId INTEGER, price REAL, subTypeName TEXT, lowPrice REAL,
     highPrice REAL, marketPrice REAL, PRIMARY KEY (uniqueIdentifier, date, source))`,
  `CREATE TABLE graded_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     variantKey TEXT NOT NULL DEFAULT 'normal', grader TEXT NOT NULL, grade TEXT NOT NULL,
     price REAL, soldListings INTEGER, fetchedAt TEXT, productId TEXT, verified INTEGER DEFAULT 0,
     sourceUrl TEXT, lastSoldDate TEXT, lastSoldPrice REAL, listedLow REAL, listedAvg REAL,
     listedCount INTEGER, listedFetchedAt TEXT)`,
  `CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, runType TEXT NOT NULL,
     runDate TEXT, status TEXT NOT NULL, completedAt TEXT)`,
];

const CARD = 'tst2-44';
const HOLO = 'tst2|44|marshotter|holofoil';
const REVERSE = 'tst2|44|marshotter|reverseholofoil';
const LEGACY_ONLY = 'tst2-45';
const NOW = new Date('2026-12-18T20:00:00Z');

async function seed(db: Database): Promise<void> {
  for (const sql of SCHEMA) await exec(db, sql);
  await ensureCanonicalPriceTable();
  await exec(
    db,
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber) VALUES (?, 'Marsh Otter', 'tst2', 'Test Tides', '44')`,
    [CARD]
  );
  // The reverse holo is the dearer finish of this card.
  for (const [uid, variant] of [
    [REVERSE, 'reverseHolofoil'],
    [HOLO, 'holofoil'],
  ]) {
    await exec(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
       VALUES (?, 'Marsh Otter', 'tst2', 'Test Tides', '44', ?, ?)`,
      [CARD, uid, variant]
    );
  }
  for (const date of ['2026-12-16', '2026-12-17']) {
    await exec(
      db,
      `INSERT INTO sync_runs (runType, runDate, status, completedAt) VALUES ('price_update', ?, 'completed', ?)`,
      [date, `${date} 07:18:00`]
    );
  }
  const quote = async (uid: string, date: string, price: number) => {
    await exec(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, price, marketPrice) VALUES (?, ?, 'tcgcsv', ?, ?)`,
      [uid, date, price, price]
    );
    await exec(
      db,
      `INSERT INTO canonical_price_history (uniqueIdentifier, date, price, marketPrice, source) VALUES (?, ?, ?, ?, 'tcgcsv')`,
      [uid, date, price, price]
    );
  };
  await quote(HOLO, '2026-12-16', 4.8);
  await quote(HOLO, '2026-12-17', 5);
  await quote(REVERSE, '2026-12-16', 8.75);
  await quote(REVERSE, '2026-12-17', 9);
  // The 18th had no update run: both rows are copies of the 17th.
  await quote(HOLO, '2026-12-18', 5);
  await quote(REVERSE, '2026-12-18', 9);

  // A card known only to the canonical table (no raw rows left in price_history).
  for (const [uid, variant, price] of [
    ['tst2|45|fenheron|reverseholofoil', 'reverseHolofoil', 3],
    ['tst2|45|fenheron|normal', 'normal', 1.25],
  ] as const) {
    await exec(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
       VALUES (?, 'Fen Heron', 'tst2', 'Test Tides', '45', ?, ?)`,
      [LEGACY_ONLY, uid, variant]
    );
    await exec(
      db,
      `INSERT INTO canonical_price_history (uniqueIdentifier, date, price, marketPrice, source) VALUES (?, '2026-12-17', ?, ?, 'tcgcsv')`,
      [uid, price, price]
    );
  }
}

describe('latest price by card id', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: NOW });
    await seed(getDb());
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('prices the default finish, not the most expensive one', async () => {
    const latest = await getLatestCanonicalPriceByCardId(CARD);
    // Old behaviour: 9, the reverse holo, because it cost more that day.
    expect(latest).toMatchObject({ price: 5, uniqueIdentifier: HOLO, source: 'tcgcsv' });
  });

  it('dates the price to the day it was read, not the day it was copied to', async () => {
    const latest = await getLatestCanonicalPriceByCardId(CARD);
    expect(latest?.date).toBe('2026-12-17');
  });

  it('prices the finish that was asked for', async () => {
    const reverse = await getLatestCanonicalPriceByCardId(CARD, { variantKey: 'reverseHolofoil' });
    expect(reverse).toEqual({
      price: 9,
      uniqueIdentifier: REVERSE,
      date: '2026-12-17',
      source: 'tcgcsv',
    });
    expect(
      await getLatestCanonicalPriceByCardId(CARD, { variantKey: '1stEditionHolofoil' })
    ).toBeNull();
  });

  it('falls back to the canonical series for the same finish, never the dearest', async () => {
    expect(await getLatestCanonicalPriceByCardId(LEGACY_ONLY)).toEqual({
      price: 1.25,
      uniqueIdentifier: 'tst2|45|fenheron|normal',
      date: '2026-12-17',
      source: 'tcgcsv',
    });
    expect(
      await getLatestCanonicalPriceByCardId(LEGACY_ONLY, { variantKey: 'reverseHolofoil' })
    ).toMatchObject({ price: 3 });
    expect(
      await getLatestCanonicalPriceByCardId(LEGACY_ONLY, { variantKey: 'holofoil' })
    ).toBeNull();
  });

  it('returns nothing for a card with no price', async () => {
    expect(await getLatestCanonicalPriceByCardId('nope-1')).toBeNull();
  });
});
