import express from 'express';
import request from 'supertest';
import { Database } from 'sqlite3';

/**
 * Wishlist wants through the real router and service on in-memory SQLite:
 * per-user isolation, two finishes of one card, acquired history beside a new
 * want, and entries written before the want model still reading as they did.
 */

jest.mock('../../middleware/auth', () => {
  type Req = { headers: Record<string, string | undefined>; user?: { id: number } };
  return {
    authenticate: (
      req: Req,
      res: { status: (n: number) => { json: (b: unknown) => void } },
      next: () => void
    ) => {
      const id = req.headers['x-test-user'];
      if (!id) return res.status(401).json({ success: false, error: 'Sign in' });
      req.user = { id: Number(id) };
      return next();
    },
  };
});

import { createWatchlistsRouter } from '../watchlists';
import {
  WatchlistService,
  parseWatchlistRowKey,
  watchlistRowKey,
} from '../../services/watchlistService';

let db: Database;
let app: express.Express;

beforeEach(async () => {
  db = new Database(':memory:');
  const service = new WatchlistService(db);
  await service.ensureSchema();
  app = express();
  app.use(express.json());
  app.use('/api/watchlists', createWatchlistsRouter(service));
});

afterEach((done) => {
  db.close(() => done());
});

const card = (id: string) => ({ id, name: `Card ${id}`, set: { name: 'Set' } });

const want = (id: string, cardId: string, extra: Record<string, unknown> = {}) => ({
  id,
  cardId,
  cardName: `Card ${cardId}`,
  game: 'pokemon',
  listType: 'wishlist',
  priority: 'medium',
  addedAt: '2026-12-01T00:00:00.000Z',
  card: card(cardId),
  ...extra,
});

type Row = {
  card_id: string;
  client_id: string | null;
  card_data: string | null;
  target_price: number | null;
};

async function wishlistOf(user: number): Promise<Row[]> {
  const res = await request(app)
    .get('/api/watchlists?listType=wishlist')
    .set('x-test-user', String(user))
    .expect(200);
  return res.body.data.items as Row[];
}

describe('wishlist wants on the server', () => {
  it('keeps each user to their own wants', async () => {
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '1')
      .send({ items: [want('a1', 'sv1-1', { targetCents: 500, targetPrice: 5 })] })
      .expect(200);
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '2')
      .send({ items: [want('b1', 'sv1-2')] })
      .expect(200);

    expect((await wishlistOf(1)).map((r) => r.client_id)).toEqual(['a1']);
    expect((await wishlistOf(2)).map((r) => r.client_id)).toEqual(['b1']);

    // User 2 wiping or deleting cannot reach user 1's rows.
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '2')
      .send({ items: [], wipeListTypes: ['wishlist'] })
      .expect(200);
    await request(app)
      .delete('/api/watchlists/sv1-1?listType=wishlist&game=pokemon')
      .set('x-test-user', '2')
      .expect(200);
    expect((await wishlistOf(1)).map((r) => r.client_id)).toEqual(['a1']);
    expect(await wishlistOf(2)).toEqual([]);

    await request(app).get('/api/watchlists').expect(401);
  });

  it('stores two finishes of one card and acquired history beside a new want, every field as sent', async () => {
    const holo = want('w-holo', 'sv1-1', {
      finish: 'holofoil',
      condition: 'LP',
      targetCents: 4110,
      targetCurrency: 'USD',
      targetPrice: 41.1,
      priceWhenAdded: {
        cents: 4999,
        currency: 'USD',
        asOf: '2026-12-01T00:00:00.000Z',
        basis: 'quote',
      },
      origin: { kind: 'set', id: 'sv1', label: 'Scarlet & Violet, master set' },
      alert: {
        id: '17',
        kind: 'price_below',
        thresholdCents: 4110,
        createdAt: '2026-12-02T00:00:00.000Z',
      },
    });
    const reverse = want('w-rev', 'sv1-1', {
      finish: 'reverseHolofoil',
      targetCents: 800,
      targetCurrency: 'JPY',
    });
    const bought = want('w-old', 'sv1-1', {
      finish: 'holofoil',
      acquired: { at: '2026-11-20T00:00:00.000Z', via: 'vault', lotId: null },
    });
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '1')
      .send({ items: [holo, reverse, bought] })
      .expect(200);

    const rows = await wishlistOf(1);
    expect(rows.map((r) => r.card_id).sort()).toEqual([
      'sv1-1::holofoil',
      'sv1-1::holofoil@w-old',
      'sv1-1::reverseHolofoil',
    ]);
    const stored = rows.map((r) => JSON.parse(r.card_data ?? '{}'));
    const byId = new Map(stored.map((s) => [s.id, s]));
    expect(byId.get('w-holo')).toMatchObject({
      cardId: 'sv1-1',
      finish: 'holofoil',
      condition: 'LP',
      targetCents: 4110,
      priceWhenAdded: { cents: 4999, basis: 'quote' },
      origin: { kind: 'set', id: 'sv1' },
      alert: { id: '17', thresholdCents: 4110 },
    });
    expect(byId.get('w-rev')).toMatchObject({ targetCents: 800, targetCurrency: 'JPY' });
    expect(byId.get('w-old')).toMatchObject({ acquired: { via: 'vault' } });
  });

  it('reads entries written before the want model exactly as before', async () => {
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '1')
      .send({
        items: [
          {
            id: 'old',
            cardId: 'base1-4',
            cardName: 'Charizard',
            listType: 'wishlist',
            targetPrice: 250,
          },
          { id: 't', cardId: 'base1-4', cardName: 'Charizard', listType: 'tracked' },
        ],
      })
      .expect(200);
    const rows = await wishlistOf(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ card_id: 'base1-4', target_price: 250, card_data: null });
  });

  it('refuses malformed want fields instead of storing them', async () => {
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '1')
      .send({ items: [want('x', 'sv1-1', { targetCents: 12.5 })] })
      .expect(400);
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '1')
      .send({ items: [want('x', 'sv1-1', { condition: 'mint-ish' })] })
      .expect(400);
  });

  it('row keys round-trip', () => {
    for (const item of [
      { id: 'a', cardId: 'sv1-1', listType: 'wishlist' as const, finish: 'holofoil' },
      { id: 'b', cardId: 'OP05-119', listType: 'wishlist' as const, finish: null },
      {
        id: 'c',
        cardId: 'sv1-1',
        listType: 'wishlist' as const,
        finish: 'holofoil',
        acquired: { at: 'x' },
      },
      { id: 'd', cardId: 'sv1-1', listType: 'tracked' as const, finish: 'holofoil' },
    ]) {
      const parsed = parseWatchlistRowKey(watchlistRowKey(item));
      expect(parsed.cardId).toBe(item.cardId);
      expect(parsed.finish).toBe(item.listType === 'wishlist' ? item.finish : null);
    }
  });
});

describe('overlapping syncs', () => {
  it('a burst of syncs from one collector all succeed and leave one whole list, never a mix', async () => {
    // A bulk add (a set checklist hand-off, a binder's planned prints) used to send
    // one full-replace sync per want; they overlap on the one database connection.
    const lists = Array.from({ length: 12 }, (_, n) =>
      Array.from({ length: n + 1 }, (_, i) => want(`w${i}`, `sv1-${i + 1}`))
    );
    const answers = await Promise.all(
      lists.map((items) =>
        request(app).post('/api/watchlists/sync').set('x-test-user', '1').send({ items })
      )
    );
    expect(answers.map((a) => a.status)).toEqual(lists.map(() => 200));
    const ids = (await wishlistOf(1)).map((r) => r.client_id).sort();
    const whole = lists.map((items) =>
      items
        .map((i) => i.id)
        .sort()
        .join(',')
    );
    expect(whole).toContain(ids.join(','));
  });

  it('a wipe overlapping a sync from another collector touches only its own rows', async () => {
    await request(app)
      .post('/api/watchlists/sync')
      .set('x-test-user', '1')
      .send({ items: [want('a1', 'sv1-1')] })
      .expect(200);
    const answers = await Promise.all([
      request(app)
        .post('/api/watchlists/sync')
        .set('x-test-user', '2')
        .send({ items: [], wipeListTypes: ['wishlist'] }),
      request(app)
        .post('/api/watchlists/sync')
        .set('x-test-user', '1')
        .send({ items: [want('a1', 'sv1-1'), want('a2', 'sv1-2')] }),
      request(app)
        .post('/api/watchlists/sync')
        .set('x-test-user', '2')
        .send({ items: [want('b1', 'sv1-1')] }),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect((await wishlistOf(1)).map((r) => r.client_id).sort()).toEqual(['a1', 'a2']);
    expect((await wishlistOf(2)).every((r) => r.client_id === 'b1')).toBe(true);
  });
});
