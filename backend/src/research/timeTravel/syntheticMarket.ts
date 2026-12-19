/**
 * A small, fully synthetic market for evaluation tests: invented cards with
 * generated price paths, written into whichever database `getDb()` points at
 * (the in-memory database under Jest). Nothing here reads real data.
 */
import { getDb } from '../../db/database';
import { dbRun } from '../../db/promisified';
import { labelMigrations } from '../labels/migrations';
import { addDays } from '../labels/policy';
import { seededRandom } from './seeded';

const BASE_TABLES: string[] = [
  `CREATE TABLE IF NOT EXISTS card_mappings (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     cardId TEXT NOT NULL, productId INTEGER, cardName TEXT NOT NULL,
     setId TEXT NOT NULL, setName TEXT NOT NULL, cardNumber TEXT, rarity TEXT,
     variantKey TEXT DEFAULT 'normal', tcgplayerProductId TEXT,
     uniqueIdentifier TEXT NOT NULL UNIQUE, language TEXT NOT NULL DEFAULT 'en',
     matchName TEXT, imageSmall TEXT, imageLarge TEXT,
     createdAt TEXT DEFAULT (datetime('now')), updatedAt TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS catalog_cards (
     cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL,
     setName TEXT NOT NULL, setReleaseDate TEXT, cardNumber TEXT, rarity TEXT,
     language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE IF NOT EXISTS price_history (
     uniqueIdentifier TEXT NOT NULL DEFAULT '', date TEXT NOT NULL,
     source TEXT NOT NULL DEFAULT 'tcgcsv', productId INTEGER, price REAL,
     subTypeName TEXT, productName TEXT, groupName TEXT, lowPrice REAL, highPrice REAL,
     marketPrice REAL, volume INTEGER, PRIMARY KEY (uniqueIdentifier, date, source))`,
  `CREATE TABLE IF NOT EXISTS onepiece_price_history (
     catalogId TEXT NOT NULL, date TEXT NOT NULL, marketPrice REAL, inventoryPrice REAL,
     source TEXT NOT NULL DEFAULT 'optcg', PRIMARY KEY (catalogId, date, source))`,
  `CREATE TABLE IF NOT EXISTS graded_prices (
     id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     variantKey TEXT NOT NULL DEFAULT 'normal', cardName TEXT, setId TEXT, setName TEXT,
     grader TEXT NOT NULL, grade TEXT NOT NULL, price REAL, soldListings INTEGER DEFAULT 0,
     fetchedAt TEXT DEFAULT (datetime('now')), productId TEXT, matchScore REAL,
     verified INTEGER DEFAULT 0, UNIQUE(cardId, variantKey, grader, grade))`,
  `CREATE TABLE IF NOT EXISTS graded_price_history (
     cardId TEXT NOT NULL, variantKey TEXT NOT NULL DEFAULT 'normal', date TEXT NOT NULL,
     grader TEXT NOT NULL, grade TEXT NOT NULL, price REAL, soldListings INTEGER DEFAULT 0,
     listedCount INTEGER, productId TEXT, verified INTEGER DEFAULT 0, sourceUrl TEXT,
     source TEXT NOT NULL DEFAULT 'pricecharting',
     PRIMARY KEY (cardId, variantKey, date, grader, grade))`,
  `CREATE TABLE IF NOT EXISTS population_history (
     cardId TEXT NOT NULL, date TEXT NOT NULL, psaTotal INTEGER, psa10 INTEGER, psa9 INTEGER,
     cgcTotal INTEGER, cgc10 INTEGER, verified INTEGER DEFAULT 0, productId TEXT,
     PRIMARY KEY (cardId, date))`,
  `CREATE TABLE IF NOT EXISTS calibration_samples (
     id INTEGER PRIMARY KEY AUTOINCREMENT, horizon INTEGER NOT NULL, card_id TEXT NOT NULL,
     run_id INTEGER, signal_score REAL NOT NULL, predicted_return REAL NOT NULL,
     actual_return REAL NOT NULL, source TEXT NOT NULL DEFAULT 'forward_test',
     prediction_date TEXT, created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_calibration_samples
     ON calibration_samples(horizon, card_id, source, prediction_date)`,
  `CREATE TABLE IF NOT EXISTS calibration_model (
     horizon INTEGER PRIMARY KEY, model_json TEXT NOT NULL,
     sample_count INTEGER NOT NULL DEFAULT 0, built_at TEXT NOT NULL)`,
  ...['backtest_runs', 'slab_backtest_runs'].map(
    (table) => `CREATE TABLE IF NOT EXISTS ${table} (
     id INTEGER PRIMARY KEY AUTOINCREMENT, backtest_date TEXT NOT NULL,
     window_days INTEGER DEFAULT 90, cards_tested INTEGER DEFAULT 0,
     directional_accuracy REAL, mape REAL, top10_avg_return REAL, market_avg_return REAL,
     strong_buy_false_positive_rate REAL, avoid_avg_return REAL, category_performance TEXT,
     sharpe_ratio REAL, max_drawdown REAL, win_rate REAL, profit_factor REAL,
     market_median_return REAL, market_return_std_dev REAL, rank_ic REAL, mean_bias REAL,
     baseline_avg_return REAL, hit_rate REAL, created_at TEXT DEFAULT (datetime('now')))`
  ),
  ...[
    ['prediction_runs', 'card_predictions', 'prediction_results'],
    ['slab_prediction_runs', 'slab_predictions', 'slab_prediction_results'],
  ].flatMap(([runs, predictions, results]) => [
    `CREATE TABLE IF NOT EXISTS ${runs} (
       id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT DEFAULT (datetime('now')),
       model_version TEXT NOT NULL DEFAULT 'test', notes TEXT)`,
    `CREATE TABLE IF NOT EXISTS ${predictions} (
       id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, card_id TEXT NOT NULL,
       prediction_date TEXT NOT NULL, current_price REAL,
       expected_7d_return REAL, expected_30d_return REAL, expected_90d_return REAL,
       expected_180d_return REAL, expected_365d_return REAL,
       confidence_score INTEGER DEFAULT 0, category TEXT, unique_identifier TEXT,
       variant_key TEXT, signal_score REAL, last_history_date TEXT)`,
    `CREATE TABLE IF NOT EXISTS ${results} (
       id INTEGER PRIMARY KEY AUTOINCREMENT, prediction_id INTEGER NOT NULL UNIQUE,
       actual_7d_price REAL, actual_30d_price REAL, actual_90d_price REAL,
       actual_180d_price REAL, actual_365d_price REAL,
       actual_7d_return REAL, actual_30d_return REAL, actual_90d_return REAL,
       actual_180d_return REAL, actual_365d_return REAL,
       error_7d REAL, error_30d REAL, error_90d REAL, error_180d REAL, error_365d REAL,
       direction_correct_7d INTEGER DEFAULT 0, direction_correct_30d INTEGER DEFAULT 0,
       direction_correct_90d INTEGER DEFAULT 0, direction_correct_180d INTEGER DEFAULT 0,
       direction_correct_365d INTEGER DEFAULT 0, status TEXT DEFAULT 'pending')`,
  ]),
];

const DATA_TABLES = [
  'card_mappings',
  'catalog_cards',
  'price_history',
  'onepiece_price_history',
  'graded_prices',
  'graded_price_history',
  'population_history',
  'calibration_samples',
  'calibration_model',
  'calibration_artifacts',
  'backtest_runs',
  'slab_backtest_runs',
  'prediction_runs',
  'card_predictions',
  'prediction_results',
  'slab_prediction_runs',
  'slab_predictions',
  'slab_prediction_results',
];

/** Creates the evaluation tables (same shape as production) plus the research migrations. */
export async function createSyntheticSchema(): Promise<void> {
  for (const sql of BASE_TABLES) await dbRun(sql);
  for (const migration of labelMigrations) await migration.up(getDb());
}

export async function clearSyntheticData(): Promise<void> {
  for (const table of DATA_TABLES) await dbRun(`DELETE FROM ${table}`);
}

export async function dropSyntheticSchema(): Promise<void> {
  for (const table of DATA_TABLES) await dbRun(`DROP TABLE IF EXISTS ${table}`);
}

export type Quote = [date: string, price: number];

export interface PathOptions {
  start: string;
  /** Number of quotes. */
  points: number;
  startPrice: number;
  /** Days between quotes (1 = daily). */
  stepDays?: number;
  /** Compounded move per quote, e.g. 0.002 = +0.2%. */
  drift?: number;
  /** Size of the seeded wobble around the drift, as a share of price. */
  noise?: number;
  seed?: number;
}

/** A deterministic price path: geometric drift with a seeded wobble, rounded to cents. */
export function syntheticPath(options: PathOptions): Quote[] {
  const { start, points, startPrice, stepDays = 1, drift = 0, noise = 0.01, seed = 1 } = options;
  const random = seededRandom(seed);
  const out: Quote[] = [];
  let price = startPrice;
  for (let i = 0; i < points; i++) {
    if (i > 0) price *= 1 + drift + (random() - 0.5) * 2 * noise;
    out.push([addDays(start, i * stepDays), Math.max(0.01, Math.round(price * 100) / 100)]);
  }
  return out;
}

export interface SyntheticRawCard {
  cardId: string;
  cardName: string;
  uniqueIdentifier?: string;
  rarity?: string;
  setId?: string;
  setName?: string;
  cardNumber?: string;
  setReleaseDate?: string;
}

export async function addRawCard(card: SyntheticRawCard): Promise<string> {
  const uid = card.uniqueIdentifier ?? `${card.cardId}:holofoil`;
  const setId = card.setId ?? 'syn1';
  const setName = card.setName ?? 'Synthetic Set';
  await dbRun(
    `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, rarity, uniqueIdentifier)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      card.cardId,
      card.cardName,
      setId,
      setName,
      card.cardNumber ?? '1/100',
      card.rarity ?? 'Rare Holo',
      uid,
    ]
  );
  await dbRun(
    `INSERT OR IGNORE INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber, rarity)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      card.cardId,
      card.cardName,
      setId,
      setName,
      card.setReleaseDate ?? '2020-01-01',
      card.cardNumber ?? '1/100',
      card.rarity ?? 'Rare Holo',
    ]
  );
  return uid;
}

export async function addRawQuotes(
  uniqueIdentifier: string,
  quotes: readonly Quote[],
  source = 'tcgcsv'
): Promise<void> {
  for (const [date, price] of quotes) {
    await dbRun(
      `INSERT OR REPLACE INTO price_history (uniqueIdentifier, date, source, price, marketPrice, volume)
       VALUES (?, ?, ?, ?, ?, 5)`,
      [uniqueIdentifier, date, source, price, price]
    );
  }
}

export interface SyntheticSlab {
  cardId: string;
  cardName: string;
  variantKey?: string;
  /** Today's PSA 10 mark in `graded_prices` (the present-day table). */
  currentPrice: number;
  verified?: boolean;
  soldListings?: number;
}

export async function addSlabCard(slab: SyntheticSlab): Promise<void> {
  await dbRun(
    `INSERT OR REPLACE INTO graded_prices
       (cardId, variantKey, cardName, setId, setName, grader, grade, price, soldListings, verified)
     VALUES (?, ?, ?, 'syn1', 'Synthetic Set', 'psa', '10', ?, ?, ?)`,
    [
      slab.cardId,
      slab.variantKey ?? 'normal',
      slab.cardName,
      slab.currentPrice,
      slab.soldListings ?? 10,
      slab.verified === false ? 0 : 1,
    ]
  );
}

export async function addSlabQuotes(
  cardId: string,
  quotes: readonly Quote[],
  variantKey = 'normal',
  options: { verified?: boolean; soldListings?: number } = {}
): Promise<void> {
  for (const [date, price] of quotes) {
    await dbRun(
      `INSERT OR REPLACE INTO graded_price_history
         (cardId, variantKey, date, grader, grade, price, soldListings, verified, source)
       VALUES (?, ?, ?, 'psa', '10', ?, ?, ?, 'pricecharting')`,
      [
        cardId,
        variantKey,
        date,
        price,
        options.soldListings ?? 10,
        options.verified === false ? 0 : 1,
      ]
    );
  }
}

export async function addPopulation(cardId: string, date: string, psa10: number): Promise<void> {
  await dbRun(
    `INSERT OR REPLACE INTO population_history (cardId, date, psaTotal, psa10, verified)
     VALUES (?, ?, ?, ?, 1)`,
    [cardId, date, psa10 * 3, psa10]
  );
}
