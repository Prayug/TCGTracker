/**
 * Object-level authorization for every personal resource, through the routes
 * as routes.ts mounts them. Collector A owns each object; collector B knows its
 * id and tries every verb; a guest is refused. A's object must read back
 * unchanged afterwards.
 */
import type express from 'express';
import request from 'supertest';
import { getDb } from '../../db/database';
import { allDbRows, getDbRow, runDb } from '../../utils/dbAsync';
import { bootApp, closeDatabase, createActor, type Actor } from '../testing/appHarness';

jest.mock('../../services/canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../pricing/quoteService', () => ({
  ...jest.requireActual('../../pricing/quoteService'),
  getCardQuote: jest.fn().mockResolvedValue(null),
}));

let app: express.Express;
let alice: Actor;
let bob: Actor;

beforeAll(async () => {
  app = await bootApp();
  alice = await createActor('alice_owner');
  bob = await createActor('bob_other');
}, 600_000);

afterAll(async () => {
  await closeDatabase();
});

const lotInput = (lotId: string) => ({
  lotId,
  game: 'pokemon',
  cardId: 'swsh7-215',
  cardName: 'Umbreon VMAX',
  variant: 'holofoil',
  condition: 'near-mint',
  quantity: 2,
  cost: { state: 'known', unitCents: 90000 },
  acquiredAt: '2026-12-12',
  notes: 'Paid at table 14',
});

let seq = 0;
const mutate = (actor: Actor, ops: unknown[]) =>
  request(app)
    .post('/api/portfolio/vault/mutations')
    .set(actor.auth)
    .send({
      mutations: [
        {
          mutationId: `${actor.username}-m-${++seq}`,
          deviceId: `${actor.username}-device`,
          seq,
          baseVersion: 0,
          ops,
        },
      ],
    });

describe('guests', () => {
  // Every personal route answers 401 without a session, before reading anything.
  const personal: Array<[string, string]> = [
    ['get', '/api/portfolio'],
    ['get', '/api/portfolio/stats'],
    ['get', '/api/portfolio/lots'],
    ['post', '/api/portfolio'],
    ['put', '/api/portfolio/1'],
    ['delete', '/api/portfolio/1'],
    ['post', '/api/portfolio/lots/1/close'],
    ['post', '/api/portfolio/sync'],
    ['get', '/api/portfolio/vault/state'],
    ['get', '/api/portfolio/vault/lots'],
    ['post', '/api/portfolio/vault/mutations'],
    ['get', '/api/portfolio/vault/stats'],
    ['get', '/api/portfolio/vault/recovery'],
    ['get', '/api/portfolio/vault/export'],
    ['get', '/api/portfolio/vault/history'],
    ['get', '/api/alerts'],
    ['post', '/api/alerts'],
    ['get', '/api/alerts/inbox'],
    ['post', '/api/alerts/inbox/read'],
    ['get', '/api/alerts/preferences'],
    ['put', '/api/alerts/preferences'],
    ['get', '/api/alerts/deliveries'],
    ['patch', '/api/alerts/1'],
    ['delete', '/api/alerts/1'],
    ['put', '/api/alerts/1/toggle'],
    ['get', '/api/watchlists'],
    ['post', '/api/watchlists'],
    ['post', '/api/watchlists/sync'],
    ['delete', '/api/watchlists/swsh7-215'],
    ['get', '/api/binders'],
    ['post', '/api/binders'],
    ['get', '/api/binders/1'],
    ['put', '/api/binders/1'],
    ['delete', '/api/binders/1'],
    ['post', '/api/binders/1/commit/vault'],
    ['post', '/api/binders/1/commit/wishlist'],
    ['put', '/api/binders/1/slots/1'],
    ['get', '/api/binders/albums'],
    ['post', '/api/binders/albums'],
    ['get', '/api/binders/albums/1'],
    ['patch', '/api/binders/albums/1'],
    ['post', '/api/binders/albums/1/share'],
    ['delete', '/api/binders/albums/1/share'],
    ['get', '/api/binders/plans'],
    ['get', '/api/binders/plans/1'],
    ['post', '/api/binders/plans'],
    ['get', '/api/binders/next-pocket'],
    ['get', '/api/trades'],
    ['post', '/api/trades'],
    ['delete', '/api/trades/abc'],
    ['get', '/api/journal/entries'],
    ['post', '/api/journal/entries'],
    ['get', '/api/journal/entries/1'],
    ['delete', '/api/journal/entries/1'],
    ['get', '/api/journal/entries/1/receipt'],
    ['get', '/api/show/sessions'],
    ['put', '/api/show/sessions/s1'],
    ['get', '/api/show/sessions/s1'],
    ['post', '/api/show/sessions/s1/close'],
    ['get', '/api/show/sessions/s1/summary'],
    ['put', '/api/show/sessions/s1/stack/i1'],
    ['delete', '/api/show/sessions/s1/stack/i1'],
    ['put', '/api/show/sessions/s1/offers/o1'],
    ['post', '/api/show/sessions/s1/offers/o1/share'],
    ['delete', '/api/show/sessions/s1/offers/o1/share'],
    ['post', '/api/show/sessions/s1/offers/o1/accept'],
    ['post', '/api/show/transactions/t1/undo'],
    ['get', '/api/deals/saved'],
    ['post', '/api/deals/l1/save'],
    ['delete', '/api/deals/l1/save'],
    ['post', '/api/deals/l1/dismiss'],
    ['post', '/api/deals/l1/feedback'],
    ['post', '/api/replay/freeze'],
    ['put', '/api/auth/update'],
    ['post', '/api/auth/change-password'],
  ];

  it.each(personal)('%s %s needs a signed-in account', async (method, path) => {
    const res = await (request(app) as any)[method](path).send({});
    expect(res.status).toBe(401);
  });

  it('refuses a token signed with another secret and a token without a signature', async () => {
    const jwt = await import('jsonwebtoken');
    const forged = jwt.sign(
      { id: alice.id, email: alice.email, username: alice.username },
      'x'.repeat(40)
    );
    const unsigned = jwt.sign({ id: alice.id, email: alice.email, username: alice.username }, '', {
      algorithm: 'none',
    } as never);
    for (const token of [forged, unsigned]) {
      const res = await request(app)
        .get('/api/portfolio/vault/lots')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    }
  });
});

describe('vault lots', () => {
  it('B cannot read, change, sell, link or delete A’s lot, and a lot id B reuses stays B’s own', async () => {
    await mutate(alice, [{ type: 'lot.create', lot: lotInput('shared-lot-id') }]).expect(200);
    const before = await request(app).get('/api/portfolio/vault/lots').set(alice.auth).expect(200);
    const aliceLot = JSON.stringify(before.body);

    const bobList = await request(app).get('/api/portfolio/vault/lots').set(bob.auth).expect(200);
    expect(JSON.stringify(bobList.body)).not.toContain('shared-lot-id');
    const bobExport = await request(app)
      .get('/api/portfolio/vault/export')
      .set(bob.auth)
      .expect(200);
    expect(JSON.stringify(bobExport.body)).not.toContain('shared-lot-id');
    expect(JSON.stringify(bobExport.body)).not.toContain('table 14');

    const attempts = [
      { type: 'lot.update', lotId: 'shared-lot-id', patch: { quantity: 9 } },
      { type: 'lot.delete', lotId: 'shared-lot-id', game: 'pokemon' },
      {
        type: 'lot.sell',
        lotId: 'shared-lot-id',
        sale: { quantity: 1, proceedsCents: 1, soldAt: '2026-12-13' },
      },
      {
        type: 'link.put',
        lotId: 'shared-lot-id',
        link: { kind: 'binder_pocket', ref: 'binder:1/slot:1' },
      },
      { type: 'lot.restore', lotId: 'shared-lot-id' },
    ];
    for (const op of attempts) {
      const res = await mutate(bob, [op]);
      if (res.status === 200) {
        for (const result of res.body.data?.results ?? res.body.results ?? []) {
          expect(result.status).not.toBe('applied');
        }
      } else {
        expect(res.status).toBe(400);
      }
    }

    // B creating a lot with the same client id gets B's own row; A's is untouched.
    await mutate(bob, [
      { type: 'lot.create', lot: { ...lotInput('shared-lot-id'), quantity: 7, notes: 'bob' } },
    ]).expect(200);
    const after = await request(app).get('/api/portfolio/vault/lots').set(alice.auth).expect(200);
    expect(JSON.stringify(after.body)).toBe(aliceLot);
    const bobAfter = await request(app).get('/api/portfolio/vault/lots').set(bob.auth).expect(200);
    expect(JSON.stringify(bobAfter.body)).not.toContain('table 14');
  });

  it('B’s stats and history count only B’s copies', async () => {
    const stats = await request(app)
      .get('/api/portfolio/vault/stats?game=pokemon')
      .set(bob.auth)
      .expect(200);
    const aliceStats = await request(app)
      .get('/api/portfolio/vault/stats?game=pokemon')
      .set(alice.auth)
      .expect(200);
    expect(JSON.stringify(stats.body)).not.toBe(JSON.stringify(aliceStats.body));
    const history = await request(app)
      .get('/api/portfolio/vault/history?game=pokemon')
      .set(bob.auth);
    expect([200, 503]).toContain(history.status);
  });
});

describe('legacy collection items', () => {
  it('B cannot change, close or delete A’s item by its row id', async () => {
    const created = await request(app).post('/api/portfolio').set(alice.auth).send({
      cardId: 'base1-4',
      cardName: 'Charizard',
      quantity: 1,
      purchasePrice: 300,
      notes: 'alice note',
    });
    expect([200, 201]).toContain(created.status);
    const list = await request(app).get('/api/portfolio').set(alice.auth).expect(200);
    const items: Array<{ id: number; cardId?: string; card_id?: string }> =
      list.body.data?.collection ?? [];
    const item = (Array.isArray(items) ? items : []).find(
      (row) => (row.cardId ?? row.card_id) === 'base1-4'
    );
    expect(item).toBeDefined();
    const id = item!.id;
    const snapshot = JSON.stringify(list.body);

    const put = await request(app)
      .put(`/api/portfolio/${id}`)
      .set(bob.auth)
      .send({ quantity: 99, notes: 'bob' });
    expect(put.status).toBe(404);
    const del = await request(app).delete(`/api/portfolio/${id}`).set(bob.auth);
    expect(del.status).toBe(404);
    const close = await request(app)
      .post(`/api/portfolio/lots/${id}/close`)
      .set(bob.auth)
      .send({ salePrice: 1, quantity: 1 });
    expect([400, 404]).toContain(close.status);

    const bobList = await request(app).get('/api/portfolio').set(bob.auth).expect(200);
    expect(JSON.stringify(bobList.body)).not.toContain('alice note');
    const again = await request(app).get('/api/portfolio').set(alice.auth).expect(200);
    expect(JSON.stringify(again.body)).toBe(snapshot);
  });
});

describe('alerts', () => {
  it('B cannot list, edit, pause, delete or mark read A’s alert', async () => {
    const created = await request(app)
      .post('/api/alerts')
      .set(alice.auth)
      .send({ cardId: 'swsh7-215', cardName: 'Umbreon VMAX', kind: 'below', targetPrice: 900 })
      .expect(201);
    const alertId = created.body.alert.id;
    await runDb(
      getDb(),
      `INSERT INTO alert_events (alert_id, user_id, kind, created_at) VALUES (?, ?, 'crossed', datetime('now'))`,
      [alertId, alice.id]
    ).catch(() => undefined);
    const event = await getDbRow<{ id: number }>(
      getDb(),
      'SELECT id FROM alert_events WHERE user_id = ?',
      [alice.id]
    );

    const bobList = await request(app).get('/api/alerts').set(bob.auth).expect(200);
    expect(bobList.body.alerts).toEqual([]);
    await request(app)
      .patch(`/api/alerts/${alertId}`)
      .set(bob.auth)
      .send({ targetPrice: 1 })
      .expect(404);
    await request(app)
      .put(`/api/alerts/${alertId}/toggle`)
      .set(bob.auth)
      .send({ isActive: false })
      .expect(404);
    await request(app).delete(`/api/alerts/${alertId}`).set(bob.auth).expect(404);
    if (event) {
      const read = await request(app)
        .post('/api/alerts/inbox/read')
        .set(bob.auth)
        .send({ eventId: event.id })
        .expect(200);
      expect(read.body.marked).toBe(0);
    }

    const mine = await request(app).get('/api/alerts').set(alice.auth).expect(200);
    expect(mine.body.alerts).toHaveLength(1);
    expect(mine.body.alerts[0].isActive ?? mine.body.alerts[0].is_active).toBeTruthy();
  });
});

describe('wishlists', () => {
  it('B’s list and delete never touch A’s want', async () => {
    await request(app)
      .post('/api/watchlists')
      .set(alice.auth)
      .send({
        id: 'want-1',
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        listType: 'wishlist',
        notes: 'alice want',
      })
      .expect(201);
    const bobList = await request(app).get('/api/watchlists').set(bob.auth).expect(200);
    expect(JSON.stringify(bobList.body)).not.toContain('alice want');
    await request(app).delete('/api/watchlists/swsh7-215?listType=wishlist').set(bob.auth);
    await request(app)
      .post('/api/watchlists/sync')
      .set(bob.auth)
      .send({ items: [], wipeListTypes: ['wishlist', 'tracked'] });
    const mine = await request(app)
      .get('/api/watchlists?listType=wishlist')
      .set(alice.auth)
      .expect(200);
    expect(JSON.stringify(mine.body)).toContain('alice want');
  });
});

describe('binders, albums and plans', () => {
  it('B cannot read, rename, delete, commit, edit pockets of or share A’s binder', async () => {
    const created = await request(app)
      .post('/api/binders')
      .set(alice.auth)
      .send({
        name: 'Alice eeveelutions',
        pages: 1,
        slotsPerPage: 9,
        slots: [{ pageNumber: 1, slotPosition: 0, cardId: 'swsh7-215' }],
      })
      .expect(201);
    const binderId = created.body.binder.id;
    const slot = await getDbRow<{ id: number }>(
      getDb(),
      'SELECT id FROM binder_slots WHERE binder_id = ?',
      [binderId]
    );

    await request(app).get(`/api/binders/${binderId}`).set(bob.auth).expect(404);
    const bobList = await request(app).get('/api/binders').set(bob.auth).expect(200);
    expect(JSON.stringify(bobList.body)).not.toContain('Alice eeveelutions');
    const rename = await request(app)
      .put(`/api/binders/${binderId}`)
      .set(bob.auth)
      .send({ name: 'taken' });
    expect(rename.status).toBe(404);
    await request(app).delete(`/api/binders/${binderId}`).set(bob.auth);
    const commit = await request(app).post(`/api/binders/${binderId}/commit/vault`).set(bob.auth);
    expect(commit.status).not.toBe(200);
    const wish = await request(app).post(`/api/binders/${binderId}/commit/wishlist`).set(bob.auth);
    expect(wish.status).not.toBe(200);
    if (slot) {
      const edit = await request(app)
        .put(`/api/binders/${binderId}/slots/${slot.id}`)
        .set(bob.auth)
        .send({ cardId: 'base1-4', notes: 'bob' });
      expect(edit.status).not.toBe(200);
    }
    for (const [method, path] of [
      ['get', `/api/binders/albums/${binderId}`],
      ['patch', `/api/binders/albums/${binderId}`],
      ['post', `/api/binders/albums/${binderId}/share`],
      ['delete', `/api/binders/albums/${binderId}/share`],
      ['post', `/api/binders/albums/${binderId}/clear`],
    ] as const) {
      const res = await (request(app) as any)[method](path).set(bob.auth).send({ name: 'taken' });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }

    const mine = await request(app).get(`/api/binders/${binderId}`).set(alice.auth).expect(200);
    expect(mine.body.binder.name).toBe('Alice eeveelutions');
    const pocket = await getDbRow<{ card_id: string | null; notes: string | null }>(
      getDb(),
      'SELECT card_id, notes FROM binder_slots WHERE id = ?',
      [slot?.id ?? -1]
    );
    if (slot) expect(pocket).toEqual(expect.objectContaining({ card_id: 'swsh7-215' }));
    const share = await getDbRow<{ share_token: string | null }>(
      getDb(),
      'SELECT share_token FROM binders WHERE id = ?',
      [binderId]
    );
    expect(share?.share_token ?? null).toBeNull();
  });

  it('B cannot open A’s saved plan', async () => {
    const now = new Date().toISOString();
    const { lastID } = await runDb(
      getDb(),
      `INSERT INTO binder_plans (user_id, name, game, schema_version, constraints_json, pockets_json,
         subtotals_json, basis_purpose, basis_label, priced_day, priced_at, policy_version,
         purchase_cents, owned_value_cents, page_value_cents, created_at)
       VALUES (?, 'Alice plan', 'pokemon', 1, '{}', '[]', '{}', 'collect', 'market', '2026-12-18', ?, 'p1', 0, 0, 0, ?)`,
      [alice.id, now, now]
    );
    await request(app).get(`/api/binders/plans/${lastID}`).set(bob.auth).expect(404);
    const plans = await request(app).get('/api/binders/plans').set(bob.auth).expect(200);
    expect(JSON.stringify(plans.body)).not.toContain('Alice plan');
  });
});

describe('trades', () => {
  const trade = {
    title: 'Alice swap',
    game: 'pokemon',
    payload: { v: 1, g: 'pokemon', t: 'Alice swap', a: [], b: [], ca: 0, cb: 0 },
    giveTotal: 10,
    getTotal: 12,
  };

  it('B cannot list, overwrite or delete A’s trade; reusing its id gives B a trade of B’s own', async () => {
    const created = await request(app).post('/api/trades').set(alice.auth).send(trade).expect(201);
    const id = created.body.data.trade.id;

    const bobList = await request(app).get('/api/trades').set(bob.auth).expect(200);
    expect(bobList.body.data.trades).toEqual([]);
    await request(app).delete(`/api/trades/${id}`).set(bob.auth).expect(404);

    const overwrite = await request(app)
      .post('/api/trades')
      .set(bob.auth)
      .send({ ...trade, id, title: 'Bob took it', giveTotal: 999 });
    expect(overwrite.status).toBe(201);
    expect(overwrite.body.data.trade.id).not.toBe(id);
    expect(JSON.stringify(overwrite.body)).not.toMatch(/SQLITE|constraint/i);

    const row = await getDbRow<{ user_id: number; title: string; give_total: number }>(
      getDb(),
      'SELECT user_id, title, give_total FROM trades WHERE id = ?',
      [id]
    );
    expect(row).toEqual({ user_id: alice.id, title: 'Alice swap', give_total: 10 });
    const mine = await request(app).get('/api/trades').set(alice.auth).expect(200);
    expect(mine.body.data.trades.map((t: { id: string }) => t.id)).toEqual([id]);
  });
});

describe('decision journal', () => {
  it('B cannot read, list, delete or download the receipt of A’s entry', async () => {
    const { lastID } = await runDb(
      getDb(),
      `INSERT INTO journal_entries (user_id, created_at, action, game, card_id, reason, paid_cents,
         horizon_days, frozen_record_id, decided_on)
       VALUES (?, ?, 'bought', 'pokemon', 'swsh7-215', 'alice private reason', 90000, 30, 'rec-x', '2026-12-18')`,
      [alice.id, new Date().toISOString()]
    );
    await request(app).get(`/api/journal/entries/${lastID}`).set(bob.auth).expect(404);
    await request(app).get(`/api/journal/entries/${lastID}/receipt`).set(bob.auth).expect(404);
    await request(app).delete(`/api/journal/entries/${lastID}`).set(bob.auth).expect(404);
    const list = await request(app).get('/api/journal/entries').set(bob.auth).expect(200);
    expect(JSON.stringify(list.body)).not.toContain('alice private reason');
    const still = await getDbRow<{ id: number }>(
      getDb(),
      'SELECT id FROM journal_entries WHERE id = ?',
      [lastID]
    );
    expect(still?.id).toBe(lastID);
  });
});

describe('card show sessions and offers', () => {
  it('B cannot read, edit, close, share or accept in A’s session, even with the same device ids', async () => {
    await request(app)
      .put('/api/show/sessions/show-1')
      .set(alice.auth)
      .send({ name: 'Alice show', budgetCents: 30000 })
      .expect(200);
    await request(app)
      .put('/api/show/sessions/show-1/offers/offer-1')
      .set(alice.auth)
      .send({ cashCents: 9000, tradeCreditCents: 0, itemIds: [] });

    await request(app)
      .get('/api/show/sessions/show-1/summary')
      .set(bob.auth)
      .expect((res) => {
        expect(res.status).toBeGreaterThanOrEqual(400);
      });
    const read = await request(app).get('/api/show/sessions/show-1').set(bob.auth);
    expect(read.status).toBe(404);
    const share = await request(app)
      .post('/api/show/sessions/show-1/offers/offer-1/share')
      .set(bob.auth)
      .send({});
    expect(share.status).toBe(404);
    const revoke = await request(app)
      .delete('/api/show/sessions/show-1/offers/offer-1/share')
      .set(bob.auth);
    expect(revoke.status === 404 || revoke.body.data?.revoked === 0).toBe(true);
    const close = await request(app).post('/api/show/sessions/show-1/close').set(bob.auth);
    expect(close.status).toBe(404);
    const accept = await request(app)
      .post('/api/show/sessions/show-1/offers/offer-1/accept')
      .set(bob.auth)
      .send({ confirm: true, idempotencyKey: 'bob-accept-1' });
    expect(accept.status).toBeGreaterThanOrEqual(400);

    const list = await request(app).get('/api/show/sessions').set(bob.auth).expect(200);
    expect(JSON.stringify(list.body)).not.toContain('Alice show');
    const mine = await request(app).get('/api/show/sessions/show-1').set(alice.auth).expect(200);
    expect(JSON.stringify(mine.body)).toContain('Alice show');
    const rows = await allDbRows<{ user_id: number }>(
      getDb(),
      `SELECT user_id FROM show_sessions WHERE session_id = 'show-1'`
    );
    expect(rows.map((r) => r.user_id)).toEqual([alice.id]);
  });
});

describe('grading results', () => {
  it('B and guests cannot open A’s estimate; B’s history lists none of A’s', async () => {
    const id = '11111111-2222-4333-8444-555555555555';
    await runDb(
      getDb(),
      `INSERT INTO grading_reports (id, user_id, card_id, card_name, game, grade_status, axes, engine_output, created_at)
       VALUES (?, ?, 'swsh7-215', 'Umbreon VMAX', 'pokemon', 'withheld', '{}', '{}', ?)`,
      [id, alice.id, new Date().toISOString()]
    );
    const guest = await request(app).get(`/api/grading/reports/${id}`);
    expect(guest.status).toBe(404);
    const other = await request(app).get(`/api/grading/reports/${id}`).set(bob.auth);
    expect(other.status).toBe(404);
    const review = await request(app)
      .post(`/api/grading/reports/${id}/reviews`)
      .set(bob.auth)
      .send({ kind: 'confirm' });
    expect(review.status).toBeGreaterThanOrEqual(400);
    const history = await request(app).get('/api/grading/history').set(bob.auth).expect(200);
    expect(history.body.data.history).toEqual([]);
    const guestHistory = await request(app).get('/api/grading/history').expect(200);
    expect(guestHistory.body.data.history).toEqual([]);
  });
});

describe('saved deals', () => {
  it('B’s saved list and unsave never reach A’s saved listing', async () => {
    const saved = await request(app).post('/api/deals/listing-1/save').set(alice.auth).send({
      game: 'pokemon',
      cardId: 'swsh7-215',
      uniqueIdentifier: 'swsh7-215-holofoil',
      listingUrl: 'https://www.ebay.com/itm/1',
      listingPrice: 800,
      shippingPrice: 5,
      marketPriceSnapshot: 1000,
      discountPercentSnapshot: 20,
      matchConfidence: 0.9,
    });
    expect(saved.status).toBe(201);
    const bobList = await request(app).get('/api/deals/saved').set(bob.auth).expect(200);
    expect(bobList.body.data.deals).toEqual([]);
    await request(app).delete('/api/deals/listing-1/save').set(bob.auth).expect(404);
    const mine = await request(app).get('/api/deals/saved').set(alice.auth).expect(200);
    expect(mine.body.data.deals).toHaveLength(1);
  });
});

describe('boundaries on routes that store or export text', () => {
  it('exports price history as CSV with upstream names that cannot run as formulas', async () => {
    await runDb(
      getDb(),
      `INSERT INTO price_history (uniqueIdentifier, date, source, productId, price, productName, groupName)
       VALUES ('sec-csv-1', '2026-12-17', 'tcgcsv', 990001, 12.5, '=HYPERLINK("http://example.test","Umbreon")', '-1+cmd|x')`
    );
    const res = await request(app).get('/api/prices/export/990001?format=csv').expect(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toContain(`"'=HYPERLINK(""http://example.test"",""Umbreon"")"`);
    expect(res.text).toContain("'-1+cmd|x");
    expect(res.text).toContain('12.5');
  });

  it('caps what a public trade link can carry', async () => {
    const line = { i: 'swsh7-215', n: 'Umbreon VMAX', s: 'Evolving Skies', q: 1, p: 10 };
    const send = (payload: Record<string, unknown>) =>
      request(app)
        .post('/api/trades')
        .set(alice.auth)
        .send({
          game: 'pokemon',
          payload: { v: 1, g: 'pokemon', a: [], b: [], ca: 0, cb: 0, ...payload },
          giveTotal: 0,
          getTotal: 0,
        });
    await send({ a: Array.from({ length: 41 }, () => line) }).expect(400);
    await send({ a: [{ ...line, n: 'x'.repeat(301) }] }).expect(400);
    await send({ a: [{ ...line, img: `data:image/png;base64,${'A'.repeat(5000)}` }] }).expect(400);
    await send({ a: [line] }).expect(201);
  });
});

describe('caching of signed-in answers', () => {
  it('marks a personal answer private and not to be stored', async () => {
    const res = await request(app).get('/api/portfolio/vault/lots').set(alice.auth).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
  });
});
