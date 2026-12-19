import express from 'express';
import request from 'supertest';
import { getDb } from '../../db/database';
import type { OPTCGCardResponse } from '../../services/providers/onePieceOptcgClient';
import router from '../onePieceCards';

/**
 * GET /api/cards/onepiece/card/:id with an id that is not a catalog id. An
 * image id can be carried by several printings (a reprint in another set);
 * the route must name the candidates instead of answering with whichever one
 * is dearer today. Cards, sets and prices are invented.
 */

const mockLiveCards: OPTCGCardResponse[] = [];

jest.mock('../../services/providers/onePieceOptcgClient', () => ({
  getOptcgCatalog: jest.fn(async () => ({ cards: mockLiveCards, origin: { kind: 'local' } })),
  getOptcgSet: jest.fn(async () => ({ cards: [], origin: { kind: 'local' } })),
  getOptcgSetList: jest.fn(async () => ({ sets: [], origin: { kind: 'local' } })),
}));
// Pricing enrichment is not what is under test: pass cards through unchanged.
jest.mock('../../services/onePiecePriceResolver', () => ({
  enrichOnePieceApiCards: jest.fn(async (cards: unknown[]) => cards),
}));

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) =>
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()))
  );

const app = express();
app.use('/api/cards', router);

const BASE = 'OP05::OP05-119::Monkey.D.Luffy';
const ALT = 'OP05::OP05-119_p1::Monkey.D.Luffy';
/** The same alternate art reprinted in another set: it carries the same image id. */
const ALT_REPRINT = 'PRB01::OP05-119_p1::Monkey.D.Luffy';
const LONE_P1 = 'OP07::OP07-050_p1::Boa Hancock';
const LONE_P2 = 'OP07::OP07-050_p2::Boa Hancock';

async function print(
  catalogId: string,
  cardSetId: string,
  cardImageId: string,
  setName: string,
  price: number
): Promise<void> {
  const [setId, , cardName] = catalogId.split('::');
  await run(
    `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName, rarity, marketPrice)
     VALUES (?, ?, ?, ?, ?, ?, 'SEC', ?)`,
    [catalogId, cardSetId, cardImageId, cardName, setId, setName, price]
  );
  await run(
    `INSERT INTO onepiece_price_history (catalogId, date, marketPrice, inventoryPrice, source)
     VALUES (?, '2026-12-17', ?, ?, 'optcg')`,
    [catalogId, price, price]
  );
}

const raw = (setId: string, cardSetId: string, imageId: string, price: number): OPTCGCardResponse =>
  ({
    inventory_price: price,
    market_price: price,
    card_name: 'Nami',
    set_name: `Set ${setId}`,
    card_text: '',
    set_id: setId,
    rarity: 'SR',
    card_set_id: cardSetId,
    card_color: 'Blue',
    card_type: 'Character',
    life: null,
    card_cost: '1',
    card_power: '1000',
    sub_types: null,
    counter_amount: null,
    attribute: null,
    date_scraped: '2026-12-17',
    card_image_id: imageId,
    card_image: '',
  }) as OPTCGCardResponse;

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
  await print(BASE, 'OP05-119', 'OP05-119', 'Awakening of the New Era', 6.5);
  await print(ALT, 'OP05-119', 'OP05-119_p1', 'Awakening of the New Era', 310);
  await print(ALT_REPRINT, 'OP05-119', 'OP05-119_p1', 'Premium Booster', 980);
  await print(LONE_P1, 'OP07-050', 'OP07-050_p1', '500 Years in the Future', 45);
  await print(LONE_P2, 'OP07-050', 'OP07-050_p2', '500 Years in the Future', 120);

  // Only the provider catalog knows these.
  mockLiveCards.push(
    raw('OP09', 'OP09-001', 'OP09-001_p2', 55),
    raw('PRB02', 'OP09-001', 'OP09-001_p2', 700),
    raw('OP09', 'OP09-002', 'OP09-002', 3)
  );
});

afterAll(async () => {
  await run('DROP TABLE IF EXISTS onepiece_catalog');
  await run('DROP TABLE IF EXISTS onepiece_price_history');
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

const lookup = (id: string) =>
  request(app).get(`/api/cards/onepiece/card/${encodeURIComponent(id)}`);

describe('One Piece card lookup by a shared image id', () => {
  it('names both printings by catalog id instead of answering with the dearer one', async () => {
    const res = await lookup('OP05-119_p1');
    expect(res.status).toBe(409);
    expect(res.body.ambiguous).toBe(true);
    expect(res.body.cardId).toBe('OP05-119_p1');
    expect(res.body.data).toBeUndefined();
    // Ordered by catalog id, never by price.
    expect(res.body.candidates.map((c: { catalogId: string }) => c.catalogId)).toEqual([
      ALT,
      ALT_REPRINT,
    ]);
    expect(res.body.candidates[0]).toEqual({
      catalogId: ALT,
      cardImageId: 'OP05-119_p1',
      cardSetId: 'OP05-119',
      cardName: 'Monkey.D.Luffy',
      setId: 'OP05',
      setName: 'Awakening of the New Era',
    });
  });

  it('answers with the one printing that carries an unshared image id, whatever the others cost', async () => {
    const res = await lookup('OP05-119');
    expect(res.status).toBe(200);
    expect(res.body.data.catalogId).toBe(BASE);
    expect(res.body.data.marketPrice).toBe(6.5);
    // Every printing of the card number is listed, in catalog id order.
    expect(res.body.variants.map((v: { catalogId: string }) => v.catalogId)).toEqual([
      BASE,
      ALT,
      ALT_REPRINT,
    ]);
  });

  it('does not choose between printings when none carries the id itself', async () => {
    const res = await lookup('OP07-050');
    expect(res.status).toBe(409);
    expect(res.body.candidates.map((c: { catalogId: string }) => c.catalogId)).toEqual([
      LONE_P1,
      LONE_P2,
    ]);
  });

  it('still answers a catalog id with exactly that printing', async () => {
    const res = await lookup(ALT_REPRINT);
    expect(res.status).toBe(200);
    expect(res.body.data.catalogId).toBe(ALT_REPRINT);
  });

  it('applies the same rule to printings only the provider catalog knows', async () => {
    const shared = await lookup('OP09-001_p2');
    expect(shared.status).toBe(409);
    expect(shared.body.candidates.map((c: { catalogId: string }) => c.catalogId)).toEqual([
      'OP09::OP09-001_p2::Nami',
      'PRB02::OP09-001_p2::Nami',
    ]);
    const single = await lookup('OP09-002');
    expect(single.status).toBe(200);
    expect(single.body.data.catalogId).toBe('OP09::OP09-002::Nami');
    expect((await lookup('OP99-999')).status).toBe(404);
  });
});
