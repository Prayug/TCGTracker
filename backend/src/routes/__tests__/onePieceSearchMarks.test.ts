import express from 'express';
import request from 'supertest';
import { getDb } from '../../db/database';
import type { OPTCGCardResponse } from '../../services/providers/onePieceOptcgClient';
import router from '../onePieceCards';
import { pricingMigrations } from '../../db/migrationModules/pricing';
import { getCardQuote, summarize } from '../../pricing/quoteService';
import { notifyMarketDataChanged } from '../../services/moverSummaryService';

/**
 * GET /api/cards/onepiece?query= rows must show the same price, basis and
 * receipt as the card page (GET /api/quotes/card/:id) for the same print, and
 * every art of a shared number stays its own row. Cards and prices are invented.
 */

const mockLiveCards: OPTCGCardResponse[] = [];

jest.mock('../../services/providers/onePieceOptcgClient', () => ({
  getOptcgCatalog: jest.fn(async () => ({ cards: mockLiveCards, origin: { kind: 'local' } })),
  getOptcgSet: jest.fn(async () => ({ cards: [], origin: { kind: 'local' } })),
  getOptcgSetList: jest.fn(async () => ({ sets: [], origin: { kind: 'local' } })),
}));
jest.mock('../../services/onePiecePriceResolver', () => ({
  enrichOnePieceApiCards: jest.fn(async (cards: unknown[]) => cards),
}));

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) =>
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()))
  );

const app = express();
app.use('/api/cards', router);

const raw = (cardImageId: string, name: string, price: number): OPTCGCardResponse =>
  ({
    inventory_price: price,
    market_price: price,
    card_name: name,
    set_name: 'Fixture Era',
    card_text: '',
    set_id: 'OP-90',
    rarity: 'SEC',
    card_set_id: 'OP90-119',
    card_color: 'Red',
    card_type: 'Character',
    life: null,
    card_cost: '5',
    card_power: '6000',
    sub_types: null,
    counter_amount: null,
    attribute: null,
    date_scraped: '2026-12-17',
    card_image_id: cardImageId,
  }) as OPTCGCardResponse;

// The route and getCardQuote each read the clock, and a receipt names the New York day it
// was read on, so two reads either side of New York midnight would differ. Only Date is
// faked: it stands at 17:00 UTC today (midday in New York) until a test moves it on, never
// past that New York day. Timers and the database run as usual.
jest.useFakeTimers({
  now: new Date().setUTCHours(17, 0, 0, 0),
  doNotFake: [
    'hrtime',
    'nextTick',
    'performance',
    'queueMicrotask',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'requestIdleCallback',
    'cancelIdleCallback',
    'setImmediate',
    'clearImmediate',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ],
});

/** Yesterday (UTC) for whoever runs this, so the quote policy always sees a one-day-old mark. */
const OBSERVED = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

const BASE_ID = 'OP-90::OP90-119::Fixture Captain';
const ALT_ID = 'OP-90::OP90-119_p1::Fixture Captain (Parallel)';
const UNPRICED_ID = 'OP-90::OP90-119_p2::Fixture Captain (Parallel)';

beforeAll(async () => {
  await run('DROP TABLE IF EXISTS onepiece_catalog');
  await run('DROP TABLE IF EXISTS onepiece_price_history');
  await run(`CREATE TABLE onepiece_catalog (
    catalogId TEXT PRIMARY KEY, cardSetId TEXT NOT NULL, cardImageId TEXT NOT NULL,
    cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL, rarity TEXT,
    cardColor TEXT, cardType TEXT, cardCost TEXT, cardPower TEXT, counterAmount INTEGER,
    life TEXT, subTypes TEXT, attribute TEXT, cardText TEXT, imageUrl TEXT,
    marketPrice REAL, inventoryPrice REAL)`);
  await run(`CREATE TABLE onepiece_price_history (
    catalogId TEXT NOT NULL, date TEXT NOT NULL, marketPrice REAL, inventoryPrice REAL,
    source TEXT NOT NULL, PRIMARY KEY (catalogId, date, source))`);
  await run('DROP TABLE IF EXISTS graded_prices');
  await run(`CREATE TABLE graded_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
    variantKey TEXT NOT NULL DEFAULT 'normal', grader TEXT NOT NULL, grade TEXT NOT NULL,
    price REAL, soldListings INTEGER, fetchedAt TEXT, productId TEXT, verified INTEGER DEFAULT 0,
    sourceUrl TEXT, lastSoldDate TEXT, lastSoldPrice REAL, listedLow REAL, listedAvg REAL,
    listedCount INTEGER, listedFetchedAt TEXT)`);
  for (const migration of pricingMigrations) await migration.up(getDb());
  for (const [catalogId, imageId, name] of [
    [BASE_ID, 'OP90-119', 'Fixture Captain'],
    [ALT_ID, 'OP90-119_p1', 'Fixture Captain (Parallel)'],
    [UNPRICED_ID, 'OP90-119_p2', 'Fixture Captain (Parallel)'],
  ]) {
    await run(
      `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName, rarity)
       VALUES (?, 'OP90-119', ?, ?, 'OP-90', 'Fixture Era', 'SEC')`,
      [catalogId, imageId, name]
    );
  }
  mockLiveCards.push(
    raw('OP90-119', 'Fixture Captain', 40),
    raw('OP90-119_p1', 'Fixture Captain (Parallel)', 300),
    raw('OP90-119_p2', 'Fixture Captain (Parallel)', 900)
  );
  // Observed history exists for two of the three arts; the third has none at all.
  for (const [catalogId, price] of [
    [BASE_ID, 45.63],
    [ALT_ID, 319.38],
  ] as const) {
    await run(
      `INSERT INTO onepiece_price_history (catalogId, date, marketPrice, inventoryPrice, source)
       VALUES (?, ?, ?, ?, 'optcg')`,
      [catalogId, OBSERVED, price, price]
    );
  }
});

type Row = {
  id: string;
  marketPrice?: number;
  searchMatch: { exact: boolean };
  marketQuote?: {
    price: number | null;
    variantKey: string | null;
    observedDay: string | null;
    traceRef: string | null;
  };
};

afterAll(async () => {
  for (const table of ['onepiece_catalog', 'onepiece_price_history', 'graded_prices']) {
    await run(`DROP TABLE IF EXISTS ${table}`);
  }
  jest.useRealTimers();
});

describe('GET /api/cards/onepiece result marks', () => {
  it('gives each art its own row with the quote the card page shows', async () => {
    const res = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119' });
    expect(res.status).toBe(200);
    const rows = res.body.data as Row[];
    expect(rows.map((r) => r.id)).toEqual([BASE_ID, ALT_ID, UNPRICED_ID]);
    expect(rows.every((r) => r.searchMatch.exact)).toBe(true);

    const base = rows[0].marketQuote;
    expect(base).toMatchObject({ price: 45.63, observedDay: OBSERVED });
    expect(base?.traceRef).toMatch(/^qt1-/);
    expect(rows[1].marketQuote).toMatchObject({ price: 319.38, observedDay: OBSERVED });
    // Distinct prints, distinct receipts.
    expect(rows[1].marketQuote?.traceRef).not.toBe(base?.traceRef);

    // Later the same New York day, past the one-minute mark cache.
    jest.setSystemTime(Date.now() + 61_000);
    // The card page's headline for the same print: same amount, same receipt.
    const page = await getCardQuote(
      { game: 'onepiece', cardId: ALT_ID, purpose: 'market_mark' },
      { now: () => new Date() }
    );
    expect(page).not.toBeNull();
    const headline = summarize(page!);
    expect(rows[1].marketQuote).toMatchObject({
      price: headline.price,
      traceRef: headline.traceRef,
      variantKey: headline.finish,
    });
  });

  it('keeps an art with no observation unknown instead of borrowing a figure', async () => {
    const res = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119_p2' });
    const rows = res.body.data as Row[];
    expect(rows.map((r) => r.id)).toEqual([UNPRICED_ID]);
    // The provider's listing figure stays on the record; the mark says nothing is observed.
    expect(rows[0].marketQuote).toBeDefined();
    expect(rows[0].marketQuote?.price).toBeNull();
  });

  it('shows a price import on the next search instead of the cached mark', async () => {
    const before = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119' });
    expect(before.body.data[0].marketQuote.price).toBe(45.63);
    await run(
      `UPDATE onepiece_price_history SET marketPrice = 52.1, inventoryPrice = 52.1 WHERE catalogId = ?`,
      [BASE_ID]
    );
    notifyMarketDataChanged();
    const after = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119' });
    expect(after.body.data[0].marketQuote.price).toBe(52.1);
    // Later the same New York day, past the one-minute mark cache.
    jest.setSystemTime(Date.now() + 61_000);
    const page = summarize(
      (await getCardQuote(
        { game: 'onepiece', cardId: BASE_ID, purpose: 'market_mark' },
        { now: () => new Date() }
      ))!
    );
    expect(after.body.data[0].marketQuote.traceRef).toBe(page.traceRef);
  });

  it('answers the same receipt twice in one day', async () => {
    const first = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119_p1' });
    // Later the same New York day, past the one-minute mark cache.
    jest.setSystemTime(Date.now() + 61_000);
    const second = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119_p1' });
    expect(first.body.data[0].marketQuote.traceRef).toBe(second.body.data[0].marketQuote.traceRef);
  });
});
