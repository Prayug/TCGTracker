import express from 'express';
import request from 'supertest';
import { getDb } from '../../db/database';
import type { OPTCGCardResponse } from '../../services/providers/onePieceOptcgClient';
import router from '../onePieceCards';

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
       VALUES (?, '2026-12-17', ?, ?, 'optcg')`,
      [catalogId, price, price]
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
  await run('DROP TABLE IF EXISTS onepiece_catalog');
  await run('DROP TABLE IF EXISTS onepiece_price_history');
});

describe('GET /api/cards/onepiece result marks', () => {
  it('gives each art its own row with the quote the card page shows', async () => {
    const res = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119' });
    expect(res.status).toBe(200);
    const rows = res.body.data as Row[];
    expect(rows.map((r) => r.id)).toEqual([BASE_ID, ALT_ID, UNPRICED_ID]);
    expect(rows.every((r) => r.searchMatch.exact)).toBe(true);

    const base = rows[0].marketQuote;
    expect(base).toMatchObject({ price: 45.63, observedDay: '2026-12-17' });
    expect(base?.traceRef).toMatch(/^qt1-/);
    expect(rows[1].marketQuote).toMatchObject({ price: 319.38, observedDay: '2026-12-17' });
    // Distinct prints, distinct receipts.
    expect(rows[1].marketQuote?.traceRef).not.toBe(base?.traceRef);
  });

  it('keeps an art with no observation unknown instead of borrowing a figure', async () => {
    const res = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119_p2' });
    const rows = res.body.data as Row[];
    expect(rows.map((r) => r.id)).toEqual([UNPRICED_ID]);
    // The provider's listing figure stays on the record; the mark says nothing is observed.
    expect(rows[0].marketQuote?.price ?? null).toBeNull();
    expect(rows[0].marketQuote?.price).not.toBe(0);
  });

  it('answers the same receipt twice in one day', async () => {
    const first = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119_p1' });
    const second = await request(app).get('/api/cards/onepiece').query({ query: 'OP90-119_p1' });
    expect(first.body.data[0].marketQuote.traceRef).toBe(
      second.body.data[0].marketQuote.traceRef
    );
  });
});
