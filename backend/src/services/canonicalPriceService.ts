import { pricing } from '@tcgtracker/shared';
import { getDb } from '../db/database';
import { orderFinishes } from '../pricing/observationStore';
import { getCardQuote } from '../pricing/quoteService';
import { logger } from '../utils/logger';
import { SOURCE_PRIORITY, sourceRank } from './topMoversQuality';

/**
 * Materializes one preferred price per (uniqueIdentifier, date) using
 * SOURCE_PRIORITY so movers, predictions, and portfolio P&L share one series.
 */

export interface CanonicalPriceRow {
  uniqueIdentifier: string;
  date: string;
  price: number;
  marketPrice: number | null;
  lowPrice: number | null;
  highPrice: number | null;
  volume: number | null;
  source: string;
  productName: string | null;
  groupName: string | null;
}

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()));
  });

const get = <T>(sql: string, params: unknown[] = []): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row as T | undefined)));
  });

/**
 * 1 when a quote's market is under a third of its own lowest listing. Those
 * come from a feed that matched the wrong product (TCGdex had Pikachu ★
 * Holon Phantoms at $207.71 with a $6,997.84 low, while TCGCSV had $3,200).
 * They rank after every self-consistent source for the same day instead of
 * winning on source priority alone.
 */
export const INCONSISTENT_QUOTE_SQL = (alias: string): string =>
  `(CASE WHEN IFNULL(${alias}.lowPrice, 0) > 0
          AND COALESCE(${alias}.marketPrice, ${alias}.price, 0) < ${alias}.lowPrice / 3.0
        THEN 1 ELSE 0 END)`;

/** Ensure table exists (also created by migration 24). */
export async function ensureCanonicalPriceTable(): Promise<void> {
  await run(`
    CREATE TABLE IF NOT EXISTS canonical_price_history (
      uniqueIdentifier TEXT NOT NULL,
      date TEXT NOT NULL,
      price REAL NOT NULL,
      marketPrice REAL,
      lowPrice REAL,
      highPrice REAL,
      volume INTEGER,
      source TEXT NOT NULL,
      productName TEXT,
      groupName TEXT,
      updatedAt TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (uniqueIdentifier, date)
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_canonical_price_date ON canonical_price_history(date)');
  await run(
    'CREATE INDEX IF NOT EXISTS idx_canonical_price_source ON canonical_price_history(source)'
  );
}

/**
 * Rebuilds canonical prices for recent days (default: last 14) or a full rebuild.
 * Uses CASE source-rank ordering matching SOURCE_PRIORITY.
 */
export async function materializeCanonicalPrices(options?: {
  sinceDate?: string;
  /** Inclusive upper bound; lets a historical backfill rebuild only its own range. */
  untilDate?: string;
  fullRebuild?: boolean;
}): Promise<{ upserted: number; sinceDate: string | null }> {
  await ensureCanonicalPriceTable();
  const db = getDb();

  let sinceDate = options?.sinceDate ?? null;
  if (!options?.fullRebuild && !sinceDate) {
    const row = await get<{ d: string }>(
      `SELECT date(MAX(date), '-13 days') AS d FROM price_history`
    );
    sinceDate = row?.d ?? null;
  }

  const sourceCase = SOURCE_PRIORITY.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ');

  const untilDate = sinceDate ? (options?.untilDate ?? null) : null;
  const untilClause = untilDate ? ' AND ph.date <= ?' : '';
  const whereClause = sinceDate
    ? `WHERE ph.date >= ?${untilClause} AND ph.source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')`
    : `WHERE ph.source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')`;
  const params = sinceDate ? (untilDate ? [sinceDate, untilDate] : [sinceDate]) : [];

  if (sinceDate) {
    await run(
      `DELETE FROM canonical_price_history WHERE date >= ?${untilDate ? ' AND date <= ?' : ''}`,
      params
    );
  } else if (options?.fullRebuild) {
    await run(`DELETE FROM canonical_price_history`);
  }

  await new Promise<void>((resolve, reject) => {
    db.run(
      `INSERT OR REPLACE INTO canonical_price_history
         (uniqueIdentifier, date, price, marketPrice, lowPrice, highPrice, volume, source, productName, groupName, updatedAt)
       SELECT
         uniqueIdentifier,
         date,
         COALESCE(marketPrice, price, 0),
         marketPrice,
         lowPrice,
         highPrice,
         volume,
         source,
         productName,
         groupName,
         datetime('now')
       FROM (
         SELECT ph.*,
                ROW_NUMBER() OVER (
                  PARTITION BY ph.uniqueIdentifier, ph.date
                  ORDER BY ${INCONSISTENT_QUOTE_SQL('ph')} ASC,
                           CASE ph.source ${sourceCase} ELSE ${SOURCE_PRIORITY.length} END
                ) AS rn
         FROM price_history ph
         ${whereClause}
       )
       WHERE rn = 1 AND COALESCE(marketPrice, price, 0) > 0`,
      params,
      (err) => (err ? reject(err) : resolve())
    );
  });

  const countRow = await get<{ n: number }>(
    sinceDate
      ? `SELECT COUNT(*) AS n FROM canonical_price_history WHERE date >= ?${untilDate ? ' AND date <= ?' : ''}`
      : `SELECT COUNT(*) AS n FROM canonical_price_history`,
    params
  );

  const upserted = countRow?.n ?? 0;
  logger.info('Canonical prices materialized', {
    upserted,
    sinceDate,
    fullRebuild: !!options?.fullRebuild,
  });
  return { upserted, sinceDate };
}

/** Latest canonical price for a UID. */
export async function getLatestCanonicalPrice(
  uniqueIdentifier: string
): Promise<CanonicalPriceRow | null> {
  await ensureCanonicalPriceTable();
  const row = await get<CanonicalPriceRow>(
    `SELECT * FROM canonical_price_history
     WHERE uniqueIdentifier = ?
     ORDER BY date DESC LIMIT 1`,
    [uniqueIdentifier]
  );
  return row ?? null;
}

const all = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows ?? []) as T[])));
  });

const finishKeyOf = (variantKey: string | null | undefined): string => {
  const parsed = pricing.parseVariantKey(variantKey || 'normal');
  return `${parsed.edition}|${parsed.finish}`;
};

export interface LatestCardPriceOptions {
  /** Finish to price, as a variant key ("reverseHolofoil"). Omit for the card's default finish. */
  variantKey?: string | null;
  /** Current instant. Defaults to the system clock, read once here. */
  now?: Date;
}

/**
 * Latest raw market price for one finish of a Pokémon card.
 *
 * A card has one price per finish, so the finish is part of the question: the
 * one asked for, else the card's default finish. It is never "whichever finish
 * costs most today". The figure is the resolved market mark (see
 * `backend/src/pricing`), dated to the day it was really read; cards the
 * resolver cannot price fall back to the materialized canonical series for the
 * same finish.
 */
export async function getLatestCanonicalPriceByCardId(
  cardId: string,
  options: LatestCardPriceOptions = {}
): Promise<{ price: number; uniqueIdentifier: string; date: string; source: string } | null> {
  const now = options.now ?? new Date();
  const variantKey =
    options.variantKey && options.variantKey.trim() !== '' ? options.variantKey.trim() : null;

  const resolved = await getCardQuote(
    { game: 'pokemon', cardId, finish: variantKey, purpose: 'market_mark' },
    { now: () => now }
  ).catch((error: Error) => {
    logger.warn('Quote lookup failed; using the canonical series', {
      cardId,
      error: error.message,
    });
    return null;
  });
  if (resolved && resolved.quote.amount && resolved.quote.basis && resolved.quote.freshness) {
    const { quote } = resolved;
    const selected = quote.feedRange.find(
      (entry) => entry.observationId === quote.selectedObservationId
    );
    return {
      price: pricing.moneyToNumber(resolved.quote.amount),
      uniqueIdentifier: selected ? selected.sourceKey : '',
      date: resolved.quote.freshness.observedDay,
      source: resolved.quote.basis.feed,
    };
  }

  await ensureCanonicalPriceTable();
  const rows = await all<{
    price: number;
    uniqueIdentifier: string;
    date: string;
    source: string;
    variantKey: string | null;
  }>(
    `SELECT c.price, c.uniqueIdentifier, c.date, c.source, cm.variantKey
     FROM card_mappings cm
     INNER JOIN canonical_price_history c ON c.uniqueIdentifier = cm.uniqueIdentifier
     WHERE cm.cardId = ?
       AND c.date = (SELECT MAX(date) FROM canonical_price_history
                     WHERE uniqueIdentifier = cm.uniqueIdentifier)
     ORDER BY cm.uniqueIdentifier ASC`,
    [cardId]
  );
  if (rows.length === 0) return null;
  const wanted = finishKeyOf(
    variantKey ?? orderFinishes(rows.map((row) => row.variantKey || 'normal'))[0].variantKey
  );
  const row = rows.find((candidate) => finishKeyOf(candidate.variantKey) === wanted);
  return row
    ? {
        price: row.price,
        uniqueIdentifier: row.uniqueIdentifier,
        date: row.date,
        source: row.source,
      }
    : null;
}

export { sourceRank };
