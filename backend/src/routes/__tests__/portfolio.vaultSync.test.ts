/**
 * The vault sync contract, driven through HTTP against an in-memory database:
 * stable lots, game scope, versioned mutations, idempotent replay, ordered
 * delivery, tombstones, conflicts, transaction groups and undo.
 */
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import type {
  VaultLot,
  VaultLotInput,
  VaultMutation,
  VaultMutationBatchResponse,
  VaultMutationResult,
  VaultOperation,
  VaultQuote,
} from '@tcgtracker/shared';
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

const umbreonCard = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  set: { id: 'swsh7', name: 'Evolving Skies' },
  number: '215',
};
const luffyCard = {
  id: 'OP05-119',
  name: 'Monkey.D.Luffy',
  set: { id: 'OP05', name: 'Awakening of the New Era' },
  cardColor: 'Purple',
};

function lot(overrides: Partial<VaultLotInput> & Pick<VaultLotInput, 'lotId'>): VaultLotInput {
  return {
    game: 'pokemon',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    condition: 'near-mint',
    quantity: 1,
    cost: { state: 'unknown' },
    card: umbreonCard,
    ...overrides,
  };
}

describe('vault sync', () => {
  let db: sqlite3.Database;
  let app: ReturnType<typeof buildApp>;
  let service: PortfolioService;
  let quotes: Map<string, VaultQuote>;
  let mutationCounter: number;

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    quotes = new Map();
    mutationCounter = 0;
    service = new PortfolioService(db, {
      now: tickingClock(),
      newId: countingIds(),
      resolveQuote: async (l) => quotes.get(l.cardId) ?? null,
    });
    app = buildApp(service);
  });

  afterEach(async () => {
    await closeDatabase(db);
  });

  /** One device's outbox: it numbers its own mutations and remembers the version it has seen. */
  function device(user: TestUser, deviceId: string) {
    let seq = 0;
    let version = 0;
    const self = {
      get version() {
        return version;
      },
      /** Build the next mutation without sending it. */
      next(ops: VaultOperation[], overrides: Partial<VaultMutation> = {}): VaultMutation {
        seq += 1;
        mutationCounter += 1;
        return {
          mutationId: `${deviceId}-m${mutationCounter}`,
          deviceId,
          seq,
          baseVersion: version,
          ops,
          ...overrides,
        };
      },
      async post(body: object) {
        return request(app).post('/api/portfolio/vault/mutations').set(user.auth).send(body);
      },
      async deliver(mutations: VaultMutation[]): Promise<VaultMutationBatchResponse> {
        const res = await self.post({ mutations });
        expect(res.status).toBe(200);
        return res.body.data as VaultMutationBatchResponse;
      },
      /** Send one mutation and adopt the server version when it applies. */
      async send(
        ops: VaultOperation[],
        overrides: Partial<VaultMutation> = {}
      ): Promise<VaultMutationResult> {
        const data = await self.deliver([self.next(ops, overrides)]);
        const result = data.results[0];
        if (result.status === 'applied') version = result.version;
        return result;
      },
      async pull(query = ''): Promise<VaultLot[]> {
        const res = await request(app).get(`/api/portfolio/vault/lots${query}`).set(user.auth);
        expect(res.status).toBe(200);
        version = res.body.data.version;
        return res.body.data.lots as VaultLot[];
      },
    };
    return self;
  }

  const applied = (result: VaultMutationResult) => {
    if (result.status !== 'applied') throw new Error(`expected applied: ${JSON.stringify(result)}`);
    return result;
  };
  const conflicted = (result: VaultMutationResult) => {
    if (result.status !== 'conflict')
      throw new Error(`expected conflict: ${JSON.stringify(result)}`);
    return result;
  };
  const rejected = (result: VaultMutationResult) => {
    if (result.status !== 'rejected')
      throw new Error(`expected rejected: ${JSON.stringify(result)}`);
    return result;
  };
  const byId = (lots: VaultLot[]) => new Map(lots.map((l) => [l.lotId, l]));

  /** The brief's collection: two purchases of one printing, a reverse copy, a slab, a One Piece card. */
  async function seedCollection(user: TestUser) {
    const phone = device(user, 'phone');
    const result = await phone.send(
      [
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'umbreon-2025',
            cost: { state: 'known', unitCents: 150000 },
            acquiredAt: '2025-06-10',
            quantity: 3,
            notes: 'Show purchase',
            links: [
              { linkId: 'img-front', kind: 'image', ref: 'scan:umbreon-front' },
              { linkId: 'pocket-1', kind: 'binder_pocket', ref: 'binder:7/slot:4' },
            ],
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'umbreon-2026',
            cost: { state: 'known', unitCents: 210000 },
            acquiredAt: '2026-02-20',
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'eevee-reverse',
            cardId: 'swsh7-125',
            cardName: 'Eevee',
            variant: 'reverseHolofoil',
            cost: { state: 'known', unitCents: 0 },
            acquisition: 'gift',
            card: { id: 'swsh7-125', name: 'Eevee' },
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'charizard-slab',
            cardId: 'base1-4',
            cardName: 'Charizard',
            grade: { company: 'PSA', grade: '9', certNumber: '12345678' },
            cost: { state: 'legacy_unverified', unitCents: 900000 },
            card: { id: 'base1-4', name: 'Charizard' },
            links: [{ linkId: 'report-1', kind: 'grading_report', ref: 'grading:grade-1' }],
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'luffy-1',
            game: 'onepiece',
            cardId: 'OP05-119',
            cardName: 'Monkey.D.Luffy',
            quantity: 2,
            cost: { state: 'known', unitCents: 24000 },
            card: luffyCard,
          }),
        },
      ],
      { kind: 'import', label: 'First import' }
    );
    applied(result);
    return phone;
  }

  it('keeps every unrelated quantity, variant, cost state, note, date, link, sale and game through a sale and a one-field edit', async () => {
    const mira = await createUser(db, 'mira');
    const phone = await seedCollection(mira);

    applied(
      await phone.send([
        {
          type: 'lot.sell',
          lotId: 'umbreon-2025',
          sale: {
            saleId: 'sale-1',
            quantity: 1,
            unitPriceCents: 220000,
            feesCents: 28000,
            soldAt: '2026-11-30',
          },
        },
      ])
    );
    const before = byId(await phone.pull());

    applied(
      await phone.send([
        { type: 'lot.update', lotId: 'umbreon-2026', patch: { notes: 'Sleeved, top loader' } },
      ])
    );
    const after = byId(await phone.pull());

    expect(after.size).toBe(5);
    expect(after.get('umbreon-2026')!.notes).toBe('Sleeved, top loader');
    for (const id of ['umbreon-2025', 'eevee-reverse', 'charizard-slab', 'luffy-1']) {
      expect(after.get(id)).toEqual(before.get(id));
    }

    const sold = after.get('umbreon-2025')!;
    expect(sold.quantity).toBe(2);
    expect(sold.cost).toEqual({ state: 'known', unitCents: 150000 });
    expect(sold.acquiredAt).toBe('2025-06-10');
    expect(sold.sales).toHaveLength(1);
    expect(sold.sales[0]).toMatchObject({
      saleId: 'sale-1',
      quantity: 1,
      realizedCents: 220000 - 28000 - 150000,
      voidedAt: null,
    });
    expect(sold.links.map((l) => [l.linkId, l.kind, l.ref, l.removedAt])).toEqual([
      ['img-front', 'image', 'scan:umbreon-front', null],
      ['pocket-1', 'binder_pocket', 'binder:7/slot:4', null],
    ]);

    expect(after.get('umbreon-2026')!.cost).toEqual({ state: 'known', unitCents: 210000 });
    expect(after.get('umbreon-2026')!.acquiredAt).toBe('2026-02-20');
    expect(after.get('eevee-reverse')).toMatchObject({
      variant: 'reverseHolofoil',
      cost: { state: 'known', unitCents: 0 },
      acquisition: 'gift',
    });
    expect(after.get('charizard-slab')).toMatchObject({
      grade: { company: 'PSA', grade: '9', certNumber: '12345678' },
      cost: { state: 'legacy_unverified', unitCents: 900000 },
    });
    expect(after.get('charizard-slab')!.links[0]).toMatchObject({
      kind: 'grading_report',
      ref: 'grading:grade-1',
    });
    expect(after.get('luffy-1')).toMatchObject({ game: 'onepiece', quantity: 2 });
  });

  it('an old client syncing one game after all that changes nothing it did not send', async () => {
    const mira = await createUser(db, 'mira');
    const phone = await seedCollection(mira);
    applied(
      await phone.send([
        {
          type: 'lot.sell',
          lotId: 'umbreon-2025',
          sale: { saleId: 'sale-1', quantity: 1, unitPriceCents: 220000, soldAt: '2026-11-30' },
        },
      ])
    );
    const before = byId(await phone.pull());

    // The old client reads its copy of the vault, edits one Pokémon note and
    // pushes the Pokémon array only, exactly as the old sync did.
    const legacy = await request(app).get('/api/portfolio').set(mira.auth);
    const entries = (legacy.body.data.collection as Array<{ card_data: string }>).map((row) =>
      JSON.parse(row.card_data)
    );
    expect(entries).toHaveLength(5);
    const pokemonOnly = entries
      .filter((entry) => entry.game === 'pokemon')
      .map((entry) =>
        entry.id === 'umbreon-2026' ? { ...entry, notes: 'Edited on the old app' } : entry
      );
    const sync = await request(app)
      .post('/api/portfolio/sync')
      .set(mira.auth)
      .send({ cards: pokemonOnly });
    expect(sync.status).toBe(200);
    expect(sync.body.data).toMatchObject({ created: 0, updated: 1, unchanged: 3, deleted: 0 });

    const after = byId(await phone.pull());
    expect(after.size).toBe(5);
    expect(after.get('umbreon-2026')!.notes).toBe('Edited on the old app');
    for (const id of ['umbreon-2025', 'eevee-reverse', 'charizard-slab', 'luffy-1']) {
      expect(after.get(id)).toEqual(before.get(id));
    }
    // Sold-lot rows still point at a lot that exists.
    const orphans = await allDbRows(
      db,
      `SELECT s.sale_id FROM vault_lot_sales s
       LEFT JOIN vault_lots l ON l.user_id = s.user_id AND l.lot_id = s.lot_id
       WHERE l.id IS NULL`
    );
    expect(orphans).toEqual([]);
    expect(await tableCount(db, 'vault_lot_sales')).toBe(1);
    expect(await tableCount(db, 'vault_lot_links')).toBe(3);
  });

  describe('two users', () => {
    it('never shows or changes another account, by lot id or by row id', async () => {
      const mira = await createUser(db, 'mira');
      const tomas = await createUser(db, 'tomas');
      await seedCollection(mira);
      const intruder = device(tomas, 'laptop');

      expect(await intruder.pull()).toEqual([]);
      const state = await request(app).get('/api/portfolio/vault/state').set(tomas.auth);
      expect(state.body.data.games.pokemon.openLots).toBe(0);
      expect(
        (await request(app).get('/api/portfolio').set(tomas.auth)).body.data.collection
      ).toEqual([]);
      expect(
        (await request(app).get('/api/portfolio/vault/export').set(tomas.auth)).body.data.lots
      ).toEqual([]);

      const attempt = conflicted(
        await intruder.send([
          { type: 'lot.update', lotId: 'umbreon-2025', patch: { notes: 'mine now' } },
          { type: 'lot.delete', lotId: 'luffy-1', game: 'onepiece' },
          {
            type: 'lot.sell',
            lotId: 'umbreon-2026',
            sale: { saleId: 'steal', quantity: 1, unitPriceCents: 1, soldAt: '2026-12-01' },
          },
          { type: 'lot.restore', lotId: 'eevee-reverse' },
        ])
      );
      expect(attempt.conflicts.map((c) => [c.code, c.serverLot])).toEqual([
        ['lot_not_found', null],
        ['lot_not_found', null],
        ['lot_not_found', null],
        ['lot_not_found', null],
      ]);
      // Another account's mutation id is not a handle either.
      const undo = conflicted(
        await intruder.send([{ type: 'mutation.undo', mutationId: 'phone-m1' }])
      );
      expect(undo.conflicts[0].code).toBe('undo_target_not_found');

      // The same lot id in another account is a different lot.
      applied(await intruder.send([{ type: 'lot.create', lot: lot({ lotId: 'umbreon-2025' }) }]));

      // Row ids from the legacy endpoints are checked against the account too.
      const miraRows = (await request(app).get('/api/portfolio').set(mira.auth)).body.data
        .collection as Array<{ id: number; client_vault_id: string }>;
      const target = miraRows.find((row) => row.client_vault_id === 'umbreon-2026')!;
      expect(
        (
          await request(app)
            .put(`/api/portfolio/${target.id}`)
            .set(tomas.auth)
            .send({ quantity: 9 })
        ).status
      ).toBe(404);
      expect(
        (await request(app).delete(`/api/portfolio/${target.id}`).set(tomas.auth)).status
      ).toBe(404);
      expect(
        (
          await request(app)
            .post(`/api/portfolio/lots/${target.id}/close`)
            .set(tomas.auth)
            .send({ salePrice: 1 })
        ).status
      ).toBe(404);

      const mine = byId(await device(mira, 'check').pull());
      expect(mine.size).toBe(5);
      expect(mine.get('umbreon-2025')).toMatchObject({ quantity: 3, notes: 'Show purchase' });
      expect(mine.get('umbreon-2026')!.quantity).toBe(1);
      expect(mine.get('luffy-1')!.deletedAt).toBeNull();
      expect(mine.get('umbreon-2026')!.sales).toEqual([]);
    });

    it('refuses every endpoint without a session', async () => {
      for (const [method, path] of [
        ['get', '/api/portfolio/vault/state'],
        ['get', '/api/portfolio/vault/lots'],
        ['post', '/api/portfolio/vault/mutations'],
        ['get', '/api/portfolio/vault/stats'],
        ['get', '/api/portfolio/vault/recovery'],
        ['get', '/api/portfolio/vault/export'],
        ['get', '/api/portfolio'],
        ['post', '/api/portfolio/sync'],
        ['delete', '/api/portfolio/1'],
      ] as const) {
        const res = await request(app)[method](path);
        expect([path, res.status]).toEqual([path, 401]);
      }
    });
  });

  describe('two games', () => {
    it('lists by game and never lets a deletion reach outside the game it names', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);

      expect((await phone.pull('?game=onepiece')).map((l) => l.lotId)).toEqual(['luffy-1']);
      expect((await phone.pull('?game=pokemon')).map((l) => l.lotId).sort()).toEqual([
        'charizard-slab',
        'eevee-reverse',
        'umbreon-2025',
        'umbreon-2026',
      ]);

      // "Clear my Pokémon vault" that accidentally lists a One Piece lot: nothing is deleted.
      const wrong = conflicted(
        await phone.send([
          { type: 'lot.delete', lotId: 'umbreon-2026', game: 'pokemon' },
          { type: 'lot.delete', lotId: 'luffy-1', game: 'pokemon' },
        ])
      );
      expect(wrong.conflicts).toHaveLength(1);
      expect(wrong.conflicts[0]).toMatchObject({ code: 'scope_mismatch', opIndex: 1 });
      expect((await phone.pull()).length).toBe(5);

      applied(
        await phone.send(
          ['umbreon-2025', 'umbreon-2026', 'eevee-reverse', 'charizard-slab'].map((lotId) => ({
            type: 'lot.delete' as const,
            lotId,
            game: 'pokemon' as const,
          })),
          { kind: 'delete' }
        )
      );
      const state = await request(app).get('/api/portfolio/vault/state').set(mira.auth);
      expect(state.body.data.games).toEqual({
        pokemon: { openLots: 0, copies: 0, soldLots: 0, deletedLots: 4 },
        onepiece: { openLots: 1, copies: 2, soldLots: 0, deletedLots: 0 },
      });
      // Tombstones keep their links: a restore brings the pocket back with the lot.
      const tombstones = byId(await phone.pull('?includeDeleted=true'));
      expect(tombstones.get('umbreon-2025')!.deletedAt).not.toBeNull();
      expect(tombstones.get('umbreon-2025')!.links).toHaveLength(2);
    });
  });

  describe('ordering and idempotency', () => {
    it('applies one device in sequence even when its requests arrive reversed', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const first = phone.next([
        { type: 'lot.update', lotId: 'umbreon-2026', patch: { notes: 'a' } },
      ]);
      const second = phone.next([
        { type: 'lot.update', lotId: 'umbreon-2026', patch: { notes: 'ab' } },
      ]);

      const early = rejected((await phone.deliver([second])).results[0]);
      expect(early).toMatchObject({ code: 'out_of_order', retryable: true, expectedSeq: 2 });
      expect(byId(await phone.pull()).get('umbreon-2026')!.notes).toBeNull();

      applied((await phone.deliver([first])).results[0]);
      applied((await phone.deliver([second])).results[0]);
      expect(byId(await phone.pull()).get('umbreon-2026')!.notes).toBe('ab');
    });

    it('answers a reversed batch per mutation and lets the late one be retried', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const first = phone.next([
        { type: 'lot.update', lotId: 'umbreon-2026', patch: { quantity: 2 } },
      ]);
      const second = phone.next([
        { type: 'lot.update', lotId: 'umbreon-2026', patch: { quantity: 3 } },
      ]);
      const batch = await phone.deliver([second, first]);
      expect(batch.results.map((r) => r.status)).toEqual(['rejected', 'applied']);
      applied((await phone.deliver([second])).results[0]);
      expect(byId(await phone.pull()).get('umbreon-2026')!.quantity).toBe(3);
    });

    it('lets one device queue two edits to the same lot offline without conflicting with itself', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const base = phone.version;
      const batch = await phone.deliver([
        phone.next([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'first' } }]),
        phone.next([{ type: 'lot.update', lotId: 'luffy-1', patch: { quantity: 4 } }]),
        phone.next([
          {
            type: 'lot.create',
            lot: lot({ lotId: 'added-offline', cost: { state: 'known', unitCents: 500 } }),
          },
        ]),
      ]);
      expect(batch.results.map((r) => r.status)).toEqual(['applied', 'applied', 'applied']);
      expect(batch.version).toBe(base + 3);
      const lots = byId(await phone.pull());
      expect(lots.get('luffy-1')).toMatchObject({ notes: 'first', quantity: 4 });
      expect(lots.get('added-offline')!.cost).toEqual({ state: 'known', unitCents: 500 });
    });

    it('has exactly one effect when the acknowledgement is lost and the write is replayed', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const sale = phone.next([
        {
          type: 'lot.sell',
          lotId: 'umbreon-2025',
          sale: { saleId: 'sale-1', quantity: 1, unitPriceCents: 200000, soldAt: '2026-12-01' },
        },
      ]);

      const firstDelivery = applied((await phone.deliver([sale])).results[0]);
      expect(firstDelivery.replayed).toBe(false);
      // The response never reached the device, so it sends the same mutation again.
      const secondDelivery = await phone.deliver([sale]);
      const replay = applied(secondDelivery.results[0]);
      expect(replay.replayed).toBe(true);
      expect(replay.version).toBe(firstDelivery.version);
      expect(secondDelivery.version).toBe(firstDelivery.version);
      expect(replay.lots).toEqual(firstDelivery.lots);

      const sold = byId(await phone.pull()).get('umbreon-2025')!;
      expect(sold.quantity).toBe(2);
      expect(sold.sales).toHaveLength(1);
      expect(await tableCount(db, 'vault_lot_sales')).toBe(1);
      // A replay does not use up the next sequence number.
      applied(
        await phone.send([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'next' } }])
      );
    });

    it('refuses a mutation id that comes back with different contents', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const original = phone.next([
        { type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'one' } },
      ]);
      applied((await phone.deliver([original])).results[0]);
      const forged = {
        ...original,
        ops: [{ type: 'lot.delete' as const, lotId: 'luffy-1', game: 'onepiece' as const }],
      };
      const result = rejected((await phone.deliver([forged])).results[0]);
      expect(result).toMatchObject({ code: 'mutation_id_reused', retryable: false });
      expect(byId(await phone.pull()).get('luffy-1')).toMatchObject({
        notes: 'one',
        deletedAt: null,
      });
    });

    it('records one sale when the same request is sent twice at once', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const sale = phone.next([
        {
          type: 'lot.sell',
          lotId: 'umbreon-2025',
          sale: { saleId: 'sale-1', quantity: 2, unitPriceCents: 200000, soldAt: '2026-12-01' },
        },
      ]);
      const [a, b] = await Promise.all([phone.deliver([sale]), phone.deliver([sale])]);
      const outcomes = [applied(a.results[0]), applied(b.results[0])];
      expect(outcomes.map((o) => o.replayed).sort()).toEqual([false, true]);
      expect(outcomes[0].version).toBe(outcomes[1].version);
      const sold = byId(await phone.pull()).get('umbreon-2025')!;
      expect(sold.quantity).toBe(1);
      expect(sold.sales).toHaveLength(1);
    });

    it('records one sale when the old "sell" button is tapped twice', async () => {
      const mira = await createUser(db, 'mira');
      await seedCollection(mira);
      const rows = (await request(app).get('/api/portfolio/lots?openOnly=true').set(mira.auth)).body
        .data.lots as Array<{ id: number; lot_id: string }>;
      const target = rows.find((row) => row.lot_id === 'umbreon-2025')!;
      const tap = () =>
        request(app)
          .post(`/api/portfolio/lots/${target.id}/close`)
          .set(mira.auth)
          .send({ salePrice: 2000 });
      const [first, second] = await Promise.all([tap(), tap()]);
      expect([first.status, second.status].sort()).toEqual([200, 404]);
      const sold = first.status === 200 ? first : second;
      expect(sold.body.data.lot).toMatchObject({
        quantity: 3,
        sale_price: 2000,
        realized_pnl: ((200000 - 150000) * 3) / 100,
      });
      const after = byId(await device(mira, 'check').pull()).get('umbreon-2025')!;
      expect(after.quantity).toBe(0);
      expect(after.sales).toHaveLength(1);
    });
  });

  describe('partial sale, then edits', () => {
    it('keeps the sale and its result through later edits, and corrects it when the cost is corrected', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      applied(
        await phone.send([
          {
            type: 'lot.sell',
            lotId: 'umbreon-2025',
            sale: {
              saleId: 'sale-1',
              quantity: 1,
              unitPriceCents: 220000,
              feesCents: 28000,
              soldAt: '2026-11-30',
              notes: 'Sold at the show',
            },
          },
        ])
      );

      applied(
        await phone.send([
          {
            type: 'lot.update',
            lotId: 'umbreon-2025',
            patch: { notes: 'Two left', condition: 'lightly-played', quantity: 2 },
          },
        ])
      );
      let lots = byId(await phone.pull());
      expect(lots.get('umbreon-2025')).toMatchObject({
        quantity: 2,
        notes: 'Two left',
        condition: 'lightly-played',
      });
      expect(lots.get('umbreon-2025')!.sales[0].realizedCents).toBe(42000);

      // The collector had the cost wrong: it was $1,600, not $1,500.
      applied(
        await phone.send([
          {
            type: 'lot.update',
            lotId: 'umbreon-2025',
            patch: { cost: { state: 'known', unitCents: 160000 } },
          },
        ])
      );
      lots = byId(await phone.pull());
      expect(lots.get('umbreon-2025')!.sales[0]).toMatchObject({
        quantity: 1,
        unitPriceCents: 220000,
        feesCents: 28000,
        realizedCents: 32000,
        notes: 'Sold at the show',
      });

      // Selling more than is left is refused; selling the rest closes the lot but keeps it.
      const tooMany = conflicted(
        await phone.send([
          {
            type: 'lot.sell',
            lotId: 'umbreon-2025',
            sale: { saleId: 'sale-2', quantity: 3, unitPriceCents: 1, soldAt: '2026-12-02' },
          },
        ])
      );
      expect(tooMany.conflicts[0].code).toBe('insufficient_quantity');
      applied(
        await phone.send([
          {
            type: 'lot.sell',
            lotId: 'umbreon-2025',
            sale: { saleId: 'sale-2', quantity: 2, unitPriceCents: 230000, soldAt: '2026-12-02' },
          },
        ])
      );
      const closed = byId(await phone.pull()).get('umbreon-2025')!;
      expect(closed).toMatchObject({ quantity: 0, deletedAt: null });
      expect(closed.sales.map((s) => s.realizedCents)).toEqual([32000, 140000]);

      const stats = (await request(app).get('/api/portfolio/vault/stats').set(mira.auth)).body.data
        .stats;
      expect(stats).toMatchObject({
        saleCount: 2,
        realizedCents: 172000,
        proceedsCents: 220000 - 28000 + 460000,
        unknownResultSaleCount: 0,
      });

      // Old clients see the two sales and no open lot for this purchase.
      const legacyLots = (await request(app).get('/api/portfolio/lots').set(mira.auth)).body.data
        .lots as Array<{ lot_id: string; sold_at: string | null; realized_pnl: number | null }>;
      expect(
        legacyLots
          .filter((row) => row.lot_id === 'umbreon-2025')
          .map((row) => [row.sold_at, row.realized_pnl])
      ).toEqual([
        ['2026-11-30', 320],
        ['2026-12-02', 1400],
      ]);

      // A reversed sale puts the copies back.
      applied(await phone.send([{ type: 'sale.void', lotId: 'umbreon-2025', saleId: 'sale-2' }]));
      expect(byId(await phone.pull()).get('umbreon-2025')!.quantity).toBe(2);
    });

    it('reports an unknown result, not a profit, when the cost of a sold lot is unknown', async () => {
      const mira = await createUser(db, 'mira');
      const phone = device(mira, 'phone');
      applied(
        await phone.send([{ type: 'lot.create', lot: lot({ lotId: 'found-it', quantity: 2 }) }])
      );
      const sale = applied(
        await phone.send([
          {
            type: 'lot.sell',
            lotId: 'found-it',
            sale: { saleId: 's1', quantity: 1, unitPriceCents: 5000, soldAt: '2026-12-01' },
          },
        ])
      );
      expect(sale.lots[0].sales[0].realizedCents).toBeNull();
      const stats = (await request(app).get('/api/portfolio/vault/stats').set(mira.auth)).body.data
        .stats;
      expect(stats).toMatchObject({
        realizedCents: null,
        unknownResultSaleCount: 1,
        proceedsCents: 5000,
      });
      const legacy = (await request(app).get('/api/portfolio/stats').set(mira.auth)).body.data
        .stats;
      expect(legacy.realizedPnl).toBeNull();
    });
  });

  describe('conflicts', () => {
    it('returns a concurrent edit to the device instead of merging or overwriting it', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const laptop = device(mira, 'laptop');
      await laptop.pull();

      applied(await phone.send([{ type: 'lot.update', lotId: 'luffy-1', patch: { quantity: 5 } }]));
      const stale = await laptop.send([
        { type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'from the laptop' } },
        { type: 'lot.update', lotId: 'eevee-reverse', patch: { notes: 'untouched lot' } },
      ]);

      const serverLot = byId(await phone.pull()).get('luffy-1')!;
      expect(stale).toEqual({
        mutationId: 'laptop-m3',
        status: 'conflict',
        replayed: false,
        conflicts: [
          {
            code: 'lot_changed',
            opIndex: 0,
            lotId: 'luffy-1',
            message: 'Another device changed this holding after this device last synced.',
            serverLot,
          },
        ],
      });
      // The group is atomic: its other operation did not apply either.
      expect(serverLot).toMatchObject({ quantity: 5, notes: null });
      expect(byId(await phone.pull()).get('eevee-reverse')!.notes).toBeNull();

      // Delivering the refused mutation again gives the same answer.
      const again = await laptop.deliver([
        {
          mutationId: 'laptop-m3',
          deviceId: 'laptop',
          seq: 1,
          baseVersion: 1,
          ops: [
            { type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'from the laptop' } },
            { type: 'lot.update', lotId: 'eevee-reverse', patch: { notes: 'untouched lot' } },
          ],
        },
      ]);
      expect(again.results[0]).toMatchObject({ status: 'conflict', replayed: true });

      // The device reloads, decides, and sends a new mutation on the new base.
      await laptop.pull();
      applied(
        await laptop.send([
          { type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'from the laptop' } },
        ])
      );
      expect(byId(await phone.pull()).get('luffy-1')).toMatchObject({
        quantity: 5,
        notes: 'from the laptop',
      });
    });

    it('does not let an edit bring back a lot another device deleted', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const laptop = device(mira, 'laptop');
      await laptop.pull();
      const seen = laptop.version;

      applied(await phone.send([{ type: 'lot.delete', lotId: 'luffy-1', game: 'onepiece' }]));
      const edit = conflicted(
        await laptop.send([{ type: 'lot.update', lotId: 'luffy-1', patch: { quantity: 9 } }])
      );
      expect(edit.conflicts[0]).toMatchObject({ code: 'lot_deleted', lotId: 'luffy-1' });
      expect(edit.conflicts[0].serverLot).toMatchObject({ quantity: 2 });
      expect(edit.conflicts[0].serverLot!.deletedAt).not.toBeNull();

      // The tombstone reaches the other device through "changes since".
      const changes = await laptop.pull(`?since=${seen}`);
      expect(changes.map((l) => [l.lotId, l.deletedAt !== null])).toEqual([['luffy-1', true]]);

      // Keeping the lot is an explicit choice: restore it, then edit.
      const resolved = applied(
        await laptop.send([
          { type: 'lot.restore', lotId: 'luffy-1' },
          { type: 'lot.update', lotId: 'luffy-1', patch: { quantity: 9 } },
        ])
      );
      expect(resolved.lots[0]).toMatchObject({ deletedAt: null, quantity: 9 });
    });

    it('does not let a stale delete remove a lot another device just edited', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const laptop = device(mira, 'laptop');
      await laptop.pull();

      applied(
        await laptop.send([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'keep this' } }])
      );
      const stale = conflicted(
        await phone.send([{ type: 'lot.delete', lotId: 'luffy-1', game: 'onepiece' }])
      );
      expect(stale.conflicts[0].code).toBe('lot_changed');
      expect(byId(await laptop.pull()).get('luffy-1')).toMatchObject({
        notes: 'keep this',
        deletedAt: null,
      });
    });

    it('treats a lot the server never had as a conflict, with nothing to show', async () => {
      const mira = await createUser(db, 'mira');
      const phone = device(mira, 'phone');
      const result = conflicted(
        await phone.send([{ type: 'lot.update', lotId: 'ghost', patch: { notes: 'x' } }])
      );
      expect(result.conflicts).toEqual([
        {
          code: 'lot_not_found',
          opIndex: 0,
          lotId: 'ghost',
          message: 'This lot does not exist on the server.',
          serverLot: null,
        },
      ]);
    });
  });

  describe('transaction groups', () => {
    const bundle = (): VaultOperation[] => [
      {
        type: 'lot.create',
        lot: lot({
          lotId: 'show-1',
          cost: { state: 'known', unitCents: 3000 },
          acquisition: 'purchase',
        }),
      },
      {
        type: 'lot.create',
        lot: lot({ lotId: 'show-2', cost: { state: 'known', unitCents: 4500 }, quantity: 2 }),
      },
      {
        type: 'lot.create',
        lot: lot({ lotId: 'show-3', cost: { state: 'known', unitCents: 0 }, acquisition: 'gift' }),
      },
    ];

    it('applies a bundle as one version, or not at all', async () => {
      const mira = await createUser(db, 'mira');
      const phone = device(mira, 'phone');

      const broken = conflicted(
        await phone.send([
          ...bundle(),
          {
            type: 'lot.sell',
            lotId: 'show-1',
            sale: { saleId: 's', quantity: 5, unitPriceCents: 1, soldAt: '2026-12-01' },
          },
        ])
      );
      expect(broken.conflicts.map((c) => [c.opIndex, c.code])).toEqual([
        [3, 'insufficient_quantity'],
      ]);
      expect(await phone.pull()).toEqual([]);
      expect(phone.version).toBe(0);

      const result = applied(
        await phone.send(bundle(), { kind: 'bundle', label: 'Saturday show, table 14' })
      );
      expect(result.version).toBe(1);
      expect(result.lots.map((l) => [l.lotId, l.version, l.createdVersion])).toEqual([
        ['show-1', 1, 1],
        ['show-2', 1, 1],
        ['show-3', 1, 1],
      ]);
    });

    it('undoes a whole group, redoes it, and refuses when a lot has moved on', async () => {
      const mira = await createUser(db, 'mira');
      const phone = device(mira, 'phone');
      const group = phone.next(bundle(), { kind: 'bundle' });
      applied((await phone.deliver([group])).results[0]);
      await phone.pull();

      const undo = phone.next([{ type: 'mutation.undo', mutationId: group.mutationId }]);
      const undone = applied((await phone.deliver([undo])).results[0]);
      expect(undone.lots.map((l) => l.deletedAt !== null)).toEqual([true, true, true]);
      expect(await phone.pull()).toEqual([]);

      const twice = conflicted(
        await phone.send([{ type: 'mutation.undo', mutationId: group.mutationId }])
      );
      expect(twice.conflicts[0].code).toBe('undo_already_undone');

      // Undoing the undo is the redo.
      await phone.pull();
      applied(await phone.send([{ type: 'mutation.undo', mutationId: undo.mutationId }]));
      expect((await phone.pull()).map((l) => l.lotId)).toEqual(['show-1', 'show-2', 'show-3']);

      // One lot of the group is edited; the group can no longer be undone as a whole.
      applied(
        await phone.send([{ type: 'lot.update', lotId: 'show-2', patch: { notes: 'kept' } }])
      );
      const blocked = conflicted(
        await phone.send([{ type: 'mutation.undo', mutationId: group.mutationId }])
      );
      expect(blocked.conflicts.map((c) => [c.code, c.lotId])).toEqual([
        ['undo_blocked', 'show-1'],
        ['undo_blocked', 'show-2'],
        ['undo_blocked', 'show-3'],
      ]);
      expect((await phone.pull()).length).toBe(3);
    });

    it('undoes an accepted trade: the card given comes back with its sale history and links', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const before = byId(await phone.pull());
      const trade = phone.next(
        [
          {
            type: 'lot.sell',
            lotId: 'umbreon-2026',
            sale: {
              saleId: 'trade-out',
              quantity: 1,
              unitPriceCents: 230000,
              soldAt: '2026-12-10',
            },
          },
          {
            type: 'lot.create',
            lot: lot({
              lotId: 'trade-in',
              cardId: 'swsh7-218',
              cardName: 'Rayquaza VMAX',
              cost: { state: 'known', unitCents: 230000 },
              acquisition: 'trade',
              card: { id: 'swsh7-218', name: 'Rayquaza VMAX' },
            }),
          },
          {
            type: 'link.remove',
            lotId: 'umbreon-2025',
            linkId: 'pocket-1',
          },
        ],
        { kind: 'trade', label: 'Trade with Ines' }
      );
      applied((await phone.deliver([trade])).results[0]);
      await phone.pull();

      applied(await phone.send([{ type: 'mutation.undo', mutationId: trade.mutationId }]));
      const after = byId(await phone.pull('?includeDeleted=true'));
      expect(after.get('trade-in')!.deletedAt).not.toBeNull();
      for (const id of ['umbreon-2026', 'umbreon-2025']) {
        const { version: _v, updatedAt: _u, ...restored } = after.get(id)!;
        const { version: _bv, updatedAt: _bu, ...original } = before.get(id)!;
        expect(restored).toEqual(original);
      }
      expect(await tableCount(db, 'vault_lot_sales')).toBe(0);
    });
  });

  describe('request validation', () => {
    it('answers 400 with the path of each problem and changes nothing', async () => {
      const mira = await createUser(db, 'mira');
      const res = await request(app)
        .post('/api/portfolio/vault/mutations')
        .set(mira.auth)
        .send({
          mutations: [
            {
              mutationId: 'm1',
              deviceId: 'phone',
              seq: 1,
              baseVersion: 0,
              ops: [
                { type: 'lot.create', lot: { ...lot({ lotId: 'ok' }), quantity: '2' } },
                { type: 'lot.delete', lotId: 'ok' },
              ],
            },
          ],
        });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'invalid_request' });
      expect(res.body.issues.map((i: { path: string }) => i.path)).toEqual([
        'mutations.0.ops.0.lot.quantity',
        'mutations.0.ops.1.game',
      ]);
      expect(await tableCount(db, 'vault_lots')).toBe(0);
      expect(await tableCount(db, 'vault_mutations')).toBe(0);
    });

    it('stores only what it validated: unknown fields never reach the database', async () => {
      const mira = await createUser(db, 'mira');
      const tomas = await createUser(db, 'tomas');
      const phone = device(mira, 'phone');
      const result = applied(
        await phone.send([
          {
            type: 'lot.create',
            lot: { ...lot({ lotId: 'plain' }), userId: tomas.id, user_id: tomas.id, version: 99 },
          } as unknown as VaultOperation,
        ])
      );
      expect(result.lots[0].version).toBe(1);
      expect(await allDbRows(db, 'SELECT user_id, version FROM vault_lots')).toEqual([
        { user_id: mira.id, version: 1 },
      ]);
    });

    it('rejects a device id reserved for the server', async () => {
      const mira = await createUser(db, 'mira');
      const res = await device(mira, 'server:legacy-sync').post({
        mutations: [
          {
            mutationId: 'm1',
            deviceId: 'server:legacy-sync',
            seq: 1,
            baseVersion: 0,
            ops: [{ type: 'lot.restore', lotId: 'x' }],
          },
        ],
      });
      expect(res.status).toBe(400);
      expect(res.body.issues[0].path).toBe('mutations.0.deviceId');
    });

    it('validates the lot query', async () => {
      const mira = await createUser(db, 'mira');
      const res = await request(app)
        .get('/api/portfolio/vault/lots?game=yugioh&since=-1&limit=0&cursor=abc')
        .set(mira.auth);
      expect(res.status).toBe(400);
      expect(res.body.issues.map((i: { path: string }) => i.path)).toEqual([
        'game',
        'since',
        'limit',
      ]);
      const cursor = await request(app).get('/api/portfolio/vault/lots?cursor=abc').set(mira.auth);
      expect(cursor.status).toBe(400);
    });
  });

  describe('versions, paging and restores', () => {
    it('pages through lots in version order and returns only changes since a version', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      applied(await phone.send([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'v2' } }]));
      applied(await phone.send([{ type: 'lot.delete', lotId: 'eevee-reverse', game: 'pokemon' }]));

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: request.Response = await request(app)
          .get(`/api/portfolio/vault/lots?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
          .set(mira.auth);
        expect(res.status).toBe(200);
        expect(res.body.data.version).toBe(3);
        seen.push(...(res.body.data.lots as VaultLot[]).map((l) => l.lotId));
        cursor = res.body.data.nextCursor;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(2);
      expect(seen).toEqual(['umbreon-2025', 'umbreon-2026', 'charizard-slab', 'luffy-1']);

      const since = await request(app).get('/api/portfolio/vault/lots?since=1').set(mira.auth);
      expect(since.body.data).toMatchObject({ since: 1, version: 3, resyncRequired: false });
      expect(
        (since.body.data.lots as VaultLot[]).map((l) => [l.lotId, l.version, l.deletedAt !== null])
      ).toEqual([
        ['luffy-1', 2, false],
        ['eevee-reverse', 3, true],
      ]);
      expect(
        (await request(app).get('/api/portfolio/vault/lots?since=3').set(mira.auth)).body.data.lots
      ).toEqual([]);
    });

    it('reports a deletion made while a device is still paging through a full load', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const tablet = device(mira, 'tablet');

      const page = (cursor?: string) =>
        request(app)
          .get(`/api/portfolio/vault/lots?limit=2${cursor ? `&cursor=${cursor}` : ''}`)
          .set(mira.auth);

      // The tablet reads the first page, and holds umbreon-2025 as a live lot.
      const first = await page();
      const held = byId(first.body.data.lots as VaultLot[]);
      expect([...held.keys()]).toEqual(['umbreon-2025', 'umbreon-2026']);

      // The phone deletes that lot before the tablet asks for the next page.
      applied(await phone.send([{ type: 'lot.delete', lotId: 'umbreon-2025', game: 'pokemon' }]));

      let cursor: string | null = first.body.data.nextCursor;
      let version = first.body.data.version as number;
      while (cursor) {
        const next: request.Response = await page(cursor);
        expect(next.status).toBe(200);
        for (const l of next.body.data.lots as VaultLot[]) held.set(l.lotId, l);
        cursor = next.body.data.nextCursor;
        version = next.body.data.version;
      }

      // The tablet adopts the last page's version, so that load must have told it about the delete.
      expect(version).toBe(2);
      expect(held.get('umbreon-2025')!.deletedAt).not.toBeNull();
      expect([...held.values()].filter((l) => l.deletedAt === null).map((l) => l.lotId)).toEqual([
        'umbreon-2026',
        'eevee-reverse',
        'charizard-slab',
        'luffy-1',
      ]);
      expect(await tablet.pull(`?since=${version}`)).toEqual([]);

      // A load that starts after the delete does not list the tombstone.
      const fresh: string[] = [];
      cursor = null;
      do {
        const next: request.Response = await page(cursor ?? undefined);
        fresh.push(...(next.body.data.lots as VaultLot[]).map((l) => l.lotId));
        cursor = next.body.data.nextCursor;
      } while (cursor);
      expect(fresh).toEqual(['umbreon-2026', 'eevee-reverse', 'charizard-slab', 'luffy-1']);

      const bad = await page('7:x:1');
      expect(bad.status).toBe(400);
      expect(bad.body.code).toBe('invalid_request');
    });

    it('tells a device that is ahead of the server to reload, and refuses its writes', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);

      const ahead = await request(app).get('/api/portfolio/vault/lots?since=40').set(mira.auth);
      expect(ahead.body.data).toMatchObject({ resyncRequired: true, since: null, version: 1 });
      expect(ahead.body.data.lots).toHaveLength(5);

      const write = rejected(
        await phone.send([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'x' } }], {
          baseVersion: 40,
        })
      );
      expect(write).toMatchObject({
        code: 'base_version_ahead',
        retryable: false,
        serverVersion: 1,
      });
    });

    it('refuses writes that carry the epoch from before a restore', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const before = (await request(app).get('/api/portfolio/vault/state').set(mira.auth)).body.data
        .epoch as string;

      const good = await phone.post({
        epoch: before,
        mutations: [phone.next([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'a' } }])],
      });
      expect(good.body.data.results[0].status).toBe('applied');

      expect(await service.rotateVaultEpoch(mira.id)).toBe(1);
      const stale = await phone.post({
        epoch: before,
        mutations: [phone.next([{ type: 'lot.update', lotId: 'luffy-1', patch: { notes: 'b' } }])],
      });
      expect(stale.body.data.results[0]).toMatchObject({
        status: 'rejected',
        code: 'epoch_mismatch',
      });
      expect(stale.body.data.epoch).not.toBe(before);
      expect(byId(await phone.pull()).get('luffy-1')!.notes).toBe('a');
    });

    it('previews a batch without changing anything', async () => {
      const mira = await createUser(db, 'mira');
      const phone = await seedCollection(mira);
      const preview = phone.next([
        { type: 'lot.create', lot: lot({ lotId: 'guest-1', quantity: 4 }) },
        { type: 'lot.create', lot: lot({ lotId: 'luffy-1', game: 'onepiece' }) },
      ]);
      const split = [
        { ...preview, ops: [preview.ops[0]] },
        { ...preview, mutationId: 'preview-2', seq: preview.seq + 1, ops: [preview.ops[1]] },
      ];
      const res = await phone.post({ dryRun: true, mutations: split });
      expect(res.status).toBe(200);
      expect(res.body.data.dryRun).toBe(true);
      expect(res.body.data.results.map((r: VaultMutationResult) => r.status)).toEqual([
        'applied',
        'conflict',
      ]);
      expect(res.body.data.results[1].conflicts[0].code).toBe('lot_exists');

      expect((await phone.pull()).length).toBe(5);
      expect(phone.version).toBe(1);
      expect(await tableCount(db, 'vault_mutations')).toBe(1);
      // The preview used no sequence number: the real write goes through with the same one.
      const real = await phone.deliver([split[0]]);
      expect(real.results[0].status).toBe('applied');
    });
  });

  describe('portfolio figures', () => {
    it('states the brief fixture exactly: $180 market, $120 comparable, $40 basis, $80 gain on two copies', async () => {
      const mira = await createUser(db, 'mira');
      const phone = device(mira, 'phone');
      const at60 = { unitCents: 6000, source: 'test', asOf: '2026-12-18' };
      for (const id of ['fx-paid', 'fx-gift', 'fx-unknown']) quotes.set(id, at60);
      applied(
        await phone.send([
          {
            type: 'lot.create',
            lot: lot({
              lotId: 'paid',
              cardId: 'fx-paid',
              cost: { state: 'known', unitCents: 4000 },
            }),
          },
          {
            type: 'lot.create',
            lot: lot({
              lotId: 'gift',
              cardId: 'fx-gift',
              cost: { state: 'known', unitCents: 0 },
              acquisition: 'gift',
            }),
          },
          { type: 'lot.create', lot: lot({ lotId: 'unknown', cardId: 'fx-unknown' }) },
        ])
      );

      const res = await request(app).get('/api/portfolio/vault/stats').set(mira.auth);
      expect(res.status).toBe(200);
      expect(res.body.data.stats).toMatchObject({
        lots: 3,
        copies: 3,
        marketValueCents: 18000,
        comparableMarketValueCents: 12000,
        knownBasisCents: 4000,
        unrealizedCents: 8000,
        comparableCopies: 2,
        costKnownCopies: 2,
        costUnknownCopies: 1,
        costUnverifiedCopies: 0,
        unquotedCopies: 0,
      });

      // The three states come back from the server exactly as they went in.
      const lots = byId(await phone.pull());
      expect(lots.get('paid')!.cost).toEqual({ state: 'known', unitCents: 4000 });
      expect(lots.get('gift')!.cost).toEqual({ state: 'known', unitCents: 0 });
      expect(lots.get('unknown')!.cost).toEqual({ state: 'unknown' });
    });

    it('never counts a missing quote as a $0 holding or a loss', async () => {
      const mira = await createUser(db, 'mira');
      const phone = device(mira, 'phone');
      quotes.set('quoted', { unitCents: 6000, source: 'test', asOf: null });
      quotes.set('zero-quote', { unitCents: 0, source: 'test', asOf: null });
      applied(
        await phone.send([
          {
            type: 'lot.create',
            lot: lot({ lotId: 'a', cardId: 'quoted', cost: { state: 'known', unitCents: 4000 } }),
          },
          {
            type: 'lot.create',
            lot: lot({ lotId: 'b', cardId: 'no-quote', cost: { state: 'known', unitCents: 9000 } }),
          },
          {
            type: 'lot.create',
            lot: lot({
              lotId: 'c',
              cardId: 'zero-quote',
              cost: { state: 'known', unitCents: 500 },
            }),
          },
        ])
      );
      const stats = (await request(app).get('/api/portfolio/vault/stats').set(mira.auth)).body.data
        .stats;
      expect(stats).toMatchObject({
        marketValueCents: 6000,
        quotedCopies: 1,
        unquotedCopies: 2,
        knownBasisCents: 13500,
        comparableBasisCents: 4000,
        unrealizedCents: 2000,
      });
      const unquoted = stats.holdings.find((h: { lotId: string }) => h.lotId === 'b');
      expect(unquoted).toMatchObject({
        quote: null,
        marketValueCents: null,
        unrealizedCents: null,
      });

      const legacy = (await request(app).get('/api/portfolio/stats').set(mira.auth)).body.data
        .stats;
      expect(legacy).toMatchObject({ totalValue: 60, totalInvestment: 135, profitLoss: 20 });
      expect(legacy.topLosers).toEqual([]);
      expect(
        legacy.holdings.find((h: { card_id: string }) => h.card_id === 'no-quote')
      ).toMatchObject({
        marketPrice: null,
        marketValue: null,
        unrealizedPnl: null,
        priceSource: 'none',
      });

      const perGame = await request(app)
        .get('/api/portfolio/vault/stats?game=onepiece')
        .set(mira.auth);
      expect(perGame.body.data).toMatchObject({
        game: 'onepiece',
        stats: { copies: 0, marketValueCents: 0 },
      });
    });
  });
});

describe('two processes on one database file', () => {
  it('answers 503 and writes nothing when another process moved the account on mid-request', async () => {
    const db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    const mira = await createUser(db, 'mira');
    let racing = false;
    const service = new PortfolioService(db, {
      // The clock is read once the change is decided and before it is written:
      // the moment a second process would have to slip in.
      now: () => {
        if (racing) {
          racing = false;
          db.run('UPDATE vault_accounts SET version = version + 1 WHERE user_id = ?', [mira.id]);
        }
        return new Date('2026-12-18T09:00:00.000Z');
      },
    });
    const app = buildApp(service);
    const send = (seq: number, baseVersion: number, lotId: string) =>
      request(app)
        .post('/api/portfolio/vault/mutations')
        .set(mira.auth)
        .send({
          mutations: [
            {
              mutationId: `m-${lotId}`,
              deviceId: 'phone',
              seq,
              baseVersion,
              ops: [{ type: 'lot.create', lot: lot({ lotId }) }],
            },
          ],
        });

    expect((await send(1, 0, 'first')).body.data.results[0].status).toBe('applied');
    racing = true;
    const raced = await send(2, 1, 'second');
    expect(raced.status).toBe(503);
    expect(raced.body).toMatchObject({ success: false, code: 'busy' });
    expect(raced.headers['retry-after']).toBe('1');
    expect(await allDbRows(db, 'SELECT lot_id FROM vault_lots')).toEqual([{ lot_id: 'first' }]);

    // The same request sent again lands on the account as it now is.
    const retried = await send(2, 1, 'second');
    expect(retried.body.data.results[0]).toMatchObject({ status: 'applied', version: 3 });
    await closeDatabase(db);
  });
});
