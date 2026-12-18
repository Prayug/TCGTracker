import express from 'express';
import request from 'supertest';
import { getDb, initializeDatabase } from '../../../db/database';
import { runDb } from '../../../utils/dbAsync';

jest.mock('../../onePiecePriceResolver', () => ({
  enrichOnePieceApiCards: async (cards: unknown[]) => cards,
}));

import onePieceRoutes from '../../../routes/onePieceCards';
import {
  clearOptcgCatalogCache,
  getAllOptcgCards,
  getOptcgCatalog,
  getOptcgSet,
  getOptcgSetList,
} from '../onePieceOptcgClient';

const app = express();
app.use('/api/cards', onePieceRoutes);

const realFetch = global.fetch;
const fetchMock = jest.fn();

const insertCard = (
  catalogId: string,
  cardSetId: string,
  cardImageId: string,
  cardName: string,
  setId: string,
  marketPrice: number | null,
  syncedAt: string
) =>
  runDb(
    getDb(),
    `INSERT INTO onepiece_catalog
       (catalogId, cardSetId, cardImageId, cardName, setId, setName, rarity, imageUrl,
        marketPrice, inventoryPrice, syncedAt)
     VALUES (?, ?, ?, ?, ?, ?, 'SEC', '', ?, NULL, ?)`,
    [catalogId, cardSetId, cardImageId, cardName, setId, `Set ${setId}`, marketPrice, syncedAt]
  );

const providerCard = (name: string) => ({
  inventory_price: 1,
  market_price: 2,
  card_name: name,
  set_name: 'Fresh Set',
  card_text: '',
  set_id: 'OP-99',
  rarity: 'R',
  card_set_id: 'OP99-001',
  card_color: 'Red',
  card_type: 'Character',
  life: null,
  card_cost: null,
  card_power: null,
  sub_types: null,
  counter_amount: null,
  attribute: null,
  date_scraped: '2026-12-18',
  card_image_id: 'OP99-001',
  card_image: '',
});

const ok = (body: unknown) => ({ ok: true, status: 200, statusText: 'OK', json: async () => body });

beforeAll(async () => {
  await initializeDatabase();
  await insertCard(
    'OP-05::OP05-119::Monkey.D.Luffy (119)',
    'OP05-119',
    'OP05-119',
    'Monkey.D.Luffy (119)',
    'OP-05',
    27.17,
    '2026-12-17 09:00:00'
  );
  await insertCard(
    'OP-05::OP05-119_p1::Monkey.D.Luffy (119) (Alternate Art)',
    'OP05-119',
    'OP05-119_p1',
    'Monkey.D.Luffy (119) (Alternate Art)',
    'OP-05',
    152.76,
    '2026-12-18 09:00:00'
  );
  await insertCard(
    'OP-01::OP01-001::Roronoa Zoro',
    'OP01-001',
    'OP01-001',
    'Roronoa Zoro',
    'OP-01',
    null,
    '2026-12-16 09:00:00'
  );
});

beforeEach(() => {
  clearOptcgCatalogCache();
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(async () => {
  global.fetch = realFetch;
  // The shared handle would otherwise keep Jest from exiting.
  await new Promise<void>((resolve, reject) =>
    getDb().close((err) => (err ? reject(err) : resolve()))
  );
});

describe('One Piece catalog when the provider cannot be reached', () => {
  it('serves the last synced copy and says so, with unknown prices left unknown', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const { cards, origin } = await getOptcgCatalog();

    expect(origin.kind).toBe('local');
    expect(origin.asOf).toBe('2026-12-18 09:00:00');
    expect(origin.reason).toContain('fetch failed');
    expect(cards.map((c) => c.card_image_id).sort()).toEqual([
      'OP01-001',
      'OP05-119',
      'OP05-119_p1',
    ]);
    expect(cards.find((c) => c.card_image_id === 'OP01-001')?.market_price).toBeNull();
  });

  it('leaves the provider alone during the cooldown instead of failing on every request', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await getOptcgCatalog();
    const callsAfterFirst = fetchMock.mock.calls.length;
    await getOptcgCatalog();
    await getOptcgSetList();
    await getOptcgSet('OP-05');

    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it('never hands a sync the stale copy: a forced refresh throws', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(getAllOptcgCards(true)).rejects.toThrow('fetch failed');
  });

  it('builds the set list and one set from the local copy', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const { sets, origin } = await getOptcgSetList();
    expect(origin.kind).toBe('local');
    expect(sets.map((s) => s.set_id)).toEqual(expect.arrayContaining(['OP-05', 'OP-01', 'PROMO']));

    const set = await getOptcgSet('OP-05');
    expect(set.origin.kind).toBe('local');
    expect(set.cards).toHaveLength(2);
  });

  it('uses the provider again once it answers, and labels the answer as fresh', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      ok(String(url).includes('/allSetCards/') ? [providerCard('Fresh Card')] : [])
    );

    const { cards, origin } = await getOptcgCatalog();

    expect(origin.kind).toBe('provider');
    expect(cards.map((c) => c.card_name)).toEqual(['Fresh Card']);
  });
});

describe('One Piece routes when the provider cannot be reached', () => {
  beforeEach(() => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
  });

  it('search answers from the local copy and reports its origin and date', async () => {
    const res = await request(app).get('/api/cards/onepiece').query({ query: 'luffy' });

    expect(res.status).toBe(200);
    expect(res.body.source).toBe('local_catalog_tcgplayer_enriched');
    expect(res.body.catalog).toMatchObject({ kind: 'local', asOf: '2026-12-18 09:00:00' });
    expect(res.body.count).toBe(2);
  });

  it('the set list and a set page still load', async () => {
    const sets = await request(app).get('/api/cards/onepiece/sets');
    expect(sets.status).toBe(200);
    expect(sets.body.source).toBe('local_catalog');

    const set = await request(app).get('/api/cards/onepiece/set/OP-05');
    expect(set.status).toBe(200);
    expect(set.body.count).toBe(2);
    expect(set.body.catalog.kind).toBe('local');
  });

  it('an id opens exactly that print, with the whole family beside it', async () => {
    // The base print's id is the card number itself, so the number is not a
    // request for "whichever variant is worth most today".
    const base = await request(app).get('/api/cards/onepiece/card/OP05-119');
    expect(base.status).toBe(200);
    expect(base.body.data.cardImageId).toBe('OP05-119');
    expect(base.body.data.marketPrice).toBe(27.17);
    // The family comes back in catalog id order (base print, then its parallel),
    // never in price order.
    expect(base.body.variants.map((card: { cardImageId: string }) => card.cardImageId)).toEqual([
      'OP05-119',
      'OP05-119_p1',
    ]);

    const alternate = await request(app).get('/api/cards/onepiece/card/OP05-119_p1');
    expect(alternate.status).toBe(200);
    expect(alternate.body.data.cardImageId).toBe('OP05-119_p1');
    expect(alternate.body.data.marketPrice).toBe(152.76);
    expect(alternate.body.variants).toHaveLength(2);

    const unknown = await request(app).get('/api/cards/onepiece/card/OP77-777');
    expect(unknown.status).toBe(404);
  });

  it('a local card detail does not touch the provider at all', async () => {
    await request(app).get(
      `/api/cards/onepiece/card/${encodeURIComponent('OP-01::OP01-001::Roronoa Zoro')}`
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
