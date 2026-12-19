/**
 * Build the synthetic seed database: the full schema with an invented but
 * plausible catalog, price history, graded guides and population counts, for
 * running the app on a machine that has no market snapshot.
 *
 *   cd backend && npx ts-node --transpile-only src/scripts/buildSeedDb.ts \
 *     [--out ../.isolated/seed/tcg-seed.db] [--as-of YYYY-MM-DD]
 *
 * No figure in it is real. It prints row counts and a content fingerprint;
 * building twice with the same --as-of gives the same fingerprint.
 */
import { seedAsOfFlag, seedOutputPath } from '../testSupport/seedEnv';
import '../isolated/preflight';
import crypto from 'crypto';
import fs from 'fs';
import { initializeDatabase, getDb } from '../db/database';
import { runMigrations } from '../db/migrations';
import { generateUniqueIdentifier } from '../services/cardIdentifier';
import { materializeCanonicalPrices } from '../services/canonicalPriceService';
import { allDbRows, runDb } from '../utils/dbAsync';
import { PERSONAL_TABLES } from '../testSupport/sampleSpec';
import {
  SEED_AS_OF,
  SWSH7_SPECIAL,
  OP_PARALLELS,
  addDays,
  gradeLadder,
  placeholderImage,
  priceSeries,
  seedOnePiecePrints,
  seedPokemonCards,
  stamp,
} from '../testSupport/seedData';

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const SEEDED_TABLES = [
  'catalog_cards',
  'card_mappings',
  'price_history',
  'canonical_price_history',
  'onepiece_catalog',
  'onepiece_price_history',
  'graded_prices',
  'graded_price_history',
  'population_history',
] as const;

/** Slab guides are observed weekly, with the latest on the as-of date. */
const GRADED_WEEKS = 19;

async function main(): Promise<void> {
  const asOf = seedAsOfFlag ?? SEED_AS_OF;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf))
    throw new Error(`--as-of must be YYYY-MM-DD, got "${asOf}".`);
  const now = stamp(asOf);

  await initializeDatabase();
  const db = getDb();
  await runMigrations(db);

  const hash = crypto.createHash('sha256');
  const insert = async (table: string, columns: string[], rows: unknown[][]): Promise<void> => {
    const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
    for (const row of rows) {
      hash.update(`${table}\u0001${JSON.stringify(row)}\n`);
      await runDb(db, sql, row);
    }
  };

  await runDb(db, 'BEGIN');

  // ------------------------------------------------------------- Pokemon
  const catalogRows: unknown[][] = [];
  const mappingRows: unknown[][] = [];
  const priceRows: unknown[][] = [];
  const gradedRows: unknown[][] = [];
  const gradedHistoryRows: unknown[][] = [];
  const populationRows: unknown[][] = [];

  const gradedFor = (
    cardId: string,
    variantKey: string,
    name: string,
    setId: string,
    setName: string,
    raw: number,
    graded: { psa10Multiple: number; population: number }
  ): void => {
    const productId = `seed-${cardId.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}`;
    for (const point of gradeLadder(`${cardId}:${variantKey}`, raw, graded.psa10Multiple)) {
      const series = priceSeries({
        key: `graded:${cardId}:${variantKey}:${point.grader}:${point.grade}`,
        base: point.price,
        asOf,
      });
      const weekly = series
        .filter((_, i) => (series.length - 1 - i) % 7 === 0)
        .slice(-GRADED_WEEKS);
      const lastSold = weekly[weekly.length - 2] ?? weekly[weekly.length - 1];
      gradedRows.push([
        cardId,
        variantKey,
        name,
        setId,
        setName,
        point.grader,
        point.grade,
        point.price,
        point.soldListings,
        now,
        productId,
        1,
        1,
        lastSold.date,
        lastSold.price,
      ]);
      for (const observation of weekly) {
        gradedHistoryRows.push([
          cardId,
          variantKey,
          observation.date,
          point.grader,
          point.grade,
          observation.price,
          point.soldListings,
          productId,
          1,
          'pricecharting',
        ]);
      }
    }
    // Population grows a little every week; PSA 10 is a fixed share of the total.
    for (let week = GRADED_WEEKS - 1; week >= 0; week--) {
      const psaTotal = Math.round(graded.population * (1 - week * 0.006));
      populationRows.push([
        cardId,
        addDays(asOf, -week * 7),
        psaTotal,
        Math.round(psaTotal * 0.34),
        Math.round(psaTotal * 0.41),
        Math.round(psaTotal * 0.12),
        Math.round(psaTotal * 0.02),
        1,
        productId,
      ]);
    }
  };

  for (const card of seedPokemonCards()) {
    const image = placeholderImage(card.matchName, card.number, card.setName);
    const priced: Record<string, { market: number; low: number; mid: number; high: number }> = {};
    for (const finish of card.finishes) {
      const uid = generateUniqueIdentifier(card.setId, card.number, card.name, finish.variantKey, {
        language: card.language,
        matchName: card.matchName,
      });
      mappingRows.push([
        card.cardId,
        card.productId,
        card.name,
        card.setId,
        card.setName,
        card.number,
        card.rarity,
        finish.variantKey,
        String(card.productId),
        uid,
        card.language,
        card.matchName,
        image,
        image,
        'seed',
        now,
        card.setId,
        now,
        now,
      ]);
      const series = priceSeries({ key: uid, base: finish.base, asOf, shape: finish.shape });
      for (const point of series) {
        const low = Math.max(0.01, Math.round(point.price * 88) / 100);
        const high = Math.round(point.price * 135) / 100;
        priceRows.push([
          uid,
          point.date,
          'tcgcsv',
          card.productId,
          point.price,
          finish.subTypeName,
          `${card.matchName} - ${card.number}`,
          card.setName,
          low,
          high,
          point.price,
          null,
        ]);
      }
      const latest = series[series.length - 1];
      if (latest) {
        priced[finish.variantKey] = {
          market: latest.price,
          low: Math.max(0.01, Math.round(latest.price * 88) / 100),
          mid: Math.round(latest.price * 108) / 100,
          high: Math.round(latest.price * 135) / 100,
        };
      }
    }
    catalogRows.push([
      card.cardId,
      card.name,
      card.setId,
      card.setName,
      card.releaseDate,
      card.number,
      card.rarity,
      JSON.stringify(card.types),
      null,
      image,
      image,
      String(card.productId),
      Object.keys(priced).length ? JSON.stringify(priced) : null,
      card.language,
      card.matchName,
      null,
      now,
    ]);
    if (card.graded) {
      const finish = card.finishes.find((f) => f.variantKey === card.graded?.variantKey);
      if (finish) {
        gradedFor(
          card.cardId,
          finish.variantKey,
          card.matchName,
          card.setId,
          card.setName,
          finish.base,
          card.graded
        );
      }
    }
  }

  // ----------------------------------------------------------- One Piece
  const onePieceRows: unknown[][] = [];
  const onePiecePriceRows: unknown[][] = [];
  for (const op of seedOnePiecePrints()) {
    const series = priceSeries({ key: op.catalogId, base: op.base, asOf, shape: op.shape });
    onePieceRows.push([
      op.catalogId,
      op.cardSetId,
      op.cardImageId,
      op.name,
      op.setId,
      op.setName,
      op.rarity,
      op.color,
      op.cardType,
      placeholderImage(op.name, op.cardImageId, op.setName),
      series[series.length - 1]?.price ?? null,
      null,
      now,
    ]);
    for (const point of series) {
      onePiecePriceRows.push([op.catalogId, point.date, point.price, null, 'optcg']);
    }
    if (op.graded) {
      gradedFor(op.catalogId, 'normal', op.name, op.setId, op.setName, op.base, op.graded);
    }
  }

  await insert(
    'catalog_cards',
    [
      'cardId',
      'cardName',
      'setId',
      'setName',
      'setReleaseDate',
      'cardNumber',
      'rarity',
      'types',
      'artist',
      'imageSmall',
      'imageLarge',
      'tcgplayerProductId',
      'tcgplayerPrices',
      'language',
      'matchName',
      'dexId',
      'syncedAt',
    ],
    catalogRows
  );
  await insert(
    'card_mappings',
    [
      'cardId',
      'productId',
      'cardName',
      'setId',
      'setName',
      'cardNumber',
      'rarity',
      'variantKey',
      'tcgplayerProductId',
      'uniqueIdentifier',
      'language',
      'matchName',
      'imageSmall',
      'imageLarge',
      'imageSource',
      'imageLastUpdated',
      'catalogSetId',
      'createdAt',
      'updatedAt',
    ],
    mappingRows
  );
  await insert(
    'price_history',
    [
      'uniqueIdentifier',
      'date',
      'source',
      'productId',
      'price',
      'subTypeName',
      'productName',
      'groupName',
      'lowPrice',
      'highPrice',
      'marketPrice',
      'volume',
    ],
    priceRows
  );
  await insert(
    'onepiece_catalog',
    [
      'catalogId',
      'cardSetId',
      'cardImageId',
      'cardName',
      'setId',
      'setName',
      'rarity',
      'cardColor',
      'cardType',
      'imageUrl',
      'marketPrice',
      'inventoryPrice',
      'syncedAt',
    ],
    onePieceRows
  );
  await insert(
    'onepiece_price_history',
    ['catalogId', 'date', 'marketPrice', 'inventoryPrice', 'source'],
    onePiecePriceRows
  );
  await insert(
    'graded_prices',
    [
      'cardId',
      'variantKey',
      'cardName',
      'setId',
      'setName',
      'grader',
      'grade',
      'price',
      'soldListings',
      'fetchedAt',
      'productId',
      'matchScore',
      'verified',
      'lastSoldDate',
      'lastSoldPrice',
    ],
    gradedRows
  );
  await insert(
    'graded_price_history',
    [
      'cardId',
      'variantKey',
      'date',
      'grader',
      'grade',
      'price',
      'soldListings',
      'productId',
      'verified',
      'source',
    ],
    gradedHistoryRows
  );
  await insert(
    'population_history',
    ['cardId', 'date', 'psaTotal', 'psa10', 'psa9', 'cgcTotal', 'cgc10', 'verified', 'productId'],
    populationRows
  );
  await runDb(db, 'COMMIT');

  await materializeCanonicalPrices({ fullRebuild: true });

  const existing = new Set(
    (
      await allDbRows<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table'`)
    ).map((row) => row.name)
  );
  for (const table of PERSONAL_TABLES) {
    if (!existing.has(table)) continue;
    const rows = await allDbRows<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`);
    if ((rows[0]?.n ?? 0) > 0) throw new Error(`Personal table ${table} is not empty.`);
  }

  const rowCounts: Record<string, number> = {};
  for (const table of SEEDED_TABLES) {
    const rows = await allDbRows<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`);
    rowCounts[table] = rows[0]?.n ?? 0;
  }
  await runDb(db, 'PRAGMA wal_checkpoint(TRUNCATE)');
  await new Promise<void>((resolve, reject) => db.close((err) => (err ? reject(err) : resolve())));

  const fingerprint = hash.digest('hex');
  print(`seed database  ${seedOutputPath}`);
  print(`as of          ${asOf}`);
  print(`size           ${(fs.statSync(seedOutputPath).size / 1024 / 1024).toFixed(1)} MB`);
  for (const [table, count] of Object.entries(rowCounts)) print(`${table.padEnd(26)} ${count}`);
  print(`fingerprint    ${fingerprint}`);
  print(
    `special prints swsh7 ${Object.entries(SWSH7_SPECIAL)
      .map(([n, s]) => `${n}=${s.shape}`)
      .join(' ')}; One Piece parallels ${Object.keys(OP_PARALLELS).join(' ')}`
  );
  fs.writeFileSync(
    `${seedOutputPath}.manifest.json`,
    `${JSON.stringify({ asOf, fingerprint, rowCounts }, null, 2)}\n`
  );
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
);
