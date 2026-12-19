/**
 * A small invented catalog for tests that compare a card record's price with
 * the `/api/quotes` answer for the same card. It carries every table the
 * search queries, the quote service and the list enrichment read. Nothing here
 * is production data.
 */

import { getDb } from '../db/database';
import { pricingMigrations } from '../db/migrationModules/pricing';

export const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()));
  });

/** The instant every test in this fixture asks from. */
export const MARK_NOW = '2026-12-18T20:00:00Z';
export const markClock = { now: () => new Date(MARK_NOW) };

const SCHEMA = [
  `CREATE TABLE catalog_cards (cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL,
     setName TEXT NOT NULL, setReleaseDate TEXT, cardNumber TEXT, rarity TEXT, types TEXT, artist TEXT,
     imageSmall TEXT, imageLarge TEXT, tcgplayerProductId TEXT, tcgplayerPrices TEXT, syncedAt TEXT,
     language TEXT NOT NULL DEFAULT 'en', matchName TEXT)`,
  `CREATE TABLE card_mappings (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL, cardNumber TEXT, rarity TEXT,
     tcgplayerProductId TEXT, uniqueIdentifier TEXT NOT NULL UNIQUE, variantKey TEXT DEFAULT 'normal',
     language TEXT NOT NULL DEFAULT 'en', matchName TEXT)`,
  `CREATE TABLE price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL,
     source TEXT NOT NULL, productId INTEGER, price REAL, subTypeName TEXT, lowPrice REAL,
     highPrice REAL, marketPrice REAL, PRIMARY KEY (uniqueIdentifier, date, source))`,
  `CREATE TABLE canonical_price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL,
     price REAL NOT NULL, marketPrice REAL, lowPrice REAL, highPrice REAL, volume INTEGER,
     source TEXT NOT NULL, PRIMARY KEY (uniqueIdentifier, date))`,
  `CREATE TABLE graded_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     variantKey TEXT NOT NULL DEFAULT 'normal', grader TEXT NOT NULL, grade TEXT NOT NULL,
     price REAL, soldListings INTEGER, fetchedAt TEXT, productId TEXT, verified INTEGER DEFAULT 0,
     sourceUrl TEXT, lastSoldDate TEXT, lastSoldPrice REAL, listedLow REAL, listedAvg REAL,
     listedCount INTEGER, listedFetchedAt TEXT)`,
  `CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, runType TEXT NOT NULL,
     runDate TEXT, status TEXT NOT NULL, completedAt TEXT)`,
  `CREATE TABLE prediction_runs (id INTEGER PRIMARY KEY AUTOINCREMENT)`,
  `CREATE TABLE card_predictions (card_id TEXT, run_id INTEGER, current_price REAL,
     expected_30d_return REAL, expected_90d_return REAL, confidence_score REAL, risk_score REAL,
     category TEXT, suggested_action TEXT)`,
  `CREATE TABLE population_cache (cardId TEXT, payload TEXT, fetchedAt INTEGER)`,
];

const TABLES = [
  'catalog_cards',
  'card_mappings',
  'price_history',
  'canonical_price_history',
  'graded_prices',
  'sync_runs',
  'prediction_runs',
  'card_predictions',
  'population_cache',
  'pricing_mapping_quarantine',
];

/** Two finishes; the relay's newest rows restate an older figure, and the last real read is lower. */
export const FOX = 'tst1-215';
/** Normal and reverse holofoil; the reverse is the dearer print. */
export const MARSH = 'tst1-7';
/** First edition and unlimited holofoil; the first edition is the dearer print. */
export const DRAKE = 'tst0-4';
/** Priced only by the copy on its catalog record. */
export const GLIMMER = 'tst1-50';
/** In the catalog with no price anywhere. */
export const MOTH = 'tst1-90';
/** Its only stored figure is a zero. */
export const ZERO = 'tst1-91';

export const MARK_CARD_IDS = [FOX, MARSH, DRAKE, GLIMMER, MOTH, ZERO];

/** Days with a completed price update. Rows filed on any other day are copies. */
const RUN_DAYS: Array<[string, string]> = [
  ['2026-11-29', '2026-11-29 07:18:32'],
  ['2026-11-30', '2026-11-30 07:18:01'],
  ['2026-12-04', '2026-12-04 07:20:10'],
  ['2026-12-05', '2026-12-05 07:19:44'],
];

interface FixtureCard {
  id: string;
  name: string;
  setId: string;
  setName: string;
  number: string;
  release: string;
  prices: Record<string, { market: number; low?: number; mid?: number; high?: number }> | null;
  /** variant key → identifier */
  mappings: Record<string, string>;
}

const CARDS: FixtureCard[] = [
  {
    id: FOX,
    name: 'Emberfox VMAX',
    setId: 'tst1',
    setName: 'Test Skies',
    number: '215',
    release: '2021/08/27',
    prices: {
      holofoil: { low: 1699.99, mid: 2264.7, high: 24381.45, market: 2264.7 },
      reverseHolofoil: { low: 9.5, mid: 12, high: 30, market: 11.25 },
    },
    mappings: {
      holofoil: 'tst1|215|emberfoxvmax|holofoil',
      reverseHolofoil: 'tst1|215|emberfoxvmax|reverseholofoil',
    },
  },
  {
    id: MARSH,
    name: 'Marshwing',
    setId: 'tst1',
    setName: 'Test Skies',
    number: '7',
    release: '2021/08/27',
    prices: {
      normal: { low: 2.5, mid: 3.2, high: 6, market: 3 },
      reverseHolofoil: { low: 6, mid: 7.6, high: 15, market: 7.5 },
    },
    mappings: {
      normal: 'tst1|7|marshwing|normal',
      reverseHolofoil: 'tst1|7|marshwing|reverseholofoil',
    },
  },
  {
    id: DRAKE,
    name: 'Cinderdrake',
    setId: 'tst0',
    setName: 'Test Origin',
    number: '4',
    release: '1999/01/09',
    prices: {
      '1stEditionHolofoil': { low: 4500, mid: 5200, high: 9000, market: 5100 },
      holofoil: { low: 350, mid: 420, high: 800, market: 410 },
    },
    mappings: {
      '1stEditionHolofoil': 'tst0|4|cinderdrake|1steditionholofoil',
      holofoil: 'tst0|4|cinderdrake|holofoil',
    },
  },
  {
    id: GLIMMER,
    name: 'Glimmerpaw',
    setId: 'tst1',
    setName: 'Test Skies',
    number: '50',
    release: '2021/08/27',
    prices: { holofoil: { low: 38, mid: 44, high: 70, market: 42.5 } },
    mappings: {},
  },
  {
    id: MOTH,
    name: 'Quietmoth',
    setId: 'tst1',
    setName: 'Test Skies',
    number: '90',
    release: '2021/08/27',
    prices: null,
    mappings: {},
  },
  {
    id: ZERO,
    name: 'Zeroling',
    setId: 'tst1',
    setName: 'Test Skies',
    number: '91',
    release: '2021/08/27',
    prices: null,
    mappings: { normal: 'tst1|91|zeroling|normal' },
  },
];

export const identifierOf = (cardId: string, variantKey: string): string => {
  const card = CARDS.find((c) => c.id === cardId);
  const identifier = card?.mappings[variantKey];
  if (!identifier) throw new Error(`no ${variantKey} mapping for ${cardId}`);
  return identifier;
};

export const history = (
  uid: string,
  date: string,
  source: string,
  market: number,
  low: number | null = null,
  high: number | null = null
): Promise<void> =>
  run(
    `INSERT INTO price_history (uniqueIdentifier, date, source, productId, price, subTypeName, lowPrice, highPrice, marketPrice)
     VALUES (?, ?, ?, 246723, ?, NULL, ?, ?, ?)`,
    [uid, date, source, market, low, high, market]
  );

const day = (n: number): string => `2026-12-${String(n).padStart(2, '0')}`;

export async function seedRecordMarkCatalog(): Promise<void> {
  for (const table of TABLES) await run(`DROP TABLE IF EXISTS ${table}`);
  for (const sql of SCHEMA) await run(sql);
  for (const migration of pricingMigrations) await migration.up(getDb());

  for (const card of CARDS) {
    await run(
      `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber, rarity,
         imageSmall, imageLarge, tcgplayerProductId, tcgplayerPrices, syncedAt, language)
       VALUES (?, ?, ?, ?, ?, ?, 'Rare', ?, ?, '246723', ?, '2026-11-30 06:36:04', 'en')`,
      [
        card.id,
        card.name,
        card.setId,
        card.setName,
        card.release,
        card.number,
        `https://images.example.test/${card.id}.png`,
        `https://images.example.test/${card.id}_hires.png`,
        card.prices ? JSON.stringify(card.prices) : null,
      ]
    );
    for (const [variantKey, uid] of Object.entries(card.mappings)) {
      await run(
        `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, rarity, tcgplayerProductId, uniqueIdentifier, variantKey)
         VALUES (?, ?, ?, ?, ?, 'Rare', '246723', ?, ?)`,
        [card.id, card.name, card.setId, card.setName, card.number, uid, variantKey]
      );
    }
  }
  for (const [runDate, completedAt] of RUN_DAYS) {
    await run(
      `INSERT INTO sync_runs (runType, runDate, status, completedAt) VALUES ('price_update', ?, 'completed', ?)`,
      [runDate, completedAt]
    );
  }

  // Emberfox holofoil. The relay read 2,145.10 at the end of November and
  // 2,069.14 on 4-5 December; every later row is a copy of the older figure.
  const foxHolo = identifierOf(FOX, 'holofoil');
  for (const date of ['2026-11-29', '2026-11-30', day(1), day(2), day(3)]) {
    await history(foxHolo, date, 'tcgdex', 2145.1, 1625.96, 6000);
  }
  for (const date of [day(4), day(5)])
    await history(foxHolo, date, 'tcgdex', 2069.14, 1648.99, 6000);
  for (let n = 6; n <= 18; n++) await history(foxHolo, day(n), 'tcgdex', 2145.1, 1625.96, 6000);
  for (const date of ['2026-11-29', '2026-11-30', day(4), day(5), day(17), day(18)]) {
    await history(foxHolo, date, 'catalog_fallback', 2264.7, 1699.99, 24381.45);
  }
  await history(identifierOf(FOX, 'reverseHolofoil'), day(5), 'tcgdex', 11.25, 9.5, 30);

  await history(identifierOf(MARSH, 'normal'), day(5), 'tcgdex', 3.1, 2.5, 6);
  await history(identifierOf(MARSH, 'reverseHolofoil'), day(5), 'tcgdex', 7.4, 6, 15);

  await history(identifierOf(DRAKE, '1stEditionHolofoil'), day(5), 'tcgdex', 5000, 4500, 9000);
  await history(identifierOf(DRAKE, 'holofoil'), day(5), 'tcgdex', 400, 350, 800);

  await history(identifierOf(ZERO, 'normal'), day(5), 'tcgdex', 0);
}

export async function dropRecordMarkCatalog(): Promise<void> {
  for (const table of TABLES) await run(`DROP TABLE IF EXISTS ${table}`);
}
