/**
 * Price feeds the mover selection can read, one per game and basis.
 * Each feed knows its own table, its sources in priority order, and how to
 * read one snapshot day, a set of series paths, and catalog details.
 *
 * Every query here is bounded: one day by its date index, or a list of series
 * by primary key. Nothing scans a date range across the whole table.
 */

import sqlite3 from 'sqlite3';
import { getDatabasePath, getDb } from '../db/database';
import { logger } from '../utils/logger';
import { MOVER_FEED_SOURCES, isUsdMoverFinish } from './topMoversQuality';

export type MoverGame = 'pokemon' | 'onepiece';
export type MoverBasis = 'raw' | 'psa10';
/** What the compared price is: a market price guide or a sold-price guide. Never an ask. */
export type MoverPriceKind = 'market' | 'sale';

export const MOVER_GAMES: readonly MoverGame[] = ['pokemon', 'onepiece'];
export const MOVER_BASES: readonly MoverBasis[] = ['raw', 'psa10'];

export interface FeedMeta {
  productId?: number | string | null;
  productName?: string | null;
  subTypeName?: string | null;
  groupName?: string | null;
  verified?: boolean;
}

export interface FeedRow {
  key: string;
  source: string;
  cents: number;
  productId: string | null;
  meta: FeedMeta;
}

export interface FeedPathRow {
  key: string;
  source: string;
  date: string;
  cents: number;
  productId: string | null;
}

export interface FeedCatalogInfo {
  productName: string | null;
  cardId: string | null;
  setId: string | null;
  setName: string | null;
  cardNumber: string | null;
  rarity: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  tcgplayerProductId: string | null;
  /** Catalog price blob for the card's finishes, when the catalog has one. */
  tcgplayerPrices: string | null;
}

export interface MoverFeed {
  game: MoverGame;
  basis: MoverBasis;
  priceKind: MoverPriceKind;
  /** Plain description of the compared price, for the response and the page. */
  basisLabel: string;
  /** Feeds in priority order. Both endpoints of a series always share one. */
  sources: readonly string[];
  sourceLabels: Record<string, string>;
  /** Server floors, in cents. */
  minPriceCents: number;
  minAbsCents: number;
  /** As-of older than this many calendar days is reported as stale. */
  staleAfterDays: number;
  /** Most recent distinct days with any rows, newest first. */
  latestDates(limit: number, notBefore: string): Promise<string[]>;
  /** Total rows on a day, from the index alone. */
  countOnDate(date: string): Promise<number>;
  /**
   * A cheap signature of the table (newest days, their row counts, highest row
   * id), read from indexes only. It changes when rows are added or replaced;
   * an in-place correction is caught by comparing the endpoint days instead.
   */
  changeToken(): Promise<string>;
  scanDate(date: string): Promise<FeedRow[]>;
  /** Rows for the given series between two days, optionally from one source only. */
  paths(
    keys: readonly string[],
    fromDate: string,
    toDate: string,
    source?: string
  ): Promise<FeedPathRow[]>;
  enrich(keys: readonly string[]): Promise<Map<string, FeedCatalogInfo>>;
  isComparable(key: string, meta: FeedMeta): boolean;
  /** Identity used when two finishes of one card should count once. */
  cardIdOf(key: string): string | null;
}

const IN_CHUNK = 400;

export function toCents(price: unknown): number {
  const value = Number(price);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 100);
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

let reader: sqlite3.Database | null = null;
let readerUnavailable = false;

/**
 * Day scans run on their own read-only connection. The app's connection runs
 * one statement at a time, so a scan there would hold up every other request.
 * An in-memory database has a single connection by nature.
 */
function readDb(): sqlite3.Database {
  const file = getDatabasePath();
  if (readerUnavailable || file === ':memory:' || file.startsWith('file::memory:')) return getDb();
  if (!reader) {
    const opened = new sqlite3.Database(file, sqlite3.OPEN_READONLY, (err) => {
      if (!err) return;
      logger.warn('Mover read connection unavailable; using the shared one', {
        error: err.message,
      });
      readerUnavailable = true;
      if (reader === opened) reader = null;
    });
    opened.configure('busyTimeout', 30000);
    reader = opened;
  }
  return reader;
}

const dbGet = <T>(sql: string, params: unknown[] = []): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    readDb().get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row as T | undefined);
    });
  });

const dbAll = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    readDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve((rows || []) as T[]);
    });
  });

/** Newest days with their row counts, plus the table's highest row id. */
async function tableChangeToken(
  feed: Pick<MoverFeed, 'latestDates' | 'countOnDate'>,
  table: string
): Promise<string> {
  const dates = await feed.latestDates(3, '0000-00-00');
  const parts: string[] = [];
  for (const date of dates) parts.push(`${date}=${await feed.countOnDate(date)}`);
  const top = await dbGet<{ r: number | null }>(`SELECT MAX(rowid) AS r FROM ${table}`);
  return `${parts.join(',')}#${top?.r ?? 0}`;
}

async function walkDates(
  nextBefore: (cursor: string) => Promise<string | null | undefined>,
  limit: number,
  notBefore: string
): Promise<string[]> {
  const dates: string[] = [];
  let cursor = '9999-12-31';
  while (dates.length < limit) {
    const date = await nextBefore(cursor);
    if (!date || date < notBefore) break;
    dates.push(date);
    cursor = date;
  }
  return dates;
}

/* ------------------------------------------------------------------ Pokémon raw */

const RAW_SOURCE_SQL = MOVER_FEED_SOURCES.map((s) => `'${s}'`).join(', ');

export const pokemonRawFeed: MoverFeed = {
  game: 'pokemon',
  basis: 'raw',
  priceKind: 'market',
  basisLabel: 'Raw Near Mint market price',
  sources: MOVER_FEED_SOURCES,
  sourceLabels: {
    catalog_fallback: 'TCGplayer catalog price',
    tcgcsv: 'TCGplayer daily price file',
    tcgdex: 'TCGdex',
  },
  minPriceCents: 100,
  minAbsCents: 100,
  staleAfterDays: 2,
  latestDates: (limit, notBefore) =>
    walkDates(
      async (cursor) =>
        (
          await dbGet<{ d: string | null }>(
            'SELECT MAX(date) AS d FROM price_history WHERE date < ?',
            [cursor]
          )
        )?.d,
      limit,
      notBefore
    ),
  countOnDate: async (date) =>
    (await dbGet<{ n: number }>('SELECT COUNT(*) AS n FROM price_history WHERE date = ?', [date]))
      ?.n ?? 0,
  changeToken: () => tableChangeToken(pokemonRawFeed, 'price_history'),
  scanDate: async (date) => {
    const rows = await dbAll<{
      key: string;
      source: string;
      price: number;
      productId: number | null;
      productName: string | null;
      subTypeName: string | null;
      groupName: string | null;
    }>(
      `SELECT uniqueIdentifier AS key, source, COALESCE(marketPrice, price, 0) AS price,
              productId, productName, subTypeName, groupName
       FROM price_history
       WHERE date = ?
         AND source IN (${RAW_SOURCE_SQL})
         AND uniqueIdentifier IS NOT NULL
         AND TRIM(uniqueIdentifier) <> ''`,
      [date]
    );
    const out: FeedRow[] = [];
    for (const row of rows) {
      const cents = toCents(row.price);
      if (cents <= 0) continue;
      out.push({
        key: row.key,
        source: row.source,
        cents,
        // TCGplayer product ids are not stable across these feeds; the series key is the identity.
        productId: null,
        meta: {
          productId: row.productId,
          productName: row.productName,
          subTypeName: row.subTypeName,
          groupName: row.groupName,
        },
      });
    }
    return out;
  },
  paths: async (keys, fromDate, toDate, source) => {
    const out: FeedPathRow[] = [];
    for (const batch of chunks(keys, IN_CHUNK)) {
      const rows = await dbAll<{ key: string; source: string; date: string; price: number }>(
        `SELECT uniqueIdentifier AS key, source, date, COALESCE(marketPrice, price, 0) AS price
         FROM price_history
         WHERE uniqueIdentifier IN (${batch.map(() => '?').join(',')})
           AND date >= ? AND date <= ?
           AND ${source ? 'source = ?' : `source IN (${RAW_SOURCE_SQL})`}`,
        source ? [...batch, fromDate, toDate, source] : [...batch, fromDate, toDate]
      );
      for (const row of rows) {
        const cents = toCents(row.price);
        if (cents > 0) {
          out.push({ key: row.key, source: row.source, date: row.date, cents, productId: null });
        }
      }
    }
    return out;
  },
  enrich: async (keys) => {
    const out = new Map<string, FeedCatalogInfo>();
    for (const batch of chunks(keys, IN_CHUNK)) {
      const rows = await dbAll<FeedCatalogInfo & { key: string }>(
        `SELECT
           cm.uniqueIdentifier AS key,
           cm.cardId,
           cm.cardName AS productName,
           cm.setId,
           cm.setName,
           cm.cardNumber,
           COALESCE(NULLIF(TRIM(cm.rarity), ''), cc.rarity) AS rarity,
           COALESCE(NULLIF(cc.imageSmall, ''), NULLIF(cm.imageSmall, '')) AS imageSmall,
           COALESCE(NULLIF(cc.imageLarge, ''), NULLIF(cm.imageLarge, '')) AS imageLarge,
           COALESCE(cm.tcgplayerProductId, CAST(cm.productId AS TEXT), cc.tcgplayerProductId) AS tcgplayerProductId,
           cc.tcgplayerPrices
         FROM card_mappings cm
         LEFT JOIN catalog_cards cc ON cc.cardId = cm.cardId
         WHERE cm.uniqueIdentifier IN (${batch.map(() => '?').join(',')})`,
        batch
      );
      for (const { key, ...info } of rows) out.set(key, info);
    }
    return out;
  },
  isComparable: (key, meta) => isUsdMoverFinish(meta.subTypeName, key),
  cardIdOf: () => null,
};

/* ------------------------------------------------------------- Pokémon PSA 10 */

export function slabSeriesKey(cardId: string, variantKey: string | null | undefined): string {
  return `${cardId}::${variantKey || 'normal'}`;
}

function slabCardId(key: string): string {
  const cut = key.lastIndexOf('::');
  return cut === -1 ? key : key.slice(0, cut);
}

/**
 * graded_price_history holds every game's slabs. One Piece rows carry catalog
 * ids (`set::image::name`, see isOnePieceCatalogId), which Pokémon card ids
 * never contain, so the Pokémon feed reads only ids without `::`.
 */
const POKEMON_SLABS_ONLY = `instr(cardId, '::') = 0`;

export const pokemonPsa10Feed: MoverFeed = {
  game: 'pokemon',
  basis: 'psa10',
  priceKind: 'sale',
  basisLabel: 'PSA 10 sold-price guide',
  sources: ['pricecharting'],
  sourceLabels: { pricecharting: 'PriceCharting' },
  minPriceCents: 1000,
  minAbsCents: 200,
  staleAfterDays: 3,
  latestDates: (limit, notBefore) =>
    walkDates(
      async (cursor) =>
        (
          await dbGet<{ d: string | null }>(
            `SELECT MAX(date) AS d FROM graded_price_history
           WHERE grader = 'psa' AND grade = '10' AND date < ? AND ${POKEMON_SLABS_ONLY}`,
            [cursor]
          )
        )?.d,
      limit,
      notBefore
    ),
  countOnDate: async (date) =>
    (
      await dbGet<{ n: number }>(
        `SELECT COUNT(*) AS n FROM graded_price_history
       WHERE grader = 'psa' AND grade = '10' AND date = ? AND ${POKEMON_SLABS_ONLY}`,
        [date]
      )
    )?.n ?? 0,
  changeToken: () => tableChangeToken(pokemonPsa10Feed, 'graded_price_history'),
  scanDate: async (date) => {
    const rows = await dbAll<{
      cardId: string;
      variantKey: string;
      price: number;
      productId: string | null;
      verified: number;
    }>(
      `SELECT cardId, COALESCE(variantKey, 'normal') AS variantKey, price, productId,
              COALESCE(verified, 0) AS verified
       FROM graded_price_history
       WHERE grader = 'psa' AND grade = '10' AND date = ? AND ${POKEMON_SLABS_ONLY}`,
      [date]
    );
    const out: FeedRow[] = [];
    for (const row of rows) {
      const cents = toCents(row.price);
      if (cents <= 0) continue;
      const productId =
        row.productId != null && row.productId !== '' ? String(row.productId) : null;
      out.push({
        key: slabSeriesKey(row.cardId, row.variantKey),
        source: 'pricecharting',
        cents,
        productId,
        meta: { productId, subTypeName: row.variantKey, verified: row.verified === 1 },
      });
    }
    return out;
  },
  paths: async (keys, fromDate, toDate) => {
    const wanted = new Set(keys);
    const cardIds = [...new Set(keys.map(slabCardId))];
    const out: FeedPathRow[] = [];
    for (const batch of chunks(cardIds, IN_CHUNK)) {
      const rows = await dbAll<{
        cardId: string;
        variantKey: string;
        date: string;
        price: number;
        productId: string | null;
      }>(
        `SELECT cardId, COALESCE(variantKey, 'normal') AS variantKey, date, price, productId
         FROM graded_price_history
         WHERE cardId IN (${batch.map(() => '?').join(',')})
           AND grader = 'psa' AND grade = '10' AND ${POKEMON_SLABS_ONLY}
           AND date >= ? AND date <= ?`,
        [...batch, fromDate, toDate]
      );
      for (const row of rows) {
        const key = slabSeriesKey(row.cardId, row.variantKey);
        const cents = toCents(row.price);
        if (!wanted.has(key) || cents <= 0) continue;
        out.push({
          key,
          source: 'pricecharting',
          date: row.date,
          cents,
          productId: row.productId != null && row.productId !== '' ? String(row.productId) : null,
        });
      }
    }
    return out;
  },
  enrich: async (keys) => {
    const out = new Map<string, FeedCatalogInfo>();
    const cardIds = [...new Set(keys.map(slabCardId))];
    type CatalogRow = FeedCatalogInfo & { variantKey: string };
    const byKey = new Map<string, CatalogRow>();
    const byCard = new Map<string, CatalogRow>();
    const mappedImages = new Map<
      string,
      { imageSmall: string | null; imageLarge: string | null }
    >();
    for (const batch of chunks(cardIds, IN_CHUNK)) {
      const marks = batch.map(() => '?').join(',');
      const catalog = await dbAll<CatalogRow>(
        `SELECT
           COALESCE(cc.cardId, gp.cardId) AS cardId,
           COALESCE(gp.variantKey, 'normal') AS variantKey,
           COALESCE(gp.cardName, cc.cardName) AS productName,
           COALESCE(gp.setId, cc.setId) AS setId,
           COALESCE(gp.setName, cc.setName) AS setName,
           cc.imageSmall,
           cc.imageLarge,
           cc.cardNumber,
           cc.rarity,
           cc.tcgplayerProductId,
           cc.tcgplayerPrices
         FROM graded_prices gp
         LEFT JOIN catalog_cards cc ON cc.cardId = gp.cardId
         WHERE gp.cardId IN (${marks})
           AND gp.grader = 'psa'
           AND gp.grade = '10'`,
        batch
      );
      for (const row of catalog) {
        if (!row.cardId) continue;
        byKey.set(slabSeriesKey(row.cardId, row.variantKey), row);
        if (!byCard.has(row.cardId)) byCard.set(row.cardId, row);
      }
      const images = await dbAll<{
        cardId: string;
        imageSmall: string | null;
        imageLarge: string | null;
      }>(
        `SELECT cardId, MAX(imageSmall) AS imageSmall, MAX(imageLarge) AS imageLarge
         FROM card_mappings
         WHERE cardId IN (${marks})
           AND (imageSmall IS NOT NULL OR imageLarge IS NOT NULL)
         GROUP BY cardId`,
        batch
      );
      for (const row of images) mappedImages.set(row.cardId, row);
    }
    for (const key of keys) {
      const cardId = slabCardId(key);
      const cat = byKey.get(key) ?? byCard.get(cardId);
      const img = mappedImages.get(cardId);
      const imageSmall =
        cat?.imageSmall || img?.imageSmall || cat?.imageLarge || img?.imageLarge || null;
      out.set(key, {
        productName: cat?.productName ?? null,
        cardId,
        setId: cat?.setId ?? null,
        setName: cat?.setName ?? null,
        cardNumber: cat?.cardNumber ?? null,
        rarity: cat?.rarity ?? null,
        imageSmall,
        imageLarge: cat?.imageLarge || img?.imageLarge || imageSmall,
        tcgplayerProductId: cat?.tcgplayerProductId ?? null,
        tcgplayerPrices: cat?.tcgplayerPrices ?? null,
      });
    }
    return out;
  },
  // An unverified PriceCharting match may be a different card; it is never ranked.
  isComparable: (_key, meta) => meta.verified !== false,
  cardIdOf: slabCardId,
};

/* --------------------------------------------------------------- One Piece raw */

const ONE_PIECE_SOURCES = ['optcg', 'tcgplayer'] as const;
const ONE_PIECE_SOURCE_SQL = ONE_PIECE_SOURCES.map((s) => `'${s}'`).join(', ');

export const onePieceRawFeed: MoverFeed = {
  game: 'onepiece',
  basis: 'raw',
  priceKind: 'market',
  basisLabel: 'Raw market price',
  sources: ONE_PIECE_SOURCES,
  sourceLabels: { optcg: 'OPTCG market price', tcgplayer: 'TCGplayer' },
  minPriceCents: 100,
  minAbsCents: 100,
  staleAfterDays: 4,
  latestDates: (limit, notBefore) =>
    walkDates(
      async (cursor) =>
        (
          await dbGet<{ d: string | null }>(
            'SELECT MAX(date) AS d FROM onepiece_price_history WHERE date < ?',
            [cursor]
          )
        )?.d,
      limit,
      notBefore
    ),
  countOnDate: async (date) =>
    (
      await dbGet<{ n: number }>(
        'SELECT COUNT(*) AS n FROM onepiece_price_history WHERE date = ?',
        [date]
      )
    )?.n ?? 0,
  changeToken: () => tableChangeToken(onePieceRawFeed, 'onepiece_price_history'),
  scanDate: async (date) => {
    const rows = await dbAll<{ key: string; source: string; price: number | null }>(
      `SELECT catalogId AS key, source, marketPrice AS price
       FROM onepiece_price_history
       WHERE date = ? AND source IN (${ONE_PIECE_SOURCE_SQL})`,
      [date]
    );
    const out: FeedRow[] = [];
    for (const row of rows) {
      const cents = toCents(row.price);
      if (cents > 0)
        out.push({ key: row.key, source: row.source, cents, productId: null, meta: {} });
    }
    return out;
  },
  paths: async (keys, fromDate, toDate, source) => {
    const out: FeedPathRow[] = [];
    for (const batch of chunks(keys, IN_CHUNK)) {
      const rows = await dbAll<{ key: string; source: string; date: string; price: number | null }>(
        `SELECT catalogId AS key, source, date, marketPrice AS price
         FROM onepiece_price_history
         WHERE catalogId IN (${batch.map(() => '?').join(',')})
           AND date >= ? AND date <= ?
           AND ${source ? 'source = ?' : `source IN (${ONE_PIECE_SOURCE_SQL})`}`,
        source ? [...batch, fromDate, toDate, source] : [...batch, fromDate, toDate]
      );
      for (const row of rows) {
        const cents = toCents(row.price);
        if (cents > 0) {
          out.push({ key: row.key, source: row.source, date: row.date, cents, productId: null });
        }
      }
    }
    return out;
  },
  enrich: async (keys) => {
    const out = new Map<string, FeedCatalogInfo>();
    for (const batch of chunks(keys, IN_CHUNK)) {
      const rows = await dbAll<{
        catalogId: string;
        cardName: string;
        setId: string;
        setName: string;
        cardSetId: string;
        rarity: string | null;
        imageUrl: string | null;
      }>(
        `SELECT catalogId, cardName, setId, setName, cardSetId, rarity, imageUrl
         FROM onepiece_catalog
         WHERE catalogId IN (${batch.map(() => '?').join(',')})`,
        batch
      );
      for (const row of rows) {
        out.set(row.catalogId, {
          productName: row.cardName,
          cardId: row.catalogId,
          setId: row.setId,
          setName: row.setName,
          cardNumber: row.cardSetId,
          rarity: row.rarity,
          imageSmall: row.imageUrl || null,
          imageLarge: row.imageUrl || null,
          tcgplayerProductId: null,
          tcgplayerPrices: null,
        });
      }
    }
    return out;
  },
  isComparable: () => true,
  cardIdOf: (key) => key,
};

const FEEDS: readonly MoverFeed[] = [pokemonRawFeed, pokemonPsa10Feed, onePieceRawFeed];

/** The feed for a game and basis, or null when that combination has no price series. */
export function findMoverFeed(game: MoverGame, basis: MoverBasis): MoverFeed | null {
  return FEEDS.find((feed) => feed.game === game && feed.basis === basis) ?? null;
}

export function parseMoverGame(value: unknown): MoverGame | null {
  if (value == null || value === '') return 'pokemon';
  return value === 'pokemon' || value === 'onepiece' ? value : null;
}
