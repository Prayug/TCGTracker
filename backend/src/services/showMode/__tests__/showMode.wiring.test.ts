/**
 * Card Show Mode on a database built by the production bootstrap, with the
 * router built the way routes.ts builds it: the app's own database handle and
 * the real vault, binder and wishlist services.
 */
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../../../config/env';
import { getDb, initializeDatabase } from '../../../db/database';
import { runMigrations } from '../../../db/migrations';
import { createShowModeRouter } from '../../../routes/showMode';
import { allDbRows, getDbRow, runDb } from '../../../utils/dbAsync';
import { BinderService } from '../../binderService';
import { PortfolioService } from '../../portfolioService';
import { WatchlistService } from '../../watchlistService';

jest.mock('../../canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../../pricing/quoteService', () => ({
  getCardQuote: jest.fn().mockResolvedValue(null),
}));

async function user(username: string) {
  const email = `${username}@collectors.test`;
  const { lastID } = await runDb(
    getDb(),
    'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
    [username, email, 'not-a-real-hash']
  );
  const token = jwt.sign({ id: lastID, email, username }, env.jwt.secret, { expiresIn: '1h' });
  return { id: lastID, auth: { Authorization: `Bearer ${token}` } };
}

describe('Card Show Mode in the production wiring', () => {
  let app: express.Express;
  let vault: PortfolioService;
  let binders: BinderService;
  let watchlist: WatchlistService;

  beforeAll(async () => {
    // The bootstrap schedules a vacuum and a recurring checkpoint on real
    // timers; left running they keep the test process alive after the run.
    const handle = { ref: () => handle, unref: () => handle };
    const timeout = jest.spyOn(global, 'setTimeout').mockImplementation((() => handle) as never);
    const interval = jest.spyOn(global, 'setInterval').mockImplementation((() => handle) as never);
    try {
      await initializeDatabase();
    } finally {
      timeout.mockRestore();
      interval.mockRestore();
    }
    await runMigrations(getDb());
    vault = new PortfolioService(getDb());
    binders = new BinderService(getDb());
    watchlist = new WatchlistService(getDb());
    await watchlist.ensureSchema();
    app = express();
    app.use(express.json());
    app.use(
      '/api/show',
      createShowModeRouter({
        portfolioService: vault,
        binderService: binders,
        watchlistService: watchlist,
      })
    );
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      getDb().close((err) => (err ? reject(err) : resolve()))
    );
  });

  it('creates its tables in the full chain and running the chain again changes nothing', async () => {
    const db = getDb();
    const tables = (
      await allDbRows<{ name: string }>(
        db,
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'show_%' ORDER BY name`
      )
    ).map((row) => row.name);
    expect(tables).toEqual([
      'show_offer_shares',
      'show_offers',
      'show_sessions',
      'show_stack_items',
      'show_transactions',
    ]);
    expect(await getDbRow(db, 'SELECT id, name FROM migrations WHERE id = 200')).toEqual({
      id: 200,
      name: 'show_mode_sessions_offers_transactions',
    });
    await runMigrations(db);
  });

  it('runs the acceptance story against the real vault, binder and wishlist', async () => {
    const alice = await user('show-alice');
    const mallory = await user('show-mallory');
    const binder = await binders.createBinder(alice.id, { name: 'Base set', game: 'pokemon' }, [
      { page_number: 1, slot_position: 1, card_id: 'sixty' },
    ]);
    const slotId = binder.slots[0].id;
    await watchlist.upsert(alice.id, {
      id: 'want-forty',
      cardId: 'forty',
      cardName: 'Card forty',
      game: 'pokemon',
      listType: 'wishlist',
    });

    const base = '/api/show/sessions/day-one';
    const item = (cardId: string, unitCents: number | null) => ({
      game: 'pokemon',
      cardId,
      cardName: `Card ${cardId}`,
      variant: 'holofoil',
      condition: 'Near Mint',
      quantity: 1,
      reference: {
        unitCents,
        receipt: null,
        unknownReason: unitCents == null ? 'No price is known.' : null,
      },
    });
    await request(app)
      .put(base)
      .set(alice.auth)
      .send({ name: 'Day one', budgetCents: 30_000 })
      .expect(200);
    await request(app)
      .put(`${base}/stack/a`)
      .set(alice.auth)
      .send(item('sixty', 6_000))
      .expect(200);
    await request(app)
      .put(`${base}/stack/b`)
      .set(alice.auth)
      .send(item('forty', 4_000))
      .expect(200);
    await request(app)
      .put(`${base}/stack/c`)
      .set(alice.auth)
      .send(item('mystery', null))
      .expect(200);
    await request(app)
      .put(`${base}/offers/o1`)
      .set(alice.auth)
      .send({ itemIds: ['a', 'b', 'c'], cashCents: 9_000 })
      .expect(200);

    const body = {
      confirm: true,
      idempotencyKey: 'day-one-o1-accept',
      choices: { c: { kind: 'manual', totalCents: 1_000 } },
      pockets: { a: { binderId: binder.id, slotId } },
      acquiredAt: '2026-12-18T18:00:00.000Z',
    };
    // Someone else cannot use Alice's pocket, session or offer.
    await request(app).post(`${base}/offers/o1/accept`).set(mallory.auth).send(body).expect(404);

    const first = await request(app).post(`${base}/offers/o1/accept`).set(alice.auth).send(body);
    expect(first.status).toBe(200);
    const again = await request(app).post(`${base}/offers/o1/accept`).set(alice.auth).send(body);
    expect(again.body.data).toMatchObject({
      transactionId: first.body.data.transactionId,
      status: 'applied',
      replayed: true,
    });

    const held = (await vault.listVaultLots(alice.id)).lots;
    expect(held.map((lot) => [lot.cardId, lot.cost])).toEqual([
      ['sixty', { state: 'known', unitCents: 4_800 }],
      ['forty', { state: 'known', unitCents: 3_200 }],
      ['mystery', { state: 'known', unitCents: 1_000 }],
    ]);
    expect(held[0].links.map((link) => [link.kind, link.ref])).toEqual([
      ['binder_pocket', `binder:${binder.id}/slot:${slotId}`],
    ]);
    expect(first.body.data.budget).toEqual({
      budgetCents: 30_000,
      spentCents: 9_000,
      leftCents: 21_000,
      overCents: 0,
    });
    expect(await watchlist.getForUser(alice.id, 'wishlist')).toEqual([]);

    await request(app)
      .post(`/api/show/transactions/${first.body.data.transactionId}/undo`)
      .set(alice.auth)
      .send({})
      .expect(200);
    expect((await vault.listVaultLots(alice.id)).lots).toEqual([]);
    const state = (await request(app).get(base).set(alice.auth).expect(200)).body.data;
    expect(state.budget.leftCents).toBe(30_000);
    expect((await watchlist.getForUser(alice.id, 'wishlist')).map((row) => row.card_id)).toEqual([
      'forty',
    ]);
  });

  it('refuses a pocket in a binder that is not the collector\u2019s own', async () => {
    const owner = await user('show-owner');
    const other = await user('show-other');
    const binder = await binders.createBinder(owner.id, { name: 'Mine' }, [
      { page_number: 1, slot_position: 1, card_id: 'x' },
    ]);
    const foreign = await binders.createBinder(other.id, { name: 'Theirs' }, [
      { page_number: 1, slot_position: 1, card_id: 'x' },
    ]);
    const base = '/api/show/sessions/pockets';
    await request(app)
      .put(base)
      .set(other.auth)
      .send({ name: 'P', budgetCents: 1_000 })
      .expect(200);
    await request(app)
      .put(`${base}/stack/a`)
      .set(other.auth)
      .send({
        game: 'pokemon',
        cardId: 'x',
        cardName: 'Card x',
        condition: 'Near Mint',
        quantity: 1,
        reference: { unitCents: 500, receipt: null, unknownReason: null },
      })
      .expect(200);
    await request(app)
      .put(`${base}/offers/o1`)
      .set(other.auth)
      .send({ itemIds: ['a'], cashCents: 400 })
      .expect(200);
    const preview = (pockets: unknown) =>
      request(app).post(`${base}/offers/o1/preview`).set(other.auth).send({ pockets });
    // Another collector's binder, and a slot that belongs to a different binder.
    expect(
      (await preview({ a: { binderId: binder.id, slotId: binder.slots[0].id } })).body.data.status
    ).toBe('invalid');
    expect(
      (await preview({ a: { binderId: foreign.id, slotId: binder.slots[0].id } })).body.data.status
    ).toBe('invalid');
    expect(
      (await preview({ a: { binderId: foreign.id, slotId: foreign.slots[0].id } })).body.data.status
    ).toBe('ok');
  });
});
