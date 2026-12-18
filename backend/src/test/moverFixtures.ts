/**
 * Synthetic price feeds for mover tests: a minimal copy of the price tables
 * in the in-memory database, plus deterministic generators. Nothing here is
 * production data.
 */

import { getDb } from '../db/database';
import { marketMigrations } from '../db/migrationModules/market';

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()));
  });

export const all = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows || []) as T[])));
  });

const TABLES = [
  'price_history',
  'card_mappings',
  'catalog_cards',
  'graded_price_history',
  'graded_prices',
  'onepiece_price_history',
  'onepiece_catalog',
  'market_summaries',
];

export async function createMoverSchema(): Promise<void> {
  for (const table of TABLES) await run(`DROP TABLE IF EXISTS ${table}`);
  await run(`CREATE TABLE price_history (
    uniqueIdentifier TEXT NOT NULL DEFAULT '',
    date TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'tcgcsv',
    productId INTEGER,
    price REAL,
    subTypeName TEXT,
    productName TEXT,
    groupName TEXT,
    lowPrice REAL,
    highPrice REAL,
    marketPrice REAL,
    volume INTEGER,
    PRIMARY KEY (uniqueIdentifier, date, source)
  )`);
  await run('CREATE INDEX idx_price_history_date ON price_history(date)');
  await run(`CREATE TABLE card_mappings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cardId TEXT NOT NULL,
    productId INTEGER,
    cardName TEXT NOT NULL,
    setId TEXT NOT NULL,
    setName TEXT NOT NULL,
    cardNumber TEXT,
    rarity TEXT,
    tcgplayerProductId TEXT,
    uniqueIdentifier TEXT NOT NULL UNIQUE,
    imageSmall TEXT,
    imageLarge TEXT,
    variantKey TEXT DEFAULT 'normal',
    language TEXT NOT NULL DEFAULT 'en',
    matchName TEXT
  )`);
  await run(`CREATE TABLE catalog_cards (
    cardId TEXT PRIMARY KEY,
    cardName TEXT NOT NULL,
    setId TEXT NOT NULL,
    setName TEXT NOT NULL,
    setReleaseDate TEXT,
    cardNumber TEXT,
    rarity TEXT,
    imageSmall TEXT,
    imageLarge TEXT,
    tcgplayerProductId TEXT,
    tcgplayerPrices TEXT,
    language TEXT NOT NULL DEFAULT 'en',
    matchName TEXT,
    dexId INTEGER
  )`);
  await run(`CREATE TABLE graded_price_history (
    cardId TEXT NOT NULL,
    variantKey TEXT NOT NULL DEFAULT 'normal',
    date TEXT NOT NULL,
    grader TEXT NOT NULL,
    grade TEXT NOT NULL,
    price REAL,
    soldListings INTEGER DEFAULT 0,
    listedCount INTEGER,
    productId TEXT,
    verified INTEGER DEFAULT 0,
    sourceUrl TEXT,
    source TEXT NOT NULL DEFAULT 'pricecharting',
    PRIMARY KEY (cardId, variantKey, date, grader, grade)
  )`);
  await run(`CREATE TABLE graded_prices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cardId TEXT NOT NULL,
    variantKey TEXT NOT NULL DEFAULT 'normal',
    cardName TEXT,
    setId TEXT,
    setName TEXT,
    grader TEXT NOT NULL,
    grade TEXT NOT NULL,
    price REAL,
    UNIQUE(cardId, variantKey, grader, grade)
  )`);
  await run(`CREATE TABLE onepiece_price_history (
    catalogId TEXT NOT NULL,
    date TEXT NOT NULL,
    marketPrice REAL,
    inventoryPrice REAL,
    source TEXT NOT NULL DEFAULT 'optcg',
    PRIMARY KEY (catalogId, date, source)
  )`);
  await run(`CREATE TABLE onepiece_catalog (
    catalogId TEXT PRIMARY KEY,
    cardSetId TEXT NOT NULL,
    cardImageId TEXT NOT NULL,
    cardName TEXT NOT NULL,
    setId TEXT NOT NULL,
    setName TEXT NOT NULL,
    rarity TEXT,
    imageUrl TEXT,
    marketPrice REAL,
    inventoryPrice REAL
  )`);
  for (const migration of marketMigrations) await migration.up(getDb());
}

/** Small deterministic generator (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type PriceBook = Record<string, number>;

/** `count` series priced between $3 and $60, in whole cents. */
export function makeBook(prefix: string, count: number, seed: number): PriceBook {
  const random = seededRandom(seed);
  const book: PriceBook = {};
  for (let i = 0; i < count; i++) {
    book[`${prefix}|${String(i).padStart(3, '0')}|card${i}|normal`] =
      Math.round((3 + random() * 57) * 100) / 100;
  }
  return book;
}

/** A genuine next day: `share` of the series drift by up to `maxPct` percent. */
export function driftBook(book: PriceBook, seed: number, share = 0.4, maxPct = 4): PriceBook {
  const random = seededRandom(seed);
  const next: PriceBook = {};
  for (const [key, price] of Object.entries(book)) {
    if (random() < share) {
      const pct = (random() * 2 - 1) * maxPct;
      next[key] = Math.max(0.01, Math.round(price * (1 + pct / 100) * 100) / 100);
    } else {
      next[key] = price;
    }
  }
  return next;
}

export function addDays(isoDate: string, delta: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export async function writeRawDay(source: string, date: string, book: PriceBook): Promise<void> {
  await run('BEGIN');
  for (const [key, price] of Object.entries(book)) {
    await run(
      `INSERT OR REPLACE INTO price_history
         (uniqueIdentifier, date, source, productId, price, subTypeName, productName, groupName, marketPrice)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [key, date, source, 1000, price, 'Normal', key.split('|')[2], 'Test Set', price]
    );
  }
  await run('COMMIT');
}

export async function writeOnePieceDay(date: string, book: PriceBook, source = 'optcg') {
  await run('BEGIN');
  for (const [key, price] of Object.entries(book)) {
    await run(
      `INSERT OR REPLACE INTO onepiece_price_history (catalogId, date, marketPrice, inventoryPrice, source)
       VALUES (?, ?, ?, ?, ?)`,
      [key, date, price, price, source]
    );
  }
  await run('COMMIT');
}

export async function writeSlabDay(
  date: string,
  book: PriceBook,
  options: { productId?: string; verified?: number } = {}
): Promise<void> {
  await run('BEGIN');
  for (const [cardId, price] of Object.entries(book)) {
    await run(
      `INSERT OR REPLACE INTO graded_price_history
         (cardId, variantKey, date, grader, grade, price, productId, verified, source)
       VALUES (?, 'normal', ?, 'psa', '10', ?, ?, ?, 'pricecharting')`,
      [cardId, date, price, options.productId ?? `pc-${cardId}`, options.verified ?? 1]
    );
  }
  await run('COMMIT');
}

/**
 * Write a run of genuine days ending on `endDate`, each drifting from the one
 * before. Returns the book of every day written, keyed by date.
 */
export async function writeGenuineDays(
  writer: (date: string, book: PriceBook) => Promise<void>,
  startBook: PriceBook,
  endDate: string,
  dayCount: number,
  seed: number,
  skip: (date: string) => boolean = () => false
): Promise<Record<string, PriceBook>> {
  const books: Record<string, PriceBook> = {};
  let book = startBook;
  for (let i = dayCount - 1; i >= 0; i--) {
    const date = addDays(endDate, -i);
    book = driftBook(book, seed + (dayCount - i));
    if (skip(date)) continue;
    books[date] = book;
    await writer(date, book);
  }
  return books;
}

export async function mapRawCard(
  key: string,
  info: { cardId: string; name: string; image?: string | null; rarity?: string | null }
): Promise<void> {
  await run(
    `INSERT OR REPLACE INTO card_mappings
       (cardId, productId, cardName, setId, setName, cardNumber, rarity, uniqueIdentifier, imageSmall, imageLarge)
     VALUES (?, 1000, ?, 'test1', 'Test Set', '1', ?, ?, ?, ?)`,
    [
      info.cardId,
      info.name,
      info.rarity ?? 'Rare Holo',
      key,
      info.image ?? null,
      info.image ?? null,
    ]
  );
}

export const exec = run;
