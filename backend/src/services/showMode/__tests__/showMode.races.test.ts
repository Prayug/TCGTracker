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
async function seed(w: World, app: express.Express, user = w.alice, budgetCents = 30_000) {
  const put = (path: string, body: object) =>
    request(app).put(`/api/show/sessions/${SESSION}${path}`).set(user.auth).send(body).expect(200);
  await put('', { name: 'Saturday', game: 'pokemon', budgetCents });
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

/**
 * Run `before` once, just before the first call of the service's plan step (a private
 * method), so a test can change the world between a request's first reads and its plan.
 */
function beforeFirstPlan(before: () => Promise<void>): {
  restore: () => void;
  ran: () => boolean;
  /** What the held plan call itself returned. */
  result: () => unknown;
} {
  const service = ShowModeService.prototype as unknown as {
    plan(...args: unknown[]): Promise<unknown>;
  };
  const plan = service.plan;
  let ran = false;
  let held: unknown;
  const spy = jest.spyOn(service, 'plan').mockImplementation(async function (
    this: unknown,
    ...args: unknown[]
  ) {
    const isHeld = !ran;
    if (isHeld) {
      ran = true;
      await before();
    }
    const result = await plan.apply(this, args);
    if (isHeld) held = result;
    return result;
  });
  return { restore: () => spy.mockRestore(), ran: () => ran, result: () => held };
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
    // The tests restore their own spies; this also covers one that timed out.
    jest.restoreAllMocks();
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

  it('replays the decision when its twin records it between the key and offer checks', async () => {
    const app = w.boot();
    await seed(w, app);
    // Hold the first request right after it finds nothing under its key, until a
    // second request with the same key has recorded the purchase. The first then
    // finds the offer taken, by its own key.
    const service = ShowModeService.prototype as unknown as {
      transactionByKey(userId: number, key: string): Promise<unknown>;
    };
    const lookUp = service.transactionByKey;
    let held = false;
    let twin: request.Response | undefined;
    const spy = jest.spyOn(service, 'transactionByKey').mockImplementation(async function (
      this: unknown,
      userId: number,
      key: string
    ) {
      const found = await lookUp.call(this, userId, key);
      if (!found && !held) {
        held = true;
        twin = await accept(w.boot(), w.alice, 'one-key-1234');
      }
      return found;
    });
    try {
      const first = await accept(app, w.alice, 'one-key-1234');
      expect(held).toBe(true);
      for (const res of [twin, first]) {
        expect({ status: res?.status, body: res?.body }).toMatchObject({
          status: 200,
          body: { data: { status: 'applied' } },
        });
      }
      expect(first.body.data).toMatchObject({
        transactionId: twin?.body.data.transactionId,
        replayed: true,
      });
    } finally {
      spy.mockRestore();
    }
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);
    expect(await liveShowLots(w, w.alice)).toHaveLength(3);
    expect(await budgetLeft(app, w.alice)).toBe(21_000);
  });

  it("replays the decision when its twin's purchase is what makes its own plan refuse", async () => {
    const app = w.boot();
    await seed(w, app, w.alice, 15_000);
    // A second request with the same key records the $90 purchase just before the first
    // plans it. That leaves $60 of the $150 budget, so the first request's plan refuses
    // as over budget, but the purchase it finds under its key is its own.
    let twin: request.Response | undefined;
    const hold = beforeFirstPlan(async () => {
      twin = await accept(w.boot(), w.alice, 'one-key-1234');
    });
    try {
      const first = await accept(app, w.alice, 'one-key-1234');
      expect(hold.ran()).toBe(true);
      expect(hold.result()).toMatchObject({ plan: null, preview: { status: 'over-budget' } });
      for (const res of [twin, first]) {
        expect({ status: res?.status, body: res?.body }).toMatchObject({
          status: 200,
          body: { data: { status: 'applied' } },
        });
      }
      expect(first.body.data).toMatchObject({
        transactionId: twin?.body.data.transactionId,
        replayed: true,
      });
    } finally {
      hold.restore();
    }
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);
    expect(await liveShowLots(w, w.alice)).toHaveLength(3);
    expect(await budgetLeft(app, w.alice)).toBe(6_000);
  });

  it('records the cash and the lots from one read of an offer edited during the purchase', async () => {
    const app = w.boot();
    await seed(w, app);
    // The offer is cut to one card for $20 after the purchase has read it and before it
    // plans the lots. The purchase records the quote it read, $90 for three cards, so
    // the budget and the vault's cost basis agree.
    const hold = beforeFirstPlan(async () => {
      await request(app)
        .put(`/api/show/sessions/${SESSION}/offers/o1`)
        .set(w.alice.auth)
        .send({ itemIds: ['a'], cashCents: 2_000 })
        .expect(200);
    });
    let bought: request.Response;
    try {
      bought = await accept(app, w.alice, 'edit-key-1234');
    } finally {
      hold.restore();
    }
    expect(hold.ran()).toBe(true);
    expect({ status: bought.status, body: bought.body }).toMatchObject({
      status: 200,
      body: { data: { status: 'applied', cashCents: 9_000 } },
    });
    const lots = await liveShowLots(w, w.alice);
    const lotCents = lots.map((lot) =>
      lot.cost.state === 'known' ? lot.cost.unitCents * lot.quantity : null
    );
    expect(lotCents.sort()).toEqual([1_000, 3_200, 4_800]);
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
