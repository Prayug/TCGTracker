import express from 'express';
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import { show } from '@tcgtracker/shared';
import type { VaultLot } from '@tcgtracker/shared';
import { showModeMigrations } from '../../../db/migrationModules/showMode';
import {
  allDbRows,
  closeDatabase,
  countingIds,
  createLegacySchema,
  createUser,
  openDatabase,
  runDb,
  runVaultMigrations,
  tableCount,
  tickingClock,
  type TestUser,
} from '../../../routes/portfolio.testHarness';
import { createShowModeRouter } from '../../../routes/showMode';
import { PortfolioService } from '../../portfolioService';
import { WatchlistService } from '../../watchlistService';
import { vaultLedger, watchlistWants, type PocketsPort } from '../ports';
import { ShowModeService } from '../service';

const SESSION = 'saturday-show';

interface World {
  db: sqlite3.Database;
  vault: PortfolioService;
  watchlist: WatchlistService;
  /** A fresh service and app over the same database: what a server restart or a reload sees. */
  boot: () => express.Express;
  service: () => ShowModeService;
  app: express.Express;
  alice: TestUser;
  bob: TestUser;
  clock: { now: () => Date; advance: (ms: number) => void };
}

function movableClock(start = '2026-12-18T17:00:00.000Z') {
  let time = Date.parse(start);
  return {
    now: () => {
      time += 1000;
      return new Date(time);
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

async function world(): Promise<World> {
  const db = await openDatabase();
  await createLegacySchema(db);
  await runVaultMigrations(db);
  for (const migration of showModeMigrations) await migration.up(db);
  // Running a migration twice must change nothing.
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
  const clock = movableClock();
  let tokens = 0;
  // Alice owns binder 7. Nobody else does.
  const pockets: PocketsPort = {
    refFor: async (userId, binderId, slotId) =>
      userId === alice.id && binderId === 7 ? `binder:${binderId}/slot:${slotId}` : null,
  };
  const service = () =>
    new ShowModeService(db, {
      vault,
      ledger: vaultLedger(db),
      wants: watchlistWants(watchlist),
      pockets,
      now: clock.now,
      newToken: () => `seller-token-${String((tokens += 1)).padStart(20, '0')}`,
    });
  const boot = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/show', createShowModeRouter(service()));
    return app;
  };
  return { db, vault, watchlist, boot, service, app: boot(), alice, bob, clock };
}

function stackItem(cardId: string, unitCents: number | null, extra: Record<string, unknown> = {}) {
  return {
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
          : {
              traceRef: `trace:${cardId}`,
              purpose: 'market_mark',
              line: `receipt for ${cardId}`,
              day: '2026-12-17',
              stale: false,
            },
      unknownReason: unitCents == null ? 'No price is known.' : null,
    },
    card: { setName: 'Base', number: '4', imageUrl: 'https://images.example.test/card.png' },
    ...extra,
  };
}

/** The story's table: a $300 budget, $60 and $40 references, one unknown, a $90 bundle. */
async function seedStory(w: World, user = w.alice, sessionId = SESSION) {
  const api = () => request(w.app);
  await api()
    .put(`/api/show/sessions/${sessionId}`)
    .set(user.auth)
    .send({ name: 'Saturday show', game: 'pokemon', budgetCents: 30_000 })
    .expect(200);
  await api()
    .put(`/api/show/sessions/${sessionId}/stack/a`)
    .set(user.auth)
    .send(stackItem('sixty', 6_000))
    .expect(200);
  await api()
    .put(`/api/show/sessions/${sessionId}/stack/b`)
    .set(user.auth)
    .send(stackItem('forty', 4_000))
    .expect(200);
  await api()
    .put(`/api/show/sessions/${sessionId}/stack/c`)
    .set(user.auth)
    .send(stackItem('mystery', null))
    .expect(200);
  await api()
    .put(`/api/show/sessions/${sessionId}/offers/o1`)
    .set(user.auth)
    .send({ itemIds: ['a', 'b', 'c'], cashCents: 9_000, note: 'He started at 120' })
    .expect(200);
}

const acceptBody: show.ShowAcceptRequest = {
  confirm: true,
  idempotencyKey: 'accept-o1-device-1',
  choices: { c: { kind: 'manual', totalCents: 1_000 } },
  pockets: { a: { binderId: 7, slotId: 40 } },
  acquiredAt: '2026-12-18T17:05:00.000Z',
};

async function lots(w: World, user: TestUser): Promise<VaultLot[]> {
  return (await w.vault.listVaultLots(user.id, { includeDeleted: true })).lots;
}

const openLots = (all: VaultLot[]) =>
  all.filter((lot) => lot.deletedAt === null && lot.quantity > 0);

describe('Card Show Mode acceptance story', () => {
  let w: World;
  beforeEach(async () => {
    w = await world();
  });
  afterEach(async () => {
    await closeDatabase(w.db);
  });

  it('a saved offer is a quote: it buys nothing and spends nothing', async () => {
    await seedStory(w);
    const state = (
      await request(w.app).get(`/api/show/sessions/${SESSION}`).set(w.alice.auth).expect(200)
    ).body.data;
    expect(state.budget).toEqual({
      budgetCents: 30_000,
      spentCents: 0,
      leftCents: 30_000,
      overCents: 0,
    });
    expect(state.offers).toHaveLength(1);
    expect(state.offers[0]).toMatchObject({
      status: 'draft',
      totalCents: 9_000,
      transactionId: null,
    });
    expect(await lots(w, w.alice)).toHaveLength(0);

    // Accepting without an explicit confirmation records nothing.
    const unconfirmed = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send({ ...acceptBody, confirm: undefined });
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.body.code).toBe('confirmation_required');
    for (const confirm of ['true', 1, false]) {
      const res = await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
        .set(w.alice.auth)
        .send({ ...acceptBody, confirm });
      expect(res.body.code).toBe('confirmation_required');
    }
    expect(await tableCount(w.db, 'show_transactions')).toBe(0);
    expect(await lots(w, w.alice)).toHaveLength(0);
  });

  it('refuses to allocate until the unknown card has an explicit choice', async () => {
    await seedStory(w);
    const preview = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/preview`)
        .set(w.alice.auth)
        .send({})
        .expect(200)
    ).body.data;
    expect(preview.status).toBe('needs-choice');
    expect(preview.allocation.missingItemIds).toEqual(['c']);
    expect(preview.lots).toEqual([]);

    const refused = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send({ ...acceptBody, choices: undefined });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('not_ready');
    expect(refused.body.preview.status).toBe('needs-choice');
    expect(await tableCount(w.db, 'show_transactions')).toBe(0);
    expect(await lots(w, w.alice)).toHaveLength(0);
  });

  it('previews the exact inventory changes without recording them', async () => {
    await seedStory(w);
    const preview = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/preview`)
        .set(w.alice.auth)
        .send({ choices: acceptBody.choices, pockets: acceptBody.pockets })
        .expect(200)
    ).body.data;
    expect(preview.status).toBe('ok');
    expect(
      preview.lots.map((lot: show.ShowPlannedLot) => [lot.cardId, lot.quantity, lot.unitCents])
    ).toEqual([
      ['sixty', 1, 4_800],
      ['forty', 1, 3_200],
      ['mystery', 1, 1_000],
    ]);
    expect(preview.lots[0].pocketRef).toBe('binder:7/slot:40');
    expect(preview.budget).toMatchObject({ leftCents: 30_000, afterCents: 21_000, overCents: 0 });
    expect(await tableCount(w.db, 'show_transactions')).toBe(0);
    expect(await lots(w, w.alice)).toHaveLength(0);
  });

  it('disconnect, reload, reconnect twice, sync and undo: everything reconciles', async () => {
    await seedStory(w);
    await w.watchlist.upsert(w.alice.id, {
      id: 'want-forty',
      cardId: 'forty',
      cardName: 'Card forty',
      game: 'pokemon',
      listType: 'wishlist',
      priority: 'high',
      targetPrice: 35,
      card: { id: 'forty', name: 'Card forty' },
    });
    const wantBefore = (await w.watchlist.getForUser(w.alice.id, 'wishlist'))[0];
    const send = (app: express.Express) =>
      request(app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
        .set(w.alice.auth)
        .send(acceptBody);

    // The first send went out as the connection dropped; the device never saw the answer.
    const first = await send(w.app);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ status: 'applied', replayed: false, cashCents: 9_000 });
    const transactionId: string = first.body.data.transactionId;

    // Reload (a new process over the same data), then two reconnects that each retry, one of them twice at once.
    const reloaded = w.boot();
    const retry = await send(reloaded);
    const [again, concurrent] = await Promise.all([send(reloaded), send(w.boot())]);
    for (const res of [retry, again, concurrent]) {
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ transactionId, status: 'applied', replayed: true });
    }

    // Exactly one transaction, one vault mutation, three lots.
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);
    const mutations = await allDbRows<{ mutation_id: string; kind: string; status: string }>(
      w.db,
      'SELECT mutation_id, kind, status FROM vault_mutations WHERE user_id = ?',
      [w.alice.id]
    );
    expect(mutations).toEqual([
      { mutation_id: `show:${transactionId}`, kind: 'bundle', status: 'applied' },
    ]);
    const held = openLots(await lots(w, w.alice));
    expect(held.map((lot) => [lot.cardId, lot.quantity, lot.cost])).toEqual([
      ['sixty', 1, { state: 'known', unitCents: 4_800 }],
      ['forty', 1, { state: 'known', unitCents: 3_200 }],
      ['mystery', 1, { state: 'known', unitCents: 1_000 }],
    ]);
    expect(
      held.reduce(
        (sum, lot) => sum + (lot.cost.state === 'known' ? lot.cost.unitCents : 0) * lot.quantity,
        0
      )
    ).toBe(9_000);
    // The transaction links to its lots, and each lot points back at it.
    expect(first.body.data.lots.map((lot: show.ShowPlannedLot) => lot.lotId)).toEqual(
      held.map((lot) => lot.lotId)
    );
    expect(
      held.every(
        (lot) =>
          (lot.extra as { show: { transactionId: string } }).show.transactionId === transactionId
      )
    ).toBe(true);
    // Pocket: the confirmed pocket is linked on the lot that fills it, and on no other.
    expect(held[0].links.map((link) => [link.kind, link.ref, link.removedAt])).toEqual([
      ['binder_pocket', 'binder:7/slot:40', null],
    ]);
    expect(held[1].links).toEqual([]);
    // Wallet: the budget is $210.
    const state = (
      await request(reloaded).get(`/api/show/sessions/${SESSION}`).set(w.alice.auth).expect(200)
    ).body.data;
    expect(state.budget).toEqual({
      budgetCents: 30_000,
      spentCents: 9_000,
      leftCents: 21_000,
      overCents: 0,
    });
    expect(state.offers[0]).toMatchObject({ status: 'accepted', transactionId });
    // Wanted: the card that was on the wishlist is off it.
    expect(await w.watchlist.getForUser(w.alice.id, 'wishlist')).toEqual([]);
    expect(first.body.data.wantsResolved).toEqual([
      { game: 'pokemon', cardId: 'forty', cardName: 'Card forty' },
    ]);

    const summary = (
      await request(reloaded)
        .get(`/api/show/sessions/${SESSION}/summary`)
        .set(w.alice.auth)
        .expect(200)
    ).body.data.summary;
    expect(summary).toMatchObject({
      transactions: 1,
      cardsAcquired: 3,
      cashSpentCents: 9_000,
      tradeCreditCents: 0,
      budgetLeftCents: 21_000,
      // $100 of reference bought for $80: a paper gain, not money earned.
      paperGainCents: 2_000,
    });
    expect(summary.market).toMatchObject({
      comparableCopies: 2,
      unpricedCopies: 1,
      unpricedCostCents: 1_000,
    });
    expect(summary.realized.earnedCents).toBeNull();

    // Undo, also delivered twice.
    const undo = await request(reloaded)
      .post(`/api/show/transactions/${transactionId}/undo`)
      .set(w.alice.auth)
      .send({});
    expect(undo.status).toBe(200);
    expect(undo.body.data).toMatchObject({ transactionId, status: 'undone', replayed: false });
    const undoAgain = await request(w.boot())
      .post(`/api/show/transactions/${transactionId}/undo`)
      .set(w.alice.auth)
      .send({});
    expect(undoAgain.body.data).toMatchObject({ transactionId, status: 'undone', replayed: true });

    const after = await lots(w, w.alice);
    expect(openLots(after)).toEqual([]);
    expect(after).toHaveLength(3);
    expect(after.every((lot) => lot.deletedAt !== null)).toBe(true);
    const restored = (
      await request(reloaded).get(`/api/show/sessions/${SESSION}`).set(w.alice.auth).expect(200)
    ).body.data;
    expect(restored.budget).toEqual({
      budgetCents: 30_000,
      spentCents: 0,
      leftCents: 30_000,
      overCents: 0,
    });
    expect(restored.offers[0].status).toBe('undone');
    const wantAfter = (await w.watchlist.getForUser(w.alice.id, 'wishlist'))[0];
    expect({ ...wantAfter, id: 0, created_at: '', updated_at: '' }).toEqual({
      ...wantBefore,
      id: 0,
      created_at: '',
      updated_at: '',
    });
    expect((await w.vault.getVaultState(w.alice.id)).games.pokemon).toMatchObject({
      openLots: 0,
      copies: 0,
    });

    // A late retry of the purchase after the undo must not buy again or touch the wishlist.
    const late = await send(w.boot());
    expect(late.body.data).toMatchObject({ transactionId, status: 'undone', replayed: true });
    expect(openLots(await lots(w, w.alice))).toEqual([]);
    expect(await w.watchlist.getForUser(w.alice.id, 'wishlist')).toHaveLength(1);
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);
    const finalSummary = (
      await request(reloaded)
        .get(`/api/show/sessions/${SESSION}/summary`)
        .set(w.alice.auth)
        .expect(200)
    ).body.data.summary;
    expect(finalSummary).toMatchObject({
      transactions: 0,
      undoneTransactions: 1,
      cardsAcquired: 0,
      cashSpentCents: 0,
      budgetLeftCents: 30_000,
      paperGainCents: null,
    });
  });

  it('follows an undo made in the vault itself: the budget comes back without a second record', async () => {
    await seedStory(w);
    const accepted = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send(acceptBody)
      .expect(200);
    const state = await w.vault.getVaultState(w.alice.id);
    const undone = await w.vault.applyVaultMutations(w.alice.id, {
      mutations: [
        {
          mutationId: 'phone-undo-1',
          deviceId: 'phone',
          seq: 1,
          baseVersion: state.version,
          ops: [{ type: 'mutation.undo', mutationId: accepted.body.data.vaultMutationId }],
        },
      ],
    });
    expect(undone.results[0].status).toBe('applied');
    const after = (
      await request(w.app).get(`/api/show/sessions/${SESSION}`).set(w.alice.auth).expect(200)
    ).body.data;
    expect(after.budget.leftCents).toBe(30_000);
    expect(after.transactions[0].status).toBe('undone');
  });

  it('rejects a key reused for a different purchase and a second purchase of one offer', async () => {
    await seedStory(w);
    await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send(acceptBody)
      .expect(200);

    const changed = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send({ ...acceptBody, choices: { c: { kind: 'manual', totalCents: 2_000 } } });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe('idempotency_key_reused');

    const second = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send({ ...acceptBody, idempotencyKey: 'another-key-1' });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('offer_already_decided');
    expect(openLots(await lots(w, w.alice))).toHaveLength(3);
    expect(await tableCount(w.db, 'show_transactions')).toBe(1);

    // An accepted offer can no longer be edited or declined into something else.
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o1`)
      .set(w.alice.auth)
      .send({ itemIds: ['a'], cashCents: 1 })
      .expect(409);
    await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/decline`)
      .set(w.alice.auth)
      .send({})
      .expect(409);
  });

  it('never goes over budget without being told to', async () => {
    await seedStory(w);
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}`)
      .set(w.alice.auth)
      .send({ name: 'Saturday show', budgetCents: 5_000 })
      .expect(200);
    const refused = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send(acceptBody);
    expect(refused.status).toBe(422);
    expect(refused.body.preview).toMatchObject({
      status: 'over-budget',
      budget: { leftCents: 5_000, afterCents: 0, overCents: 4_000 },
    });
    expect(await lots(w, w.alice)).toHaveLength(0);

    const accepted = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send({ ...acceptBody, idempotencyKey: 'over-budget-key', acceptOverBudget: true });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.budget).toEqual({
      budgetCents: 5_000,
      spentCents: 9_000,
      leftCents: 0,
      overCents: 4_000,
    });
  });

  it('records cash plus trade credit as one group and undoes both sides together', async () => {
    await seedStory(w);
    // Alice brought one card, bought earlier for $12.
    const created = await w.vault.applyVaultMutations(w.alice.id, {
      mutations: [
        {
          mutationId: 'm-trade-card',
          deviceId: 'phone',
          seq: 1,
          baseVersion: 0,
          ops: [
            {
              type: 'lot.create',
              lot: {
                lotId: 'lot-trade',
                game: 'pokemon',
                cardId: 'spare',
                cardName: 'Spare card',
                condition: 'Near Mint',
                quantity: 1,
                cost: { state: 'known', unitCents: 1_200 },
              },
            },
          ],
        },
      ],
    });
    expect(created.results[0].status).toBe('applied');
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o2`)
      .set(w.alice.auth)
      .send({
        itemIds: ['a'],
        cashCents: 2_000,
        tradeLines: [{ lotId: 'lot-trade', quantity: 1, creditCents: 3_000 }],
        tradePercentPpm: 700_000,
      })
      .expect(200);
    const accepted = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o2/accept`)
      .set(w.alice.auth)
      .send({ confirm: true, idempotencyKey: 'accept-o2-device-1' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({
      status: 'applied',
      cashCents: 2_000,
      tradeCreditCents: 3_000,
    });

    let all = await lots(w, w.alice);
    const bought = all.find((lot) => lot.cardId === 'sixty') as VaultLot;
    const traded = all.find((lot) => lot.lotId === 'lot-trade') as VaultLot;
    // The card cost the cash plus the credit given for it; only the cash left the budget.
    expect(bought.cost).toEqual({ state: 'known', unitCents: 5_000 });
    expect(bought.acquisition).toBe('purchase');
    expect(traded.quantity).toBe(0);
    expect(
      traded.sales.map((sale) => [
        sale.quantity,
        sale.unitPriceCents,
        sale.realizedCents,
        sale.voidedAt,
      ])
    ).toEqual([[1, 3_000, 1_800, null]]);
    const summary = (
      await request(w.app)
        .get(`/api/show/sessions/${SESSION}/summary`)
        .set(w.alice.auth)
        .expect(200)
    ).body.data.summary;
    expect(summary).toMatchObject({
      cashSpentCents: 2_000,
      tradeCreditCents: 3_000,
      cardsTradedAway: 1,
      budgetLeftCents: 28_000,
      paperGainCents: 1_000,
    });
    expect(summary.realized).toMatchObject({
      proceedsCents: 3_000,
      basisCents: 1_200,
      earnedCents: 1_800,
    });

    await request(w.app)
      .post(`/api/show/transactions/${accepted.body.data.transactionId}/undo`)
      .set(w.alice.auth)
      .send({})
      .expect(200);
    all = await lots(w, w.alice);
    expect(openLots(all).map((lot) => [lot.lotId, lot.quantity])).toEqual([['lot-trade', 1]]);
    expect(
      (all.find((lot) => lot.lotId === 'lot-trade') as VaultLot).sales.filter(
        (sale) => sale.voidedAt === null
      )
    ).toEqual([]);

    // Trading more copies than the lot holds is refused before anything is recorded.
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o3`)
      .set(w.alice.auth)
      .send({
        itemIds: ['b'],
        cashCents: 0,
        tradeLines: [{ lotId: 'lot-trade', quantity: 2, creditCents: 4_000 }],
      })
      .expect(200);
    const tooMany = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o3/accept`)
      .set(w.alice.auth)
      .send({ confirm: true, idempotencyKey: 'accept-o3-device-1' });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.preview.status).toBe('invalid');
  });

  it('keeps a declined offer privately and closes its seller link', async () => {
    await seedStory(w);
    const share = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/share`)
        .set(w.alice.auth)
        .send({})
        .expect(200)
    ).body.data;
    await request(w.app).get(`/api/show/offer/${share.token}`).expect(200);
    const declined = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/decline`)
        .set(w.alice.auth)
        .send({ reason: 'Corner wear on the big card' })
        .expect(200)
    ).body.data;
    expect(declined).toMatchObject({
      status: 'declined',
      declineReason: 'Corner wear on the big card',
      note: 'He started at 120',
    });
    await request(w.app).get(`/api/show/offer/${share.token}`).expect(404);
    const refused = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send(acceptBody);
    expect(refused.status).toBe(409);
    expect(await lots(w, w.alice)).toHaveLength(0);
    const summary = (
      await request(w.app)
        .get(`/api/show/sessions/${SESSION}/summary`)
        .set(w.alice.auth)
        .expect(200)
    ).body.data.summary;
    expect(summary).toMatchObject({ declinedOffers: 1, transactions: 0, cashSpentCents: 0 });
  });

  it('shows a seller only the agreed card list and the offer', async () => {
    await seedStory(w);
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/stack/a`)
      .set(w.alice.auth)
      .send(
        stackItem('private-catalog-id', 6_000, {
          cardName: 'Card sixty',
          askCents: 7_500,
          card: {
            setName: 'Base',
            number: '4',
            imageUrl: 'https://images.example.test/card.png',
            costSecret: 'private',
          },
        })
      )
      .expect(200);
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o1`)
      .set(w.alice.auth)
      .send({ itemIds: ['a', 'b', 'c'], cashCents: 9_000, note: 'Walk at 95' })
      .expect(200);
    const share = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/share`)
        .set(w.alice.auth)
        .send({ ttlMinutes: 30 })
        .expect(200)
    ).body.data;
    expect(share.path).toBe(`/show/offer/${share.token}`);

    // No sign-in is sent.
    const res = await request(w.app).get(`/api/show/offer/${share.token}`).expect(200);
    const payload = res.body.data;
    expect(show.unexpectedSellerKeys(payload)).toEqual([]);
    expect(payload.offer).toEqual({ cashCents: 9_000, tradeCreditCents: 0, totalCents: 9_000 });
    expect(payload.cards).toEqual([
      {
        name: 'Card sixty',
        game: 'pokemon',
        setName: 'Base',
        number: '4',
        variant: 'holofoil',
        condition: 'Near Mint',
        quantity: 1,
        imageUrl: 'https://images.example.test/card.png',
      },
      {
        name: 'Card forty',
        game: 'pokemon',
        setName: 'Base',
        number: '4',
        variant: 'holofoil',
        condition: 'Near Mint',
        quantity: 1,
        imageUrl: 'https://images.example.test/card.png',
      },
      {
        name: 'Card mystery',
        game: 'pokemon',
        setName: 'Base',
        number: '4',
        variant: 'holofoil',
        condition: 'Near Mint',
        quantity: 1,
        imageUrl: 'https://images.example.test/card.png',
      },
    ]);
    // Nothing private anywhere in the response: no reference values, asks, budget, notes, ids or receipts.
    const raw = res.text;
    for (const secret of [
      '6000',
      '4000',
      '7500',
      '30000',
      'Walk at 95',
      'trace:',
      'receipt',
      'costSecret',
      'private-catalog-id',
      SESSION,
      'alice',
      'budget',
      'reference',
      'askCents',
      'cardId',
      'itemId',
      'unknown',
    ]) {
      expect(raw).not.toContain(secret);
    }
    // The stored projection is all the public route can read, and the token itself is not stored.
    const stored = await allDbRows<{ token_hash: string; payload_json: string }>(
      w.db,
      'SELECT token_hash, payload_json FROM show_offer_shares'
    );
    expect(stored).toHaveLength(1);
    expect(stored[0].token_hash).not.toContain(share.token);
    expect(show.unexpectedSellerKeys(JSON.parse(stored[0].payload_json))).toEqual([]);

    // Unguessable, expiring and revocable; every dead link answers the same way.
    const wrong = await request(w.app)
      .get('/api/show/offer/seller-token-99999999999999999999')
      .expect(404);
    await request(w.app).get('/api/show/offer/short').expect(404);
    w.clock.advance(31 * 60_000);
    const expired = await request(w.app).get(`/api/show/offer/${share.token}`).expect(404);
    expect(expired.body).toEqual(wrong.body);
    const fresh = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/share`)
        .set(w.alice.auth)
        .send({})
        .expect(200)
    ).body.data;
    await request(w.app).get(`/api/show/offer/${fresh.token}`).expect(200);
    const revoked = await request(w.app)
      .delete(`/api/show/sessions/${SESSION}/offers/o1/share`)
      .set(w.alice.auth)
      .expect(200);
    // Revoking closes every link made for the offer: the live one and the expired one.
    expect(revoked.body.data).toEqual({ revoked: 2 });
    await request(w.app).get(`/api/show/offer/${fresh.token}`).expect(404);
  });

  it('keeps every collector to their own sessions, offers and purchases', async () => {
    await seedStory(w);
    const accepted = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send(acceptBody)
      .expect(200);
    const transactionId = accepted.body.data.transactionId;

    // No sign-in at all.
    await request(w.app).get(`/api/show/sessions/${SESSION}`).expect(401);
    // Bob cannot read, change, buy from, share or undo Alice's records.
    await request(w.app).get(`/api/show/sessions/${SESSION}`).set(w.bob.auth).expect(404);
    await request(w.app).get(`/api/show/sessions/${SESSION}/summary`).set(w.bob.auth).expect(404);
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/stack/z`)
      .set(w.bob.auth)
      .send(stackItem('intruder', 100))
      .expect(404);
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o9`)
      .set(w.bob.auth)
      .send({ itemIds: ['a'], cashCents: 1 })
      .expect(404);
    await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/share`)
      .set(w.bob.auth)
      .send({})
      .expect(404);
    await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.bob.auth)
      .send(acceptBody)
      .expect(404);
    await request(w.app)
      .post(`/api/show/transactions/${transactionId}/undo`)
      .set(w.bob.auth)
      .send({})
      .expect(404);
    expect(
      (await request(w.app).get('/api/show/sessions').set(w.bob.auth).expect(200)).body.data
    ).toEqual([]);

    // The same ids and the same idempotency key in Bob's account are Bob's own records.
    await seedStory(w, w.bob);
    const bobs = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.bob.auth)
      .send({ ...acceptBody, pockets: undefined });
    expect(bobs.status).toBe(200);
    expect(bobs.body.data.transactionId).not.toBe(transactionId);
    expect(bobs.body.data.replayed).toBe(false);
    expect(openLots(await lots(w, w.alice))).toHaveLength(3);
    expect(openLots(await lots(w, w.bob))).toHaveLength(3);
    // Bob cannot fill a pocket in Alice's binder.
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o5`)
      .set(w.bob.auth)
      .send({ itemIds: ['a'], cashCents: 100 })
      .expect(200);
    const pocket = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o5/accept`)
      .set(w.bob.auth)
      .send({
        confirm: true,
        idempotencyKey: 'bob-pocket-key',
        pockets: { a: { binderId: 7, slotId: 40 } },
      });
    expect(pocket.status).toBe(422);
    expect(pocket.body.preview.status).toBe('invalid');
    // Undoing Bob's purchase leaves Alice's alone.
    await request(w.app)
      .post(`/api/show/transactions/${bobs.body.data.transactionId}/undo`)
      .set(w.bob.auth)
      .send({})
      .expect(200);
    expect(openLots(await lots(w, w.alice))).toHaveLength(3);
    const alices = (
      await request(w.app).get(`/api/show/sessions/${SESSION}`).set(w.alice.auth).expect(200)
    ).body.data;
    expect(alices.budget.leftCents).toBe(21_000);
  });

  it('rejects amounts the database must never hold', async () => {
    await seedStory(w);
    const put = (body: unknown) =>
      request(w.app)
        .put(`/api/show/sessions/${SESSION}/stack/x`)
        .set(w.alice.auth)
        .send(body as object);
    // A zero reference is not a price, a fractional cent is not money, and a priced card takes no unknown treatment.
    expect((await put(stackItem('zero', 0))).status).toBe(400);
    expect((await put(stackItem('half', 10.5))).status).toBe(400);
    expect((await put(stackItem('neg', 100, { askCents: -1 }))).status).toBe(400);
    expect(
      (await put(stackItem('both', 100, { unknownTreatment: { kind: 'leave-out' } }))).status
    ).toBe(400);
    expect(
      (
        await put(
          stackItem('own', null, { unknownTreatment: { kind: 'own-value', unitCents: 250 } })
        )
      ).status
    ).toBe(200);
    await expect(
      new Promise((resolve, reject) =>
        w.db.run(
          `UPDATE show_stack_items SET reference_unit_cents = 0 WHERE item_id = 'x'`,
          (err) => (err ? reject(err) : resolve(null))
        )
      )
    ).rejects.toThrow(/CHECK constraint failed/);
    // The collector's own value is their stated weight for the card when the bundle is allocated.
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o7`)
      .set(w.alice.auth)
      .send({ itemIds: ['a', 'x'], cashCents: 5_000 })
      .expect(200);
    const preview = (
      await request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o7/preview`)
        .set(w.alice.auth)
        .send({})
        .expect(200)
    ).body.data;
    expect(preview.status).toBe('ok');
    expect(
      preview.allocation.lines.map((line: { totalCents: number; basis: string }) => [
        line.totalCents,
        line.basis,
      ])
    ).toEqual([
      [4_800, 'reference-weight'],
      [200, 'own-weight'],
    ]);
  });

  it('refuses a purchase the vault could not hold before recording anything', async () => {
    await seedStory(w);
    // Over HTTP a date that is not a date is a plain invalid request.
    const bad = await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send({ ...acceptBody, acquiredAt: 'next tuesday' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('invalid_request');

    // Past the route, the plan itself is checked against the vault's own rules.
    const service = w.service();
    const input: show.ShowAcceptInput = {
      choices: acceptBody.choices,
      acquiredAt: 'next tuesday',
    };
    const preview = await service.previewAcceptance(w.alice.id, SESSION, 'o1', input);
    expect(preview.status).toBe('invalid');
    // Said in the collector's words, not the vault's field names.
    expect(preview.message).toBe(
      'The vault cannot hold this purchase as entered: the purchase date must be an ISO date or date-time.'
    );
    await expect(
      service.acceptOffer(w.alice.id, SESSION, 'o1', {
        ...input,
        confirm: true,
        idempotencyKey: 'bad-date-key',
      })
    ).rejects.toMatchObject({ code: 'not_ready' });
    expect(await tableCount(w.db, 'show_transactions')).toBe(0);
    expect(await lots(w, w.alice)).toHaveLength(0);

    // Nothing was left behind: the corrected purchase goes through.
    await request(w.app)
      .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
      .set(w.alice.auth)
      .send(acceptBody)
      .expect(200);
    expect(openLots(await lots(w, w.alice))).toHaveLength(3);
  });

  it('cannot buy twice even if its own record of the decision is lost', async () => {
    await seedStory(w);
    const send = (body: object) =>
      request(w.app)
        .post(`/api/show/sessions/${SESSION}/offers/o1/accept`)
        .set(w.alice.auth)
        .send(body);
    const first = await send(acceptBody);
    expect(first.status).toBe(200);
    // The preview names the same lots the purchase created.
    const previewed = await w.service().previewAcceptance(w.alice.id, SESSION, 'o1', {
      choices: acceptBody.choices,
    });
    expect(previewed.lots.map((lot) => lot.lotId)).toEqual(
      first.body.data.lots.map((lot: show.ShowPlannedLot) => lot.lotId)
    );

    // The row that remembers the decision is gone, as if its write never became durable.
    await runDb(w.db, 'DELETE FROM show_transactions');
    // The offer is still decided: it cannot be rewritten into a different purchase.
    await request(w.app)
      .put(`/api/show/sessions/${SESSION}/offers/o1`)
      .set(w.alice.auth)
      .send({ itemIds: ['a'], cashCents: 100 })
      .expect(409);

    const retry = await send(acceptBody);
    expect(retry.status).toBe(200);
    expect(retry.body.data).toMatchObject({
      transactionId: first.body.data.transactionId,
      status: 'applied',
      replayed: true,
    });
    const other = await send({ ...acceptBody, idempotencyKey: 'a-different-key' });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('offer_already_decided');

    expect(await tableCount(w.db, 'vault_mutations')).toBe(1);
    expect(openLots(await lots(w, w.alice))).toHaveLength(3);
    const state = (
      await request(w.app).get(`/api/show/sessions/${SESSION}`).set(w.alice.auth).expect(200)
    ).body.data;
    expect(state.budget.leftCents).toBe(21_000);
  });
});
