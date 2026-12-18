import type { Database } from 'sqlite3';
import type { journal } from '@tcgtracker/shared';
import { journalMigrations } from '../../db/migrationModules/journal';
import { pricingMigrations } from '../../db/migrationModules/pricing';
import { addDays } from '../../research/labels/policy';
import { seededRandom } from '../../research/timeTravel/seeded';

/**
 * A small invented market for the replay and journal tests: one set, five
 * prints, daily marks around one decision day. Synthetic; nothing here is read
 * by the running app.
 */

export const exec = (db: Database, sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())));
export const all = <T>(db: Database, sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) =>
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows as T[])))
  );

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
  `CREATE TABLE graded_price_history (cardId TEXT NOT NULL, variantKey TEXT NOT NULL DEFAULT 'normal',
     date TEXT NOT NULL, grader TEXT NOT NULL, grade TEXT NOT NULL, price REAL,
     source TEXT NOT NULL DEFAULT 'pricecharting',
     PRIMARY KEY (cardId, variantKey, date, grader, grade))`,
  `CREATE TABLE population_history (cardId TEXT NOT NULL, date TEXT NOT NULL, psa10 INTEGER,
     PRIMARY KEY (cardId, date))`,
  `CREATE TABLE onepiece_catalog (catalogId TEXT PRIMARY KEY, cardSetId TEXT NOT NULL,
     cardImageId TEXT NOT NULL, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
     marketPrice REAL, inventoryPrice REAL)`,
  `CREATE TABLE onepiece_price_history (catalogId TEXT NOT NULL, date TEXT NOT NULL,
     marketPrice REAL, inventoryPrice REAL, source TEXT NOT NULL DEFAULT 'optcg',
     PRIMARY KEY (catalogId, date, source))`,
  `CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, runType TEXT NOT NULL,
     runDate TEXT, status TEXT NOT NULL, completedAt TEXT)`,
  `CREATE TABLE prediction_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT,
     model_version TEXT)`,
  `CREATE TABLE card_predictions (id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL,
     card_id TEXT NOT NULL, prediction_date TEXT NOT NULL, current_price REAL,
     predicted_30d_low REAL, predicted_30d_mid REAL, predicted_30d_high REAL, category TEXT,
     suggested_action TEXT, model_version TEXT, unique_identifier TEXT)`,
];

export const DAY = '2026-06-01';
export const FOX = 'tst1-1';
export const FOX_UID = 'tst1|1|emberfox|holofoil';
export const WOLF_UID = 'tst1|2|ashwolf|holofoil';
export const OWL_UID = 'tst1|3|glassowl|holofoil';
export const HARE_UID = 'tst1|4|tidehare|holofoil';
export const MOTH = 'tst1-5';
export const MOTH_UID = 'tst1|5|lanternmoth|holofoil';
export const FOX_PRINT: journal.PrintRef = { game: 'pokemon', cardId: FOX, finish: 'holofoil' };
export const CAPTAIN = 'TS-01::TS01-120::Harbor Captain';
export const CAPTAIN_PARALLEL = 'TS-01::TS01-120_p1::Harbor Captain (Parallel)';

export const price = (db: Database, uid: string, date: string, dollars: number): Promise<void> =>
  exec(
    db,
    `INSERT OR REPLACE INTO price_history (uniqueIdentifier, date, source, price, marketPrice)
     VALUES (?, ?, 'tcgcsv', ?, ?)`,
    [uid, date, dollars, dollars]
  );

/** Daily marks from 400 days before the day to 75 days after it: $100.00 on the day, $120.00 thirty days on. */
const foxDollars = (offset: number): number => {
  if (offset === 0) return 100;
  if (offset > 0) return 100 + (offset * 20) / 30;
  const i = offset + 400;
  return (9000 + ((i * 37) % 41) * 25 + (i % 7) * 10) / 100;
};

export async function seedReplayFixture(db: Database): Promise<void> {
  for (const sql of SCHEMA) await exec(db, sql);
  for (const migration of pricingMigrations) await migration.up(db);
  for (const migration of journalMigrations) await migration.up(db);

  const cards: Array<[string, string, string, string]> = [
    [FOX, FOX_UID, 'Emberfox', '1'],
    ['tst1-2', WOLF_UID, 'Ashwolf', '2'],
    ['tst1-3', OWL_UID, 'Glass Owl', '3'],
    ['tst1-4', HARE_UID, 'Tide Hare', '4'],
    [MOTH, MOTH_UID, 'Lantern Moth', '5'],
  ];
  for (const [cardId, uid, name, number] of cards) {
    await exec(
      db,
      `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber, tcgplayerPrices, syncedAt)
       VALUES (?, ?, 'tst1', 'Test Skies', ?, NULL, '2026-05-30 06:00:00')`,
      [cardId, name, number]
    );
    await exec(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
       VALUES (?, ?, 'tst1', 'Test Skies', ?, ?, 'holofoil')`,
      [cardId, name, number, uid]
    );
  }
  await exec(db, 'BEGIN');
  for (let offset = -400; offset <= 75; offset++) {
    await price(db, FOX_UID, addDays(DAY, offset), foxDollars(offset));
  }
  for (let offset = -20; offset <= 75; offset++) {
    // The wolf sits at $98.00 and slides to $90.00 thirty days on; the owl is out of band; the hare is further away.
    await price(db, WOLF_UID, addDays(DAY, offset), offset <= 0 ? 98 : 98 - (offset * 8) / 30);
    await price(db, OWL_UID, addDays(DAY, offset), 300);
    await price(db, HARE_UID, addDays(DAY, offset), 80);
  }
  // The moth has a price on the day and nothing after it.
  for (let offset = -5; offset <= 0; offset++) await price(db, MOTH_UID, addDays(DAY, offset), 50);
  await exec(db, 'COMMIT');
  // One Piece: a base print at $20.00 that reaches $26.00 thirty days on, and its parallel at $24.00.
  for (const [catalogId, imageId, name] of [
    [CAPTAIN, 'TS01-120', 'Harbor Captain'],
    [CAPTAIN_PARALLEL, 'TS01-120_p1', 'Harbor Captain (Parallel)'],
  ]) {
    await exec(
      db,
      `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName)
       VALUES (?, 'TS01-120', ?, ?, 'TS-01', 'Test Seas')`,
      [catalogId, imageId, name]
    );
  }
  await exec(db, 'BEGIN');
  for (let offset = -10; offset <= 40; offset++) {
    const date = addDays(DAY, offset);
    for (const [catalogId, dollars] of [
      [CAPTAIN, offset <= 0 ? 20 : 20 + (offset * 6) / 30],
      [CAPTAIN_PARALLEL, 24],
    ] as Array<[string, number]>) {
      await exec(
        db,
        `INSERT INTO onepiece_price_history (catalogId, date, marketPrice, inventoryPrice, source)
         VALUES (?, ?, ?, NULL, 'optcg')`,
        [catalogId, date, dollars]
      );
    }
  }
  await exec(db, 'COMMIT');
  await exec(
    db,
    `INSERT INTO graded_price_history (cardId, variantKey, date, grader, grade, price)
     VALUES (?, 'holofoil', ?, 'PSA', '10', 400)`,
    [FOX, addDays(DAY, -5)]
  );
  await exec(db, `INSERT INTO population_history (cardId, date, psa10) VALUES (?, ?, 120)`, [
    FOX,
    addDays(DAY, -10),
  ]);
}

/** Rows that only exist after `day`: none of them may reach a view of `day`. */
export async function poisonAfter(db: Database, day: string, seedValue: number): Promise<void> {
  const random = seededRandom(seedValue);
  const spike = 5 + Math.floor(random() * 50);
  await exec(db, 'BEGIN');
  for (let offset = 1; offset <= 60; offset++) {
    const date = addDays(day, offset);
    await price(db, FOX_UID, date, 100 * spike + offset);
    await price(db, WOLF_UID, date, 98 * (1 + random()));
    // A future-only winner priced right on top of the featured print.
    await price(db, 'tst1|9|latecomer|holofoil', date, 100);
  }
  await exec(db, 'COMMIT');
  await exec(
    db,
    `INSERT OR IGNORE INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
     VALUES ('tst1-9', 'Latecomer', 'tst1', 'Test Skies', '9', 'tst1|9|latecomer|holofoil', 'holofoil')`
  );
  const later = addDays(day, 1 + Math.floor(random() * 20));
  await exec(
    db,
    `INSERT OR REPLACE INTO graded_price_history (cardId, variantKey, date, grader, grade, price)
     VALUES (?, 'holofoil', ?, 'PSA', '10', ?)`,
    [FOX, later, 4000 * spike]
  );
  await exec(
    db,
    `INSERT OR REPLACE INTO population_history (cardId, date, psa10) VALUES (?, ?, ?)`,
    [FOX, later, 100_000 * spike]
  );
  await exec(
    db,
    `INSERT INTO sync_runs (runType, runDate, status, completedAt) VALUES ('price_update', ?, 'completed', ?)`,
    [later, `${later} 07:00:00`]
  );
  await exec(db, `INSERT INTO prediction_runs (created_at, model_version) VALUES (?, 'poison')`, [
    `${later} 03:00:00`,
  ]);
  await exec(
    db,
    `INSERT INTO card_predictions (run_id, card_id, prediction_date, current_price, predicted_30d_low,
       predicted_30d_mid, predicted_30d_high, category, suggested_action, model_version, unique_identifier)
     VALUES ((SELECT MAX(id) FROM prediction_runs), ?, ?, 9999, 1, 2, 3, 'strong_buy', 'buy', 'poison', ?)`,
    [FOX, later, FOX_UID]
  );
  await exec(db, `UPDATE catalog_cards SET tcgplayerPrices = ?, syncedAt = ? WHERE cardId = ?`, [
    JSON.stringify({ holofoil: { low: 1, mid: 2, high: 3, market: 7777 * spike } }),
    `${later} 06:00:00`,
    FOX,
  ]);
  await exec(db, `DELETE FROM graded_prices WHERE cardId = ?`, [FOX]);
  await exec(
    db,
    `INSERT INTO graded_prices (cardId, variantKey, grader, grade, price, soldListings, fetchedAt, verified)
     VALUES (?, 'holofoil', 'PSA', '10', ?, 9, ?, 1)`,
    [FOX, 8888 * spike, `${later} 08:00:00`]
  );
}
