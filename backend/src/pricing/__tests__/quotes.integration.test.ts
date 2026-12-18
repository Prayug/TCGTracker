import express from 'express';
import request from 'supertest';
import type { Database } from 'sqlite3';
import { getDb } from '../../db/database';
import { pricingMigrations } from '../../db/migrationModules/pricing';
import { createQuotesRouter } from '../../routes/quotes';
import { quarantineMapping, releaseMapping, listQuarantine } from '../mappingQuarantine';
import { orderFinishes } from '../observationStore';

/**
 * End to end against in-memory SQLite: rows in the existing tables go in, a
 * resolved quote and receipt come out of /api/quotes. The card, set and
 * figures are invented.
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
  `CREATE TABLE onepiece_catalog (catalogId TEXT PRIMARY KEY, cardSetId TEXT NOT NULL,
     cardImageId TEXT NOT NULL, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
     marketPrice REAL, inventoryPrice REAL)`,
  `CREATE TABLE onepiece_price_history (catalogId TEXT NOT NULL, date TEXT NOT NULL,
     marketPrice REAL, inventoryPrice REAL, source TEXT NOT NULL DEFAULT 'optcg',
     PRIMARY KEY (catalogId, date, source))`,
];

const FOX = 'tst1-215';
const FOX_HOLO = 'tst1|215|emberfoxvmax|holofoil';
const FOX_REVERSE = 'tst1|215|emberfoxvmax|reverseholofoil';
const MOTH_JA = 'tst9a-217';
const SAILOR = 'TS-01::TS01-120::Harbor Captain';
const SAILOR_PARALLEL = 'TS-01::TS01-120_p1::Harbor Captain (Parallel)';
const SAILOR_SERIAL = 'TS01::TS01-120::Harbor Captain (Finals) [Serial Number]';

async function seed(db: Database): Promise<void> {
  for (const sql of SCHEMA) await exec(db, sql);
  for (const migration of pricingMigrations) await migration.up(db);

  await exec(
    db,
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber, tcgplayerPrices, syncedAt, language)
     VALUES (?, 'Emberfox VMAX', 'tst1', 'Test Skies', '215', ?, '2026-11-30 06:36:04', 'en')`,
    [
      FOX,
      JSON.stringify({
        holofoil: { low: 1699.99, mid: 2264.7, high: 24381.45, market: 2264.7 },
        reverseHolofoil: { low: 9.5, mid: 12, high: 30, market: 11.25 },
      }),
    ]
  );
  for (const [uid, variant] of [
    [FOX_HOLO, 'holofoil'],
    [FOX_REVERSE, 'reverseHolofoil'],
  ]) {
    await exec(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
       VALUES (?, 'Emberfox VMAX', 'tst1', 'Test Skies', '215', ?, ?)`,
      [FOX, uid, variant]
    );
  }

  // Completed price updates: 29-30 November, then 4-5 December (backfilled on the 18th).
  for (const [day, completedAt] of [
    ['2026-10-17', '2026-10-17 07:18:00'],
    ['2026-11-29', '2026-11-29 07:18:32'],
    ['2026-11-30', '2026-11-30 07:18:01'],
    ['2026-12-04', '2026-12-18 09:07:20'],
    ['2026-12-05', '2026-12-18 10:10:56'],
  ]) {
    await exec(
      db,
      `INSERT INTO sync_runs (runType, runDate, status, completedAt) VALUES ('price_update', ?, 'completed', ?)`,
      [day, completedAt]
    );
  }
  await exec(
    db,
    `INSERT INTO sync_runs (runType, runDate, status) VALUES ('price_update', '2026-12-06', 'running')`
  );

  const history = async (
    uid: string,
    date: string,
    source: string,
    market: number,
    low: number | null,
    high: number | null,
    subTypeName: string | null
  ) =>
    exec(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, productId, price, subTypeName, lowPrice, highPrice, marketPrice)
       VALUES (?, ?, ?, 246723, ?, ?, ?, ?, ?)`,
      [uid, date, source, market, subTypeName, low, high, market]
    );

  // Relay feed. Its rows carry no subtype; the finish comes from the mapping.
  for (const day of ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']) {
    await history(FOX_HOLO, day, 'tcgdex', 2145.1, 1625.96, 6000, null);
  }
  for (const day of ['2026-12-04', '2026-12-05']) {
    await history(FOX_HOLO, day, 'tcgdex', 2069.14, 1648.99, 6000, null);
  }
  for (let day = 6; day <= 18; day++) {
    await history(
      FOX_HOLO,
      `2026-12-${String(day).padStart(2, '0')}`,
      'tcgdex',
      2145.1,
      1625.96,
      6000,
      null
    );
  }
  // Catalog copy: unchanged since 17 October, re-filed on every run and copy day.
  for (const day of [
    '2026-10-17',
    '2026-11-29',
    '2026-11-30',
    '2026-12-04',
    '2026-12-05',
    '2026-12-17',
    '2026-12-18',
  ]) {
    await history(FOX_HOLO, day, 'catalog_fallback', 2264.7, 1699.99, 24381.45, 'holofoil');
  }
  // Sold-guide chart point from 24 September, re-filed.
  for (const day of ['2026-09-24', '2026-12-05', '2026-12-18']) {
    await history(FOX_HOLO, day, 'pricecharting_sold', 1876.17, null, null, null);
  }
  await history(FOX_REVERSE, '2026-12-05', 'tcgdex', 11.25, 9.5, 30, 'reverseHolofoil');

  const graded = async (
    cardId: string,
    variantKey: string,
    grader: string,
    grade: string,
    price: number,
    sold: number,
    fetchedAt: string,
    verified: number,
    lastSoldDate: string | null,
    lastSoldPrice: number | null
  ) =>
    exec(
      db,
      `INSERT INTO graded_prices (cardId, variantKey, grader, grade, price, soldListings, fetchedAt, productId, verified, lastSoldDate, lastSoldPrice)
       VALUES (?, ?, ?, ?, ?, ?, ?, '2513024', ?, ?, ?)`,
      [
        cardId,
        variantKey,
        grader,
        grade,
        price,
        sold,
        fetchedAt,
        verified,
        lastSoldDate,
        lastSoldPrice,
      ]
    );
  await graded(
    FOX,
    'holofoil',
    'ungraded',
    'ungraded',
    1612.5,
    60,
    '2026-12-18 09:21:49',
    1,
    null,
    null
  );
  await graded(
    FOX,
    'holofoil',
    'psa',
    '10',
    3237.83,
    30,
    '2026-12-18 09:21:49',
    1,
    '2026-12-17',
    3299
  );
  await graded(
    FOX,
    'holofoil',
    'bgs',
    '10',
    4578.71,
    30,
    '2026-12-18 09:21:49',
    1,
    '2026-12-17',
    3999
  );
  await graded(
    FOX,
    'holofoil',
    'bgs',
    '10 black',
    27275,
    20,
    '2026-12-18 09:21:49',
    1,
    '2026-09-14',
    24388.91
  );
  await graded(FOX, 'holofoil', 'sgc', '10', 2450, 8, '2026-12-18 09:21:49', 0, '2026-10-01', 2500);

  // A Japanese print priced only by Cardmarket, under the old and the current identifier.
  await exec(
    db,
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber, tcgplayerPrices, syncedAt, language)
     VALUES (?, 'ヨルガex', 'TST9a', 'テストフェスex', '217', NULL, '2026-11-30 06:48:59', 'ja')`,
    [MOTH_JA]
  );
  for (const [uid, variant] of [
    ['ja|tst9a|217|ex|cardmarket', 'cardmarket'],
    ['ja|tst9a|217|ex|normal', 'normal'],
  ]) {
    await exec(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey, language)
       VALUES (?, 'ヨルガex', 'TST9a', 'テストフェスex', '217', ?, ?, 'ja')`,
      [MOTH_JA, uid, variant]
    );
  }
  await history(
    'ja|tst9a|217|ex|cardmarket',
    '2026-12-05',
    'cardmarket',
    485.56,
    216,
    null,
    'cardmarket'
  );
  await history(
    'ja|tst9a|217|ex|normal',
    '2026-12-05',
    'cardmarket',
    244.12,
    140.39,
    null,
    'normal'
  );

  // One Piece: three printings share the number TS01-120.
  for (const [catalogId, imageId, name, setId] of [
    [SAILOR, 'TS01-120', 'Harbor Captain', 'TS-01'],
    [SAILOR_PARALLEL, 'TS01-120_p1', 'Harbor Captain (Parallel)', 'TS-01'],
    [SAILOR_SERIAL, 'TS01-120', 'Harbor Captain (Finals) [Serial Number]', 'TS01'],
  ]) {
    await exec(
      db,
      `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName)
       VALUES (?, 'TS01-120', ?, ?, ?, 'Test Dawn')`,
      [catalogId, imageId, name, setId]
    );
  }
  const optcg = async (catalogId: string, date: string, market: number, inventory: number) =>
    exec(
      db,
      `INSERT INTO onepiece_price_history (catalogId, date, marketPrice, inventoryPrice, source) VALUES (?, ?, ?, ?, 'optcg')`,
      [catalogId, date, market, inventory]
    );
  await optcg(SAILOR, '2026-11-29', 5.48, 3);
  await optcg(SAILOR_PARALLEL, '2026-11-28', 72.2, 24.15);
  await optcg(SAILOR_PARALLEL, '2026-11-29', 72.01, 24.15);
  await optcg(SAILOR_SERIAL, '2026-11-29', 0, 2199.99);
}

describe('/api/quotes', () => {
  let app: express.Express;
  const clock = { now: () => new Date('2026-12-18T20:00:00Z') };

  beforeAll(async () => {
    await seed(getDb());
    app = express();
    app.use(express.json());
    app.use('/api/quotes', createQuotesRouter(clock));
  });

  const card = (id: string, query: Record<string, string> = {}) =>
    request(app)
      .get(`/api/quotes/card/${encodeURIComponent(id)}`)
      .query(query);

  it('resolves the last real read, not the newer copy, and not the catalog figure', async () => {
    const res = await card(FOX, { finish: 'holofoil' });
    expect(res.status).toBe(200);
    const { quote, receipt, finishDefaulted, finishes } = res.body.data;
    expect(quote.status).toBe('resolved');
    expect(quote.amount).toEqual({ minor: 206914, currency: 'USD', scale: 2 });
    expect(quote.cutoffDay).toBe('2026-12-18');
    expect(quote.snapshotId).toBe('sync_runs:5:2026-12-05');
    expect(quote.selectedObservationId).toBe(
      `price_history:tcgdex:${FOX_HOLO}:2026-12-05:market_mark`
    );
    expect(quote.freshness).toMatchObject({
      state: 'aging',
      observedDay: '2026-12-05',
      refreshDay: '2026-12-05',
      lastChangedDay: '2026-12-04',
      ageDays: 13,
      carriedForward: false,
    });
    expect(receipt.line.text).toBe('$2,069.14 · Holofoil · Near Mint · Dec 5, 2026');
    expect(finishDefaulted).toBe(false);
    expect(finishes.map((f: { variantKey: string }) => f.variantKey)).toEqual([
      'holofoil',
      'reverseHolofoil',
    ]);

    const excluded = (feed: string, kind: string) =>
      receipt.excluded.filter(
        (e: { feed: string; kind: string }) => e.feed === feed && e.kind === kind
      );
    // The catalog copy the old detail page headlined.
    expect(excluded('catalog_fallback', 'market_mark')[0]).toMatchObject({
      amount: { formatted: '$2,264.70' },
      day: '2026-10-17',
      reason: 'lower_priority_than_selected',
      detail: 'freshness',
    });
    // The catalog card record is another stale copy of the same figure.
    expect(excluded('catalog_json', 'market_mark')[0]).toMatchObject({
      amount: { formatted: '$2,264.70' },
      reason: 'lower_priority_than_selected',
    });
    expect(excluded('pricecharting_sold', 'sold_guide')[0]).toMatchObject({
      amount: { formatted: '$1,876.17' },
      day: '2026-09-24',
      reason: 'mixed_condition',
    });
    expect(excluded('pricecharting', 'sold_guide')[0]).toMatchObject({
      amount: { formatted: '$1,612.50' },
      reason: 'mixed_condition',
    });
    expect(excluded('tcgdex', 'listing_low')[0].reason).toBe('kind_not_allowed_for_purpose');
    // The reverse holo is a different finish, whatever feed reports it.
    for (const entry of receipt.excluded.filter((e: { observationId: string }) =>
      e.observationId.includes('reverseholofoil')
    )) {
      expect(entry.reason).toBe('different_finish');
    }
  });

  it('reads a relay row with no subtype as the finish its mapping names', async () => {
    const res = await card(FOX, { finish: 'holofoil' });
    expect(res.body.data.quote.basis).toMatchObject({ feed: 'tcgdex', finish: 'holofoil' });
  });

  it('uses a fixed default finish and says so, instead of the most expensive one', async () => {
    const res = await card(FOX);
    expect(res.body.data.finishDefaulted).toBe(true);
    expect(res.body.data.quote.identity.finish).toBe('holofoil');
    const reverse = await card(FOX, { finish: 'reverseHolofoil' });
    expect(reverse.body.data.quote.amount.minor).toBe(1125);
    expect(reverse.body.data.receipt.line.text).toBe(
      '$11.25 · Reverse Holofoil · Near Mint · Dec 5, 2026'
    );
    // Holofoil sorts first because of its name, not its price.
    expect(
      orderFinishes(['reverseHolofoil', 'normal', '1stEditionHolofoil', 'holofoil']).map(
        (f) => f.label
      )
    ).toEqual(['Holofoil', 'Normal', 'Reverse Holofoil', '1st Edition Holofoil']);
  });

  it('gives the same cents and the same reference to every caller of the same request', async () => {
    const first = await card(FOX, { finish: 'holofoil' });
    const second = await card(FOX, {
      finish: 'Holofoil',
      purpose: 'market_mark',
      cutoff: '2026-12-18',
    });
    const batch = await request(app)
      .get('/api/quotes/batch')
      .query({ ids: FOX, finish: 'holofoil' });
    expect(second.body.data.quote.amount).toEqual(first.body.data.quote.amount);
    expect(second.body.data.quote.traceRef).toBe(first.body.data.quote.traceRef);
    expect(batch.body.data[0].quote).toMatchObject({
      price: 2069.14,
      traceRef: first.body.data.quote.traceRef,
      observedDay: '2026-12-05',
      freshness: 'aging',
      kind: 'market_mark',
    });
  });

  it('answers each purpose from its own kind of observation', async () => {
    const ask = await card(FOX, { finish: 'holofoil', purpose: 'executable_ask' });
    // Every stored ask is older than a week by the 18th: no executable ask is claimed.
    expect(ask.body.data.quote.status).toBe('unknown');
    expect(ask.body.data.quote.amount).toBeNull();
    // Asked as of 5 December, before that day's rows were backfilled: the newest ask on hand
    // then was the 30 November read. The copies filed on 1-3 December are not asks.
    const askOnDay = await card(FOX, {
      finish: 'holofoil',
      purpose: 'executable_ask',
      cutoff: '2026-12-05',
    });
    expect(askOnDay.body.data.quote.amount.minor).toBe(162596);
    expect(askOnDay.body.data.quote.basis.kind).toBe('listing_low');
    expect(askOnDay.body.data.quote.freshness).toMatchObject({
      observedDay: '2026-11-30',
      ageDays: 5,
    });

    const guide = await card(FOX, { finish: 'holofoil', purpose: 'sold_guide' });
    expect(guide.body.data.quote.amount.minor).toBe(161250);
    expect(guide.body.data.receipt.line.text).toBe(
      '$1,612.50 · Holofoil · Mixed conditions · Dec 18, 2026'
    );
    expect(guide.body.data.quote.basis.sample).toEqual({ windowDays: null, count: 60 });

    const alert = await card(FOX, { finish: 'holofoil', purpose: 'alerts' });
    expect(alert.body.data.quote.status).toBe('unknown');
    const alertOnDay = await card(FOX, {
      finish: 'holofoil',
      purpose: 'alerts',
      cutoff: '2026-12-01',
    });
    expect(alertOnDay.body.data.quote.amount.minor).toBe(214510);
    expect(alertOnDay.body.data.quote.freshness.observedDay).toBe('2026-11-30');
  });

  it('holds a model input to when the row actually arrived', async () => {
    // The 5 December figures were backfilled on the 18th. On the 10th a model could not have seen them.
    const onTenth = await card(FOX, {
      finish: 'holofoil',
      purpose: 'modeling',
      cutoff: '2026-12-10T12:00:00Z',
    });
    expect(onTenth.body.data.quote.amount.minor).toBe(214510);
    expect(onTenth.body.data.quote.freshness.observedDay).toBe('2026-11-30');
    const afterBackfill = await card(FOX, {
      finish: 'holofoil',
      purpose: 'modeling',
      cutoff: '2026-12-18T20:00:00Z',
    });
    expect(afterBackfill.body.data.quote.amount.minor).toBe(206914);
  });

  it('prices each slab label separately and withholds an unverified match', async () => {
    const slabQuote = (grade: string, grader = 'bgs') =>
      card(FOX, { finish: 'holofoil', grader, grade });
    expect((await slabQuote('10')).body.data.quote.amount.minor).toBe(457871);
    const black = await slabQuote('10 black');
    expect(black.body.data.quote.amount.minor).toBe(2727500);
    expect(black.body.data.receipt.line.text).toBe(
      '$27,275.00 · Holofoil · BGS 10 Black Label · Dec 18, 2026'
    );
    expect(black.body.data.quote.lastSale).toMatchObject({
      amount: { minor: 2438891 },
      day: '2026-09-14',
    });
    const psa = await slabQuote('10', 'psa');
    expect(psa.body.data.quote.amount.minor).toBe(323783);
    expect(psa.body.data.quote.lastSale).toMatchObject({
      amount: { minor: 329900 },
      day: '2026-12-17',
    });
    const sgc = await slabQuote('10', 'sgc');
    expect(sgc.body.data.quote.status).toBe('unknown');
    expect(
      sgc.body.data.quote.rejected.find(
        (r: { kind: string; reason: string }) =>
          r.kind === 'graded_guide' && r.reason === 'quarantined_mapping'
      )
    ).toBeTruthy();
  });

  it('reconciles two purposes for one print', async () => {
    const res = await request(app)
      .get(`/api/quotes/compare/${FOX}`)
      .query({ finish: 'holofoil', a: 'market_mark', b: 'sold_guide' });
    expect(res.status).toBe(200);
    expect(res.body.data.comparison).toMatchObject({
      comparable: true,
      sameBasis: false,
      sameBasisDisagreement: false,
      deltaMinor: 161250 - 206914,
    });
    expect(res.body.data.comparison.differences[0]).toMatchObject({ code: 'kind' });
  });

  it('shows Cardmarket euros as euros, converted at the recorded rate, from the current identifier only', async () => {
    const res = await card(MOTH_JA);
    const { quote, receipt } = res.body.data;
    // 244.12 stored dollars / 1.08 = 226.04 euros.
    expect(quote.amount).toEqual({ minor: 24412, currency: 'USD', scale: 2 });
    expect(quote.nativeAmount).toEqual({ minor: 22604, currency: 'EUR', scale: 2 });
    expect(quote.fx).toMatchObject({ base: 'EUR', quote: 'USD', rate: '1.08', asOf: null });
    expect(quote.basis).toMatchObject({
      marketplace: 'cardmarket',
      asset: { kind: 'raw', condition: 'mixed' },
    });
    expect(receipt.line.text).toBe('$244.12 · Normal · Mixed conditions · Dec 5, 2026');
    // The old channel-keyed identifier is frozen at a different figure and prices nothing.
    const frozen = quote.rejected.find(
      (r: { sourceKey: string; kind: string }) =>
        r.sourceKey === 'ja|tst9a|217|ex|cardmarket' && r.kind === 'market_mark'
    );
    expect(frozen).toMatchObject({ reason: 'quarantined_mapping' });
    expect(frozen.amount).toMatchObject({ currency: 'EUR' });
  });

  it('keeps One Piece printings apart and never shows a stored zero as a price', async () => {
    const base = await card(SAILOR, { game: 'onepiece' });
    const parallel = await card(SAILOR_PARALLEL, { game: 'onepiece' });
    const serial = await card(SAILOR_SERIAL, { game: 'onepiece' });
    expect(base.body.data.quote.amount.minor).toBe(548);
    expect(parallel.body.data.quote.amount.minor).toBe(7201);
    expect(parallel.body.data.quote.identity.printing.art).toBe('p1');
    expect(parallel.body.data.quote.freshness).toMatchObject({
      state: 'stale',
      ageDays: 19,
      lastChangedDay: '2026-11-29',
    });
    expect(serial.body.data.quote.status).toBe('unknown');
    expect(serial.body.data.quote.amount).toBeNull();
    expect(serial.body.data.receipt.line.amount).toBeNull();
    expect(
      serial.body.data.quote.rejected.find((r: { kind: string }) => r.kind === 'market_mark').reason
    ).toBe('non_positive_amount');
    // Its only figure is an asking price, and it is reported as one.
    const ask = await card(SAILOR_SERIAL, {
      game: 'onepiece',
      purpose: 'executable_ask',
      cutoff: '2026-11-29',
    });
    expect(ask.body.data.quote.amount.minor).toBe(219999);
    expect(ask.body.data.quote.basis.kind).toBe('listing_low');
  });

  it('never chooses between One Piece printings that share an image id', async () => {
    // TS01-120 is carried by the base print and by the serial-numbered one; TS01-120_p1 by one print.
    const shared = await card('TS01-120', { game: 'onepiece' });
    expect(shared.status).toBe(409);
    expect(shared.body.ambiguous).toBe(true);
    expect(shared.body.data).toBeUndefined();
    expect(shared.body.candidates.map((c: { catalogId: string }) => c.catalogId)).toEqual([
      SAILOR,
      SAILOR_SERIAL,
    ]);
    // The same answer whichever print is dearer on the day asked about.
    const earlier = await card('TS01-120', { game: 'onepiece', cutoff: '2026-11-29' });
    expect(earlier.status).toBe(409);
    expect(earlier.body.candidates).toEqual(shared.body.candidates);

    const unique = await card('TS01-120_p1', { game: 'onepiece' });
    expect(unique.status).toBe(200);
    expect(unique.body.data.cardId).toBe(SAILOR_PARALLEL);
    expect(unique.body.requestedId).toBe('TS01-120_p1');
    const byCatalogId = await card(SAILOR_PARALLEL, { game: 'onepiece' });
    expect(unique.body.data.quote.amount.minor).toBe(7201);
    expect(unique.body.data.quote.traceRef).toBe(byCatalogId.body.data.quote.traceRef);
    expect(byCatalogId.body.requestedId).toBeUndefined();

    const compared = await request(app)
      .get('/api/quotes/compare/TS01-120')
      .query({ game: 'onepiece' });
    expect(compared.status).toBe(409);

    const batch = await request(app)
      .get('/api/quotes/batch')
      .query({ ids: `TS01-120,TS01-120_p1,${SAILOR}`, game: 'onepiece' });
    expect(
      batch.body.data.map((d: { found: boolean; cardId: string }) => [d.found, d.cardId])
    ).toEqual([
      [false, 'TS01-120'],
      [true, SAILOR_PARALLEL],
      [true, SAILOR],
    ]);
    expect(batch.body.data[0].ambiguous).toBe(true);
    expect(batch.body.data[0].candidates).toHaveLength(2);
    expect(batch.body.data[1].requestedId).toBe('TS01-120_p1');
  });

  it('serves a list in one call, marking what it could not find', async () => {
    const res = await request(app)
      .post('/api/quotes/batch')
      .send({
        cutoff: '2026-12-18',
        items: [
          { cardId: FOX, finish: 'holofoil' },
          { cardId: FOX, finish: 'reverseHolofoil' },
          { cardId: SAILOR_PARALLEL, game: 'onepiece' },
          { cardId: 'nope-1' },
          { cardId: FOX, purpose: 'not-a-purpose' },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(5);
    expect(
      res.body.data.map((d: { found: boolean; quote?: { price: number | null } }) => [
        d.found,
        d.quote?.price ?? null,
      ])
    ).toEqual([
      [true, 2069.14],
      [true, 11.25],
      [true, 72.01],
      [false, null],
      [false, null],
    ]);
    expect(res.body.data[3].error).toBe('Card not found.');
    expect(res.body.data[0].receipt).toBeUndefined();
    const detailed = await request(app)
      .get('/api/quotes/batch')
      .query({ ids: `${FOX},${MOTH_JA}`, detail: '1' });
    expect(detailed.body.data[1].receipt.amounts.native.formatted).toBe('€226.04');
  });

  it('rejects malformed requests and unknown cards plainly', async () => {
    expect((await card('nope-1')).status).toBe(404);
    expect((await card(FOX, { purpose: 'best' })).status).toBe(400);
    expect((await card(FOX, { grader: 'psa' })).status).toBe(400);
    expect((await card(FOX, { cutoff: 'yesterday' })).status).toBe(400);
    expect((await card(FOX, { game: 'magic' })).status).toBe(400);
    expect((await request(app).get('/api/quotes/batch')).status).toBe(400);
    const tooMany = new Array(101).fill(FOX).join(',');
    expect((await request(app).get('/api/quotes/batch').query({ ids: tooMany })).status).toBe(400);
  });

  it('publishes the policies it applies', async () => {
    const res = await request(app).get('/api/quotes/policies');
    expect(res.body.policies.map((p: { purpose: string }) => p.purpose)).toEqual([
      'market_mark',
      'executable_ask',
      'sold_guide',
      'sale',
      'grading',
      'alerts',
      'simulated_packs',
      'modeling',
    ]);
    expect(res.body.policyVersion).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
  });

  it('stops pricing a quarantined identifier and prices it again once released', async () => {
    const entry = await quarantineMapping({
      uniqueIdentifier: FOX_REVERSE,
      cardId: FOX,
      provider: 'tcgplayer',
      providerProductId: '246723',
      reason: 'product id is shared with the holofoil print',
      evidence: { sharedWith: FOX_HOLO },
      actor: 'test',
      at: '2026-12-18T20:00:00.000Z',
    });
    expect(entry.status).toBe('quarantined');
    // Quarantining twice keeps one open entry.
    const again = await quarantineMapping({
      uniqueIdentifier: FOX_REVERSE,
      reason: 'duplicate report',
      actor: 'test',
      at: '2026-12-18T20:01:00.000Z',
    });
    expect(again.id).toBe(entry.id);

    const held = await card(FOX, { finish: 'reverseHolofoil' });
    // The identifier's own rows price nothing; the catalog record is a separate source and still answers.
    expect(held.body.data.quote.basis.feed).toBe('catalog_json');
    expect(
      held.body.data.quote.rejected.find(
        (r: { kind: string; sourceKey: string }) =>
          r.kind === 'market_mark' && r.sourceKey === FOX_REVERSE
      ).reason
    ).toBe('quarantined_mapping');
    // The raw rows are untouched.
    const listed = await request(app)
      .get('/api/quotes/quarantine')
      .query({ status: 'quarantined' });
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).toMatchObject({
      uniqueIdentifier: FOX_REVERSE,
      evidence: { sharedWith: FOX_HOLO },
    });

    const released = await releaseMapping(entry.id, {
      actor: 'test',
      note: 'confirmed separate product',
      at: '2026-12-18T20:05:00.000Z',
    });
    expect(released).toMatchObject({
      status: 'released',
      releasedBy: 'test',
      releaseNote: 'confirmed separate product',
    });
    const back = await card(FOX, { finish: 'reverseHolofoil' });
    expect(back.body.data.quote.amount.minor).toBe(1125);
    expect(back.body.data.quote.basis.feed).toBe('tcgdex');
    expect(await listQuarantine('quarantined')).toHaveLength(0);
    expect(await listQuarantine()).toHaveLength(1);
    expect(
      await releaseMapping(9999, { actor: 'test', at: '2026-12-18T20:06:00.000Z' })
    ).toBeNull();
  });

  it('refuses a batch cutoff it cannot read instead of pricing against it', async () => {
    const res = await request(app)
      .post('/api/quotes/batch')
      .send({ cutoff: 'banana', items: [{ cardId: FOX, finish: 'holofoil' }] });
    expect(res.status).toBe(400);
    expect(res.body.data).toBeUndefined();
  });

  it('gives a batch item with its own cutoff the same answer as a single request', async () => {
    const cutoffs = ['2026-11-30', '2026-12-05', '2026-12-18'];
    const singles: Array<{ traceRef: string }> = [];
    for (const cutoff of cutoffs) {
      singles.push((await card(FOX, { finish: 'holofoil', cutoff })).body.data.quote);
    }
    // The batch-level cutoff is the earliest day; later items must not lose rows to it.
    const res = await request(app)
      .post('/api/quotes/batch')
      .send({
        cutoff: '2026-11-30',
        items: cutoffs.map((cutoff) => ({ cardId: FOX, finish: 'holofoil', cutoff })),
      });
    expect(res.status).toBe(200);
    res.body.data.forEach((item: { quote: { amount: unknown; traceRef: string } }, i: number) => {
      expect(item.quote.traceRef).toBe(singles[i].traceRef);
      expect(item.quote.amount).not.toBeNull();
    });
    const prices = res.body.data.map((d: { quote: { price: number } }) => d.quote.price);
    expect(prices[2]).toBe(2069.14);
    // An earlier cutoff never sees a later observation.
    expect(res.body.data[0].quote.observedDay <= '2026-11-30').toBe(true);
    // Order of items does not change any answer.
    const reversed = await request(app)
      .post('/api/quotes/batch')
      .send({
        cutoff: '2026-11-30',
        items: [...cutoffs]
          .reverse()
          .map((cutoff) => ({ cardId: FOX, finish: 'holofoil', cutoff })),
      });
    expect(
      reversed.body.data.map((d: { quote: { traceRef: string } }) => d.quote.traceRef).reverse()
    ).toEqual(singles.map((q: { traceRef: string }) => q.traceRef));
  });

  it('never reports an unknown price as zero, in a list or alone', async () => {
    const single = await card(SAILOR_SERIAL, { game: 'onepiece' });
    expect(single.status).toBe(200);
    expect(single.body.data.quote.status).toBe('unknown');
    expect(single.body.data.quote.amount).toBeNull();
    const list = await request(app)
      .post('/api/quotes/batch')
      .send({ items: [{ cardId: SAILOR_SERIAL, game: 'onepiece' }] });
    expect(list.body.data[0].found).toBe(true);
    expect(list.body.data[0].quote.price).toBeNull();
    expect(list.body.data[0].quote.status).toBe('unknown');
  });

  it('does not answer a Pokemon id under the One Piece game or the reverse', async () => {
    expect((await card(FOX, { game: 'onepiece' })).status).toBe(404);
    expect((await card(SAILOR_PARALLEL, { game: 'pokemon' })).status).toBe(404);
  });

  it('requires an admin to change the review queue', async () => {
    const res = await request(app)
      .post('/api/quotes/quarantine')
      .send({ uniqueIdentifier: FOX_HOLO, reason: 'x' });
    expect(res.status).toBe(401);
    expect((await request(app).post('/api/quotes/quarantine/1/release').send({})).status).toBe(401);
  });
});
