/**
 * What an old client can and cannot do through the endpoints it already
 * calls. A snapshot adds and edits; it never deletes, never revives, never
 * moves a holding between games and never drops a record it cannot read.
 */
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import type { VaultLot } from '@tcgtracker/shared';
import { PortfolioService } from '../../services/portfolioService';
import {
  allDbRows,
  buildApp,
  closeDatabase,
  countingIds,
  createLegacySchema,
  createUser,
  openDatabase,
  runVaultMigrations,
  tableCount,
  tickingClock,
} from '../portfolio.testHarness';
import type { TestUser } from '../portfolio.testHarness';

// The suite shares a busy machine with other test runs; the default 5 s is too tight there.
jest.setTimeout(30_000);

const card = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  ...extra,
});

const entry = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  card: card('swsh7-215', 'Umbreon VMAX'),
  purchasePrice: 0,
  purchaseDate: '2026-03-01T12:00:00.000Z',
  quantity: 1,
  condition: 'near-mint',
  game: 'pokemon',
  ...overrides,
});

describe('legacy clients', () => {
  let db: sqlite3.Database;
  let app: ReturnType<typeof buildApp>;
  let user: TestUser;

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    app = buildApp(new PortfolioService(db, { now: tickingClock(), newId: countingIds() }));
    user = await createUser(db, 'mira');
  });

  afterEach(async () => {
    await closeDatabase(db);
  });

  const sync = (cards: unknown) =>
    request(app)
      .post('/api/portfolio/sync')
      .set(user.auth)
      .send({ cards } as object);
  const lots = async (query = '') =>
    (await request(app).get(`/api/portfolio/vault/lots${query}`).set(user.auth)).body.data
      .lots as VaultLot[];
  const legacyEntries = async () =>
    (
      (await request(app).get('/api/portfolio').set(user.auth)).body.data.collection as Array<{
        card_data: string;
      }>
    ).map((row) => JSON.parse(row.card_data));
  const mutate = (seq: number, baseVersion: number, ops: unknown[]) =>
    request(app)
      .post('/api/portfolio/vault/mutations')
      .set(user.auth)
      .send({ mutations: [{ mutationId: `m${seq}`, deviceId: 'phone', seq, baseVersion, ops }] });

  it('clears nothing when the snapshot is empty', async () => {
    await sync([entry('a'), entry('b', { game: 'onepiece', card: card('OP05-119', 'Luffy') })]);
    const res = await sync([]);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ synced: 0, deleted: 0 });
    expect(res.body.data.warnings.map((w: { code: string }) => w.code)).toEqual([
      'empty_snapshot_ignored',
    ]);
    expect(res.body.data.collection).toHaveLength(2);
    expect((await lots()).map((l) => l.lotId).sort()).toEqual(['a', 'b']);
  });

  it('rejects a body that is not a snapshot, with what to do next, and changes nothing', async () => {
    await sync([entry('a')]);
    for (const body of [{}, { cards: 'all' }, { cards: null }, { cards: { 0: entry('x') } }]) {
      const res = await request(app).post('/api/portfolio/sync').set(user.auth).send(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'legacy_snapshot_rejected' });
      expect(res.body.error).toMatch(/Nothing was changed/);
    }
    expect((await lots()).map((l) => l.lotId)).toEqual(['a']);
  });

  it('keeps an entry it cannot read, verbatim, and still stores the rest', async () => {
    const broken = [
      entry('no-card', { card: undefined }),
      entry('half', { quantity: 0.5 }),
      { purchasePrice: 12 },
      'not an object',
      entry('other-game', { game: 'lorcana' }),
    ];
    const res = await sync([entry('good', { purchasePrice: 40, costKnown: true }), ...broken]);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ created: 1, recovery: 5, synced: 1 });
    expect((await lots()).map((l) => l.lotId)).toEqual(['good']);

    const recovery = await request(app).get('/api/portfolio/vault/recovery').set(user.auth);
    expect(recovery.status).toBe(200);
    const items = recovery.body.data.items as Array<{
      raw: unknown;
      reason: string;
      source: string;
    }>;
    expect(items.map((item) => item.source)).toEqual(Array(5).fill('legacy_sync'));
    expect(items.map((item) => item.raw)).toEqual(JSON.parse(JSON.stringify(broken)) as unknown[]);
    expect(items[1].reason).toBe('The quantity is not a whole number of 1 or more.');

    // The same broken snapshot again does not pile up copies.
    await sync(broken);
    expect(await tableCount(db, 'vault_recovery')).toBe(5);
    const state = await request(app).get('/api/portfolio/vault/state').set(user.auth);
    expect(state.body.data.recoveryCount).toBe(5);
    const exported = await request(app).get('/api/portfolio/vault/export').set(user.auth);
    expect(exported.body.data.recovery).toHaveLength(5);
  });

  it('carries the three cost states through the old client and back', async () => {
    await sync([
      entry('paid', { purchasePrice: 40, costKnown: true }),
      entry('gift', { purchasePrice: 0, costKnown: true }),
      entry('unknown', { purchasePrice: 0, costKnown: false }),
      entry('never-flagged', { purchasePrice: 60 }),
      entry('never-entered', { purchasePrice: 0 }),
    ]);
    const stored = new Map((await lots()).map((l) => [l.lotId, l.cost]));
    expect(stored.get('paid')).toEqual({ state: 'known', unitCents: 4000 });
    expect(stored.get('gift')).toEqual({ state: 'known', unitCents: 0 });
    expect(stored.get('unknown')).toEqual({ state: 'unknown' });
    expect(stored.get('never-flagged')).toEqual({ state: 'legacy_unverified', unitCents: 6000 });
    expect(stored.get('never-entered')).toEqual({ state: 'unknown' });

    // The old client pulls, then pushes back exactly what it received.
    const pulled = await legacyEntries();
    expect(new Map(pulled.map((e) => [e.id, [e.purchasePrice, e.costKnown]]))).toEqual(
      new Map<string, unknown[]>([
        ['paid', [40, true]],
        ['gift', [0, true]],
        ['unknown', [0, false]],
        ['never-flagged', [60, undefined]],
        ['never-entered', [0, false]],
      ])
    );
    const echo = await sync(pulled);
    expect(echo.body.data).toMatchObject({ created: 0, updated: 0, unchanged: 5 });
    expect(new Map((await lots()).map((l) => [l.lotId, l.cost]))).toEqual(stored);

    // A client from before the flag existed echoes prices without it.
    const stripped = pulled.map(({ costKnown: _dropped, ...rest }) => rest);
    await sync(stripped);
    const after = new Map((await lots()).map((l) => [l.lotId, l.cost]));
    expect(after.get('paid')).toEqual({ state: 'known', unitCents: 4000 });
    expect(after.get('gift')).toEqual({ state: 'known', unitCents: 0 });

    // The collector confirms an unverified price on the old client.
    await sync([{ ...pulled.find((e) => e.id === 'never-flagged'), costKnown: true }]);
    expect((await lots()).find((l) => l.lotId === 'never-flagged')!.cost).toEqual({
      state: 'known',
      unitCents: 6000,
    });
  });

  it('does not bring back a holding that was deleted on another device', async () => {
    await sync([entry('a', { notes: 'first' }), entry('b')]);
    const stale = await legacyEntries();

    const del = await mutate(1, 1, [{ type: 'lot.delete', lotId: 'a', game: 'pokemon' }]);
    expect(del.body.data.results[0].status).toBe('applied');

    const res = await sync(stale.map((e) => ({ ...e, notes: 'edited while stale' })));
    expect(res.body.data).toMatchObject({ created: 0, updated: 1 });
    expect(res.body.data.skipped).toEqual([
      { id: 'a', reason: 'This holding was deleted. The snapshot did not bring it back.' },
    ]);
    const all = new Map((await lots('?includeDeleted=true')).map((l) => [l.lotId, l]));
    expect(all.get('a')!.deletedAt).not.toBeNull();
    expect(all.get('a')!.notes).toBe('first');
    expect(all.get('b')!.notes).toBe('edited while stale');
    expect(
      res.body.data.collection.map((row: { client_vault_id: string }) => row.client_vault_id)
    ).toEqual(['b']);
  });

  it('does not move a holding to the other game or rewrite the quantity of a lot with sales', async () => {
    await sync([entry('a', { quantity: 3, purchasePrice: 10, costKnown: true })]);
    const sold = await mutate(1, 1, [
      {
        type: 'lot.sell',
        lotId: 'a',
        sale: { saleId: 's1', quantity: 1, unitPriceCents: 2500, soldAt: '2026-12-01' },
      },
      {
        type: 'link.put',
        lotId: 'a',
        link: { linkId: 'p1', kind: 'binder_pocket', ref: 'binder:1/slot:9' },
      },
    ]);
    expect(sold.body.data.results[0].status).toBe('applied');

    // A stale tab still thinks it holds three, and another tab filed it under One Piece.
    const stale = await sync([entry('a', { quantity: 3, purchasePrice: 10, costKnown: true })]);
    expect(stale.body.data.warnings.map((w: { code: string }) => w.code)).toEqual([
      'quantity_kept_lot_has_sales',
    ]);
    const moved = await sync([entry('a', { quantity: 2, game: 'onepiece' })]);
    expect(moved.body.data.skipped[0].id).toBe('a');

    const [lot] = await lots();
    expect(lot).toMatchObject({ game: 'pokemon', quantity: 2 });
    expect(lot.sales).toHaveLength(1);
    expect(lot.links).toHaveLength(1);
  });

  it('keeps a grading result when a device that saved the holding before it was graded syncs', async () => {
    const graded = { grade: 9.5, summary: 'Light whitening on one back corner' };
    await sync([entry('a', { gradingResult: graded })]);

    // The second device still has the entry as it was, and edits its note.
    const stale = await sync([entry('a', { notes: 'Sleeved' })]);
    expect(stale.body.data).toMatchObject({ updated: 1, deleted: 0 });

    const [lot] = await lots();
    expect(lot.notes).toBe('Sleeved');
    expect(lot.extra).toEqual({ gradingResult: graded });
    expect((await legacyEntries())[0].gradingResult).toEqual(graded);
  });

  it('keeps the first of two entries that share an id and holds the other for recovery', async () => {
    const res = await sync([
      entry('dup', { quantity: 1, notes: 'first' }),
      entry('dup', { quantity: 4, notes: 'second' }),
      entry('dup', { quantity: 1, notes: 'first' }),
    ]);
    expect(res.body.data).toMatchObject({ created: 1, recovery: 1 });
    const [lot] = await lots();
    expect(lot).toMatchObject({ quantity: 1, notes: 'first' });
  });

  it('records what the legacy single-item endpoints do as lots, without folding purchases together', async () => {
    const add = (body: Record<string, unknown>) =>
      request(app).post('/api/portfolio').set(user.auth).send(body);
    const first = await add({ cardId: 'swsh7-215', cardName: 'Umbreon VMAX', purchasePrice: 1500 });
    const second = await add({
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      purchasePrice: 2100,
      quantity: 2,
      clientVaultId: 'vault-second',
    });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.data.item).toMatchObject({ client_vault_id: 'vault-second', quantity: 2 });
    expect(await lots()).toHaveLength(2);

    // Sending the same client id again edits that lot; it is not a third purchase.
    const again = await add({
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      purchasePrice: 2100,
      quantity: 3,
      clientVaultId: 'vault-second',
    });
    expect(again.body.data.item.quantity).toBe(3);
    expect(await lots()).toHaveLength(2);

    const id = second.body.data.item.id as number;
    // Field names come from the validated body only; a column name in the body is ignored.
    const put = await request(app)
      .put(`/api/portfolio/${id}`)
      .set(user.auth)
      .send({ notes: 'edited', purchasePrice: 0, 'user_id = 999, notes': 'x', user_id: 999 });
    expect(put.status).toBe(200);
    const edited = (await lots()).find((l) => l.lotId === 'vault-second')!;
    expect(edited).toMatchObject({ notes: 'edited', cost: { state: 'known', unitCents: 0 } });
    expect(await allDbRows(db, 'SELECT DISTINCT user_id FROM vault_lots')).toEqual([
      { user_id: user.id },
    ]);
    expect(
      (await request(app).put(`/api/portfolio/${id}`).set(user.auth).send({ quantity: -1 })).status
    ).toBe(400);
    expect(
      (await request(app).put('/api/portfolio/12abc').set(user.auth).send({ notes: 'x' })).status
    ).toBe(404);

    // Deleting one item is an explicit, scoped deletion: a tombstone, not a lost row.
    expect((await request(app).delete(`/api/portfolio/${id}`).set(user.auth)).status).toBe(200);
    expect((await request(app).delete(`/api/portfolio/${id}`).set(user.auth)).status).toBe(404);
    expect(await lots()).toHaveLength(1);
    const tombstone = (await lots('?includeDeleted=true')).find((l) => l.lotId === 'vault-second')!;
    expect(tombstone.deletedAt).not.toBeNull();
    expect(tombstone.quantity).toBe(3);
  });

  it('rejects a legacy sale with a price that is not a number', async () => {
    await sync([entry('a')]);
    const [row] = (await request(app).get('/api/portfolio/lots').set(user.auth)).body.data.lots;
    for (const salePrice of ['12', -1, null, undefined]) {
      const res = await request(app)
        .post(`/api/portfolio/lots/${row.id}/close`)
        .set(user.auth)
        .send({ salePrice });
      expect(res.status).toBe(400);
    }
    expect((await lots())[0].sales).toEqual([]);
  });
});
