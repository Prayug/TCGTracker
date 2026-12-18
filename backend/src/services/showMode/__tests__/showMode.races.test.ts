import express from 'express';
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import { showModeMigrations } from '../../../db/migrationModules/showMode';
import {
  closeDatabase,
  countingIds,
  createLegacySchema,
  createUser,
  openDatabase,
  runVaultMigrations,
  tableCount,
  tickingClock,
  type TestUser,
} from '../../../routes/portfolio.testHarness';
import { createShowModeRouter } from '../../../routes/showMode';
import { PortfolioService } from '../../portfolioService';
import { WatchlistService } from '../../watchlistService';
import { vaultLedger, watchlistWants } from '../ports';
import { ShowModeService } from '../service';

/**
 * Adversarial cases a reviewer added: decisions arriving at once from one or
 * two devices, undo pressed repeatedly, a late retry after an undo, and seller
 * links past their expiry. Each must leave exactly one purchase or none.
 */

const SESSION = 'races';

interface World {
  db: sqlite3.Database;
  vault: PortfolioService;
  watchlist: WatchlistService;
  boot: () => express.Express;
  alice: TestUser;
  bob: TestUser;
  advance: (ms: number) => void;
}

async function world(): Promise<World> {
  const db = await openDatabase();
  await createLegacySchema(db);
  await runVaultMigrations(db);
  for (const migration of showModeMigrations) await migration.up(db);
  const watchlist = new WatchlistService(db);
  await watchlist.ensureSchema();
  const alice = await createUser(db, 'alice');
  const bob = await createUser(db, 'bob');
  const vault = new PortfolioService(db, {
    now: tickingClock(),
    newId: countingIds('vault'),
    resolveQuote: async () => null,
  });
  let time = Date.parse('2026-12-18T17:00:00.000Z');
  let tokens = 0;
  const boot = () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/show',
      createShowModeRouter(
        new ShowModeService(db, {
          vault,
          ledger: vaultLedger(db),
          wants: watchlistWants(watchlist),
          pockets: { refFor: async () => null },
          now: () => new Date((time += 1000)),
          newToken: () => `race-token-${String((tokens += 1)).padStart(20, '0')}`,
        })
      )
    );
    return app;
  };
  return {
    db,
    vault,
    watchlist,
    boot,
    alice,
    bob,
    advance: (ms) => {
      time += ms;
    },
  };
}

const item = (cardId: string, unitCents: number | null) => ({
  game: 'pokemon',
  cardId,
  cardName: `Card ${cardId}`,
  variant: 'holofoil',
  condition: 'Near Mint',
  quantity: 1,
  reference: {
    unitCents,
    receipt:
      unitCents == null
        ? null
        : { traceRef: `t:${cardId}`, purpose: 'market_mark', line: 'r', day: null, stale: false },
    unknownReason: unitCents == null ? 'No price is known.' : null,
  },
});

/** The brief's table: $300 budget, $60 and $40 references, one unknown, a $90 bundle. */
async function seed(w: World, app: express.Express, user = w.alice) {
  const put = (path: string, body: object) =>
    request(app).put(`/api/show/sessions/${SESSION}${path}`).set(user.auth).send(body).expect(200);
  await put('', { name: 'Saturday', game: 'pokemon', budgetCents: 30_000 });
  await put('/stack/a', item('sixty', 6_000));
  await put('/stack/b', item('forty', 4_000));
  await put('/stack/c', item('mystery', null));
  await put('/offers/o1', { itemIds: ['a', 'b', 'c'], cashCents: 9_000 });
}

const body = (idempotencyKey: string) => ({
  confirm: true,
  idempotencyKey,
  choices: { c: { kind: 'manual', totalCents: 1_000 } },
  acquiredAt: '2026-12-18T17:05:00.000Z',
});

const accept = (app: express.Express, user: TestUser, key: string) =>
  request(app)
    .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
    .set(user.auth)
    .send(body(key));

async function liveShowLots(w: World, user: TestUser) {
  const { lots } = await w.vault.listVaultLots(user.id, { includeDeleted: true });
  return lots.filter((lot) => lot.lotId.startsWith('show-') && lot.deletedAt === null);
}

async function budgetLeft(app: express.Express, user: TestUser): Promise<number> {
  const res = await request(app).get(`/api/show/sessions/${SESSION}`).set(user.auth).expect(200);
  return res.body.data.budget.leftCents;
}

describe('Card Show Mode under concurrent and late requests', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => {
    await closeDatabase(w.db);
  });

  it('records one purchase when the first decision arrives five times at once', async () => {
    const app = w.boot();
    await seed(w, app);
    const apps = [app, w.boot(), w.boot(), app, w.boot()];
    const results = await Promise.all(apps.map((each) => accept(each, w.alice, 'one-key-1234')));
    for (const res of results) {
      expect({ status: res.status, body: res.body }).toMatchObject({
        status: 200,
        body: { data: { status: 'applied' } },
      });
    }
    expect(new Set(results.map((res) => res.body.data.transactionId)).size).toBe(1);
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);
    const costs = (await liveShowLots(w, w.alice)).map((lot) =>
      lot.cost.state === 'known' ? lot.cost.unitCents : null
    );
    expect(costs.sort()).toEqual([1_000, 3_200, 4_800]);
    expect(await budgetLeft(app, w.alice)).toBe(21_000);
  });

  it('lets only one of two devices buy the same offer with different keys', async () => {
    const app = w.boot();
    await seed(w, app);
    const [phone, tablet] = await Promise.all([
      accept(app, w.alice, 'phone-key-1234'),
      accept(w.boot(), w.alice, 'tablet-key-123'),
    ]);
    const statuses = [phone, tablet].map((res) => ({ status: res.status, code: res.body.code }));
    expect(statuses.sort((x, y) => x.status - y.status)).toEqual([
      { status: 200, code: undefined },
      { status: 409, code: 'offer_already_decided' },
    ]);
    const refused = phone.status === 409 ? phone : tablet;
    expect(refused.body.code).toBe('offer_already_decided');
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);
    expect(await liveShowLots(w, w.alice)).toHaveLength(3);
    expect(await budgetLeft(app, w.alice)).toBe(21_000);
  });

  it('undoes once when undo is pressed three times at once, and puts the want back once', async () => {
    const app = w.boot();
    await seed(w, app);
    await w.watchlist.upsert(w.alice.id, {
      id: 'want-forty',
      cardId: 'forty',
      cardName: 'Card forty',
      game: 'pokemon',
      listType: 'wishlist',
    });
    const bought = await accept(app, w.alice, 'undo-key-1234').expect(200);
    expect(await w.watchlist.getForUser(w.alice.id, 'wishlist')).toHaveLength(0);
    const transactionId = bought.body.data.transactionId;
    const undo = (each: express.Express) =>
      request(each).post(`/api/show/transactions/${transactionId}/undo`).set(w.alice.auth);
    const results = await Promise.all([undo(app), undo(w.boot()), undo(w.boot())]);
    for (const res of results) {
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('undone');
    }
    expect(await liveShowLots(w, w.alice)).toHaveLength(0);
    expect(await budgetLeft(app, w.alice)).toBe(30_000);
    const wants = await w.watchlist.getForUser(w.alice.id, 'wishlist');
    expect(wants.map((want) => want.card_id)).toEqual(['forty']);
  });

  it('never buys again when the original request is retried after an undo', async () => {
    const app = w.boot();
    await seed(w, app);
    const bought = await accept(app, w.alice, 'late-key-1234').expect(200);
    await request(app)
      .post(`/api/show/transactions/${bought.body.data.transactionId}/undo`)
      .set(w.alice.auth)
      .expect(200);
    // The outbox on a second device still held the first request.
    const late = await accept(w.boot(), w.alice, 'late-key-1234').expect(200);
    expect(late.body.data).toMatchObject({ status: 'undone', replayed: true });
    const fresh = await accept(app, w.alice, 'other-key-1234');
    expect(fresh.status).toBe(409);
    expect(await liveShowLots(w, w.alice)).toHaveLength(0);
    expect(await budgetLeft(app, w.alice)).toBe(30_000);
    // The decided offer cannot be rewritten into a different purchase either.
    await request(app)
      .put(`/api/show/sessions/${SESSION}/offers/o1`)
      .set(w.alice.auth)
      .send({ itemIds: ['a'], cashCents: 1 })
      .expect(409);
  });

  it('keeps the same ids apart for two collectors buying at once', async () => {
    const app = w.boot();
    await seed(w, app, w.alice);
    await seed(w, app, w.bob);
    const [a, b] = await Promise.all([
      accept(app, w.alice, 'shared-key-123'),
      accept(w.boot(), w.bob, 'shared-key-123'),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.data.transactionId).not.toBe(b.body.data.transactionId);
    // Bob can neither undo Alice's purchase nor see it.
    await request(app)
      .post(`/api/show/transactions/${a.body.data.transactionId}/undo`)
      .set(w.bob.auth)
      .expect(404);
    expect(await liveShowLots(w, w.alice)).toHaveLength(3);
    expect(await liveShowLots(w, w.bob)).toHaveLength(3);
    expect(await budgetLeft(app, w.alice)).toBe(21_000);
    expect(await budgetLeft(app, w.bob)).toBe(21_000);
  });

  it('answers 404 for a seller link once it expires or is revoked, with no private data', async () => {
    const app = w.boot();
    await seed(w, app);
    const share = (ttlMinutes?: number) =>
      request(app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/share`)
        .set(w.alice.auth)
        .send(ttlMinutes ? { ttlMinutes } : {})
        .expect(200);
    const short = (await share(5)).body.data;
    const long = (await share()).body.data;
    const seller = (token: string) => request(app).get(`/api/show/offer/${token}`);
    const live = await seller(short.token).expect(200);
    expect(JSON.stringify(live.body)).not.toMatch(/budget|unitCents|reference|traceRef|lotId/i);
    w.advance(6 * 60_000);
    const expired = await seller(short.token).expect(404);
    await seller(long.token).expect(200);
    await request(app)
      .delete(`/api/show/sessions/${SESSION}/offers/o1/share`)
      .set(w.alice.auth)
      .expect(200);
    const revoked = await seller(long.token).expect(404);
    // Unknown, expired and revoked links answer alike.
    expect(expired.body).toEqual(revoked.body);
    expect((await seller('x'.repeat(43)).expect(404)).body).toEqual(revoked.body);
  });
});
