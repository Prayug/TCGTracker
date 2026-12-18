/**
 * The app's own vault client (src/features/vault/sync/vaultClient.ts) driven
 * against the real router and an in-memory database. The client's unit tests
 * use a fake server; this suite is the check that the two halves agree.
 *
 * The client is loaded by path at run time so the backend type-check does not
 * take frontend sources into its program.
 */
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import type {
  VaultLot,
  VaultLotInput,
  VaultLotListResponse,
  VaultLotOperation,
  VaultMutationBatchRequest,
  VaultMutationBatchResponse,
  VaultQuote,
  VaultStatsResponse,
} from '@tcgtracker/shared';
import { PortfolioService } from '../../services/portfolioService';
import {
  buildApp,
  closeDatabase,
  countingIds,
  createLegacySchema,
  createUser,
  openDatabase,
  runVaultMigrations,
  tickingClock,
} from '../portfolio.testHarness';
import type { TestUser } from '../portfolio.testHarness';

jest.setTimeout(60_000);

interface ClientConflict {
  id: string;
  source: string;
  conflicts: Array<{ code: string; lotId: string | null }>;
  localLots: VaultLot[];
}
/** The part of the client's surface this suite uses. */
interface Client {
  applyTransaction(input: { ops: VaultLotOperation[]; kind?: string; label?: string }): {
    mutationId: string;
    lots: VaultLot[];
  };
  undo(mutationId: string): void;
  addLot(lot: Omit<VaultLotInput, 'lotId'> & { lotId?: string }): VaultLot;
  updateLot(lotId: string, patch: Record<string, unknown>): VaultLot;
  removeLot(lotId: string): { mutationId: string };
  sellLot(lotId: string, sale: Record<string, unknown>): { mutationId: string };
  getLots(game?: 'pokemon' | 'onepiece'): VaultLot[];
  getAllLots(): VaultLot[];
  getLot(lotId: string): VaultLot | null;
  getOutbox(): unknown[];
  getConflicts(): ClientConflict[];
  getStatus(): { phase: string; pending: number; conflicts: number; lastError: string | null };
  guestImportPreview(): {
    waiting: boolean;
    ready: boolean;
    games: Record<string, { new: number; matching: number; conflicting: number }>;
  };
  confirmGuestImport(): { added: number; matching: number; conflicting: number };
  resolveConflict(id: string, choice: 'keep_server' | 'keep_mine'): void;
  sync(): Promise<unknown>;
  dispose(): void;
}
type ClientCtor = new (options: {
  storage: unknown;
  api: unknown;
  getAccountId: () => string | number | null;
  newId: (prefix: string) => string;
}) => Client;

const clientPath = '../../../../src/features/vault/sync/vaultClient';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

/** A failed request shaped the way axios reports it. */
function httpError(status: number, data: unknown): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data },
  });
}

const UMBREON = { id: 'swsh7-215', name: 'Umbreon VMAX' };
/** One $40 purchase, one confirmed $0 gift, one unknown, all marked at $60. */
const BRIEF_FIGURES = {
  copies: 3,
  marketValueCents: 18000,
  comparableCopies: 2,
  comparableMarketValueCents: 12000,
  knownBasisCents: 4000,
  comparableBasisCents: 4000,
  unrealizedCents: 8000,
  costUnknownCopies: 1,
};

function lot(partial: Partial<VaultLotInput> & { lotId: string }): VaultLotInput {
  return {
    game: 'pokemon',
    cardId: UMBREON.id,
    cardName: UMBREON.name,
    condition: 'near-mint',
    quantity: 1,
    cost: { state: 'unknown' },
    card: UMBREON,
    ...partial,
  };
}

const stable = (l: VaultLot) => ({
  lotId: l.lotId,
  game: l.game,
  cardId: l.cardId,
  variant: l.variant,
  condition: l.condition,
  quantity: l.quantity,
  cost: l.cost,
  acquisition: l.acquisition,
  acquiredAt: l.acquiredAt,
  notes: l.notes,
  grade: l.grade,
  links: l.links.filter((x) => !x.removedAt).map((x) => [x.linkId, x.kind, x.ref]),
  sales: l.sales.map((s) => [s.saleId, s.quantity, s.unitPriceCents, s.realizedCents]),
  deleted: l.deletedAt !== null,
});
const byId = (lots: VaultLot[]) =>
  Object.fromEntries(
    lots.map((l) => [l.lotId, stable(l)] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  );

describe('the app vault client against the real vault router', () => {
  let db: sqlite3.Database;
  let app: ReturnType<typeof buildApp>;
  let quotes: Map<string, VaultQuote>;
  let VaultClient: ClientCtor;
  const clients: Client[] = [];
  let deviceCount = 0;

  beforeAll(async () => {
    VaultClient = ((await import(clientPath)) as { VaultClient: ClientCtor }).VaultClient;
  });

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    quotes = new Map();
    const service = new PortfolioService(db, {
      now: tickingClock(),
      newId: countingIds(),
      resolveQuote: async (l) => quotes.get(l.cardId) ?? null,
    });
    app = buildApp(service);
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      await settle(client);
      client.dispose();
    }
    await closeDatabase(db);
  });

  function device(storage = memoryStorage()) {
    const session = { user: null as TestUser | null };
    const link = {
      online: true,
      loseNextAck: false,
      sends: 0,
      async sendMutations(body: VaultMutationBatchRequest): Promise<VaultMutationBatchResponse> {
        if (!link.online || !session.user) throw new Error('Network Error');
        link.sends += 1;
        const res = await request(app)
          .post('/api/portfolio/vault/mutations')
          .set(session.user.auth)
          .send(body);
        if (link.loseNextAck) {
          link.loseNextAck = false;
          throw new Error('Network Error');
        }
        if (res.status !== 200) throw httpError(res.status, res.body);
        return res.body.data as VaultMutationBatchResponse;
      },
      async fetchLots(query: Record<string, unknown>): Promise<VaultLotListResponse> {
        if (!link.online || !session.user) throw new Error('Network Error');
        const res = await request(app)
          .get('/api/portfolio/vault/lots')
          .query(query)
          .set(session.user.auth);
        if (res.status !== 200) throw httpError(res.status, res.body);
        return res.body.data as VaultLotListResponse;
      },
    };
    deviceCount += 1;
    const tag = `dev${deviceCount}`;
    let n = 0;
    const open = () => {
      const client = new VaultClient({
        storage,
        api: link,
        getAccountId: () => session.user?.id ?? null,
        newId: (prefix) => `${prefix}-${tag}-${(n += 1)}`,
      });
      clients.push(client);
      return client;
    };
    return { session, link, storage, open, client: open() };
  }

  async function settle(client: Client) {
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setTimeout(r, 0));
      await client.sync();
    }
  }

  async function serverLots(user: TestUser): Promise<VaultLot[]> {
    const res = await request(app)
      .get('/api/portfolio/vault/lots?includeDeleted=true&limit=1000')
      .set(user.auth);
    expect(res.status).toBe(200);
    return res.body.data.lots as VaultLot[];
  }

  async function serverStats(user: TestUser, game?: string): Promise<VaultStatsResponse> {
    const res = await request(app)
      .get(`/api/portfolio/vault/stats${game ? `?game=${game}` : ''}`)
      .set(user.auth);
    expect(res.status).toBe(200);
    return res.body.data as VaultStatsResponse;
  }

  it('carries the brief scenario end to end with nothing lost and nothing leaked', async () => {
    const alice = await createUser(db, 'alice');
    const bob = await createUser(db, 'bob');
    const phone = device();

    // Guest snapshot, then sign in to a brand-new account: it is taken automatically.
    phone.client.addLot(lot({ lotId: 'guest-1', cardId: 'swsh7-95', cardName: 'Umbreon V' }));
    phone.session.user = alice;
    await settle(phone.client);
    expect(byId(await serverLots(alice))).toHaveProperty('guest-1');

    // Two purchases of one printing, a reverse copy, a slab, a One Piece holding: one bundle.
    const bundle = phone.client.applyTransaction({
      kind: 'bundle',
      label: 'Card show',
      ops: [
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'buy-1',
            quantity: 3,
            cost: { state: 'known', unitCents: 4000 },
            acquiredAt: '2025-06-10',
            notes: 'first',
            links: [
              { linkId: 'img-1', kind: 'image', ref: 'scan:front' },
              { linkId: 'pocket-1', kind: 'binder_pocket', ref: 'binder:7/slot:4' },
            ],
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'buy-2',
            cost: { state: 'known', unitCents: 6500 },
            acquiredAt: '2026-02-20',
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'reverse-1',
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
            lotId: 'slab-1',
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
            cost: { state: 'known', unitCents: 2400 },
            card: { id: 'OP05-119', name: 'Monkey.D.Luffy' },
          }),
        },
      ],
    });
    expect(bundle.lots).toHaveLength(5);
    await settle(phone.client);
    const seeded = byId(await serverLots(alice));
    expect(Object.keys(seeded)).toHaveLength(6);

    // Partial sale: 1 of 3 at $60 on a $40 basis is a $20.00 realized gain.
    phone.client.sellLot('buy-1', {
      saleId: 'sale-1',
      quantity: 1,
      unitPriceCents: 6000,
      soldAt: '2026-03-01T00:00:00.000Z',
    });
    // A second tab on the same storage edits only a Pokemon note.
    const tab = phone.open();
    tab.updateLot('buy-2', { notes: 'second purchase' });
    await settle(phone.client);
    await settle(tab);

    // Lost acknowledgement, then replay: exactly one effect.
    phone.link.loseNextAck = true;
    phone.client.updateLot('reverse-1', { quantity: 2 });
    await settle(phone.client);
    expect(phone.client.getOutbox()).toHaveLength(0);

    // Offline add, then reconnect.
    phone.link.online = false;
    phone.client.addLot(
      lot({ lotId: 'offline-1', cardId: 'swsh7-18', cardName: 'Flareon VMAX', notes: 'offline' })
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(phone.client.getOutbox()).toHaveLength(1);
    phone.link.online = true;
    await settle(phone.client);

    // An old client syncing only Pokemon must not touch One Piece or open lots.
    const legacy = await request(app)
      .post('/api/portfolio/sync')
      .set(alice.auth)
      .send({ cards: [] });
    expect(legacy.status).toBeLessThan(500);

    // Sign out and back in.
    phone.session.user = null;
    expect(phone.client.getLots()).toHaveLength(0);
    phone.session.user = alice;
    await settle(phone.client);

    const server = byId(await serverLots(alice));
    expect(byId(phone.client.getAllLots())).toEqual(server);
    expect(phone.client.getStatus()).toMatchObject({ phase: 'synced', pending: 0, conflicts: 0 });
    expect(server['buy-1']).toMatchObject({
      quantity: 2,
      cost: { state: 'known', unitCents: 4000 },
      acquiredAt: '2025-06-10',
      notes: 'first',
      sales: [['sale-1', 1, 6000, 2000]],
      links: [
        ['img-1', 'image', 'scan:front'],
        ['pocket-1', 'binder_pocket', 'binder:7/slot:4'],
      ],
    });
    expect(server['buy-2']).toMatchObject({
      quantity: 1,
      cost: { state: 'known', unitCents: 6500 },
      acquiredAt: '2026-02-20',
      notes: 'second purchase',
    });
    expect(server['reverse-1']).toMatchObject({
      quantity: 2,
      variant: 'reverseHolofoil',
      cost: { state: 'known', unitCents: 0 },
      acquisition: 'gift',
    });
    expect(server['slab-1']).toMatchObject({
      cost: { state: 'legacy_unverified', unitCents: 900000 },
      grade: { company: 'PSA', grade: '9', certNumber: '12345678' },
      links: [['report-1', 'grading_report', 'grading:grade-1']],
    });
    expect(server['luffy-1']).toMatchObject({ game: 'onepiece', quantity: 2 });
    expect(server['guest-1']).toMatchObject({ cost: { state: 'unknown' }, deleted: false });
    expect(server['offline-1']).toMatchObject({ notes: 'offline' });
    expect(Object.keys(server)).toHaveLength(7);

    // User B on the same device and on the server never sees A's data.
    phone.session.user = bob;
    await settle(phone.client);
    expect(phone.client.getAllLots()).toHaveLength(0);
    expect(await serverLots(bob)).toHaveLength(0);
    expect(phone.storage.getItem('tcg_vault_cards_pokemon')).toBe('[]');
    expect(phone.storage.getItem('tcg_vault_cards_onepiece')).toBe('[]');
    phone.session.user = alice;
    await settle(phone.client);
    expect(byId(phone.client.getAllLots())).toEqual(server);
  });

  it('returns a stale edit from a second device as a conflict, keeps both sides and settles it', async () => {
    const alice = await createUser(db, 'alice');
    const phone = device();
    const laptop = device();
    phone.session.user = alice;
    laptop.session.user = alice;
    phone.client.addLot(lot({ lotId: 'shared-1', notes: 'original' }));
    await settle(phone.client);
    await settle(laptop.client);
    expect(laptop.client.getLot('shared-1')?.notes).toBe('original');

    laptop.link.online = false;
    phone.client.updateLot('shared-1', { notes: 'from phone' });
    await settle(phone.client);
    laptop.client.updateLot('shared-1', { notes: 'from laptop' });
    laptop.client.addLot(lot({ lotId: 'laptop-1', cardId: 'swsh7-18', cardName: 'Flareon VMAX' }));
    laptop.link.online = true;
    await settle(laptop.client);

    const conflicts = laptop.client.getConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].conflicts[0]).toMatchObject({ code: 'lot_changed', lotId: 'shared-1' });
    expect(conflicts[0].localLots[0].notes).toBe('from laptop');
    expect(laptop.client.getLot('shared-1')?.notes).toBe('from phone');
    expect(byId(await serverLots(alice))['laptop-1']).toBeDefined();

    laptop.client.resolveConflict(conflicts[0].id, 'keep_mine');
    await settle(laptop.client);
    await settle(phone.client);
    expect(laptop.client.getConflicts()).toHaveLength(0);
    expect(byId(await serverLots(alice))['shared-1'].notes).toBe('from laptop');
    expect(byId(phone.client.getAllLots())).toEqual(byId(await serverLots(alice)));
    expect(byId(laptop.client.getAllLots())).toEqual(byId(await serverLots(alice)));
  });

  it('undoes a whole bundle on the server, and a scoped delete never reaches the other game', async () => {
    const alice = await createUser(db, 'alice');
    const phone = device();
    phone.session.user = alice;
    phone.client.addLot(lot({ lotId: 'keep-1', quantity: 4 }));
    phone.client.addLot(
      lot({ lotId: 'op-1', game: 'onepiece', cardId: 'OP01-001', cardName: 'Zoro', card: null })
    );
    await settle(phone.client);

    const trade = phone.client.applyTransaction({
      kind: 'trade',
      label: 'Trade',
      ops: [
        {
          type: 'lot.sell',
          lotId: 'keep-1',
          sale: { saleId: 't-1', quantity: 1, unitPriceCents: 0, soldAt: '2026-12-01T00:00:00Z' },
        },
        {
          type: 'lot.create',
          lot: lot({ lotId: 'got-1', cardId: 'swsh7-18', cardName: 'Flareon VMAX' }),
        },
      ],
    });
    await settle(phone.client);
    expect(byId(await serverLots(alice))['keep-1'].quantity).toBe(3);

    phone.client.undo(trade.mutationId);
    await settle(phone.client);
    const after = byId(await serverLots(alice));
    expect(after['keep-1']).toMatchObject({ quantity: 4, deleted: false });
    expect(after['got-1']?.deleted ?? true).toBe(true);
    expect(
      phone.client
        .getLots()
        .map((l) => l.lotId)
        .sort()
    ).toEqual(['keep-1', 'op-1']);
    expect(phone.client.getStatus()).toMatchObject({ phase: 'synced', conflicts: 0 });

    phone.client.removeLot('keep-1');
    await settle(phone.client);
    const final = byId(await serverLots(alice));
    expect(final['keep-1'].deleted).toBe(true);
    expect(final['op-1']).toMatchObject({ game: 'onepiece', deleted: false, quantity: 1 });
    expect(byId(phone.client.getAllLots())).toEqual(final);
  });

  it('shows a preview instead of replacing anything when the account already has lots', async () => {
    const alice = await createUser(db, 'alice');
    const laptop = device();
    laptop.session.user = alice;
    laptop.client.addLot(lot({ lotId: 'account-1', notes: 'on the account' }));
    await settle(laptop.client);

    const phone = device();
    phone.client.addLot(lot({ lotId: 'guest-poke', cardId: 'swsh7-18', cardName: 'Flareon VMAX' }));
    phone.client.addLot(
      lot({ lotId: 'guest-op', game: 'onepiece', cardId: 'OP01-001', cardName: 'Zoro', card: null })
    );
    phone.session.user = alice;
    await settle(phone.client);

    const preview = phone.client.guestImportPreview();
    expect(preview).toMatchObject({ waiting: true, ready: true });
    expect(preview.games.pokemon).toEqual({ new: 1, matching: 0, conflicting: 0 });
    expect(preview.games.onepiece).toEqual({ new: 1, matching: 0, conflicting: 0 });
    // Nothing was sent, nothing local was replaced, the account's lot is visible.
    expect(Object.keys(byId(await serverLots(alice)))).toEqual(['account-1']);
    expect(phone.client.getLots().map((l) => l.lotId)).toEqual(['account-1']);

    expect(phone.client.confirmGuestImport()).toEqual({ added: 2, matching: 0, conflicting: 0 });
    await settle(phone.client);
    expect(Object.keys(byId(await serverLots(alice)))).toEqual([
      'account-1',
      'guest-op',
      'guest-poke',
    ]);
  });

  it('never lets a change the server would refuse block the changes behind it', async () => {
    const alice = await createUser(db, 'alice');
    const phone = device();
    phone.session.user = alice;
    phone.client.addLot(lot({ lotId: 'good-1' }));
    await settle(phone.client);

    // Notes longer than the contract allows: refused on the device, nothing queued.
    let refused: unknown = null;
    try {
      phone.client.addLot(lot({ lotId: 'bad-1', notes: 'x'.repeat(5001) }));
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ name: 'VaultLocalError', code: 'invalid' });
    expect(phone.client.getLot('bad-1')).toBeNull();
    expect(phone.client.getOutbox()).toHaveLength(0);

    phone.client.addLot(lot({ lotId: 'good-2', notes: 'after' }));
    await settle(phone.client);
    expect(Object.keys(byId(await serverLots(alice)))).toEqual(['good-1', 'good-2']);
    expect(phone.client.getStatus()).toMatchObject({ phase: 'synced', pending: 0 });
  });

  it('sets aside a queued change the server refuses and still delivers the ones behind it', async () => {
    const alice = await createUser(db, 'alice');
    const phone = device();
    phone.session.user = alice;
    phone.client.addLot(lot({ lotId: 'good-1', notes: 'kept' }));
    await settle(phone.client);

    // A change queued by an older build that this server will not take.
    phone.link.online = false;
    phone.client.updateLot('good-1', { notes: 'edited' });
    phone.client.addLot(lot({ lotId: 'good-2' }));
    const key = `tcg_vault_lots_v1:u${alice.id}`;
    const state = JSON.parse(phone.storage.getItem(key) as string);
    state.outbox[0].ops[0].patch.notes = 'x'.repeat(5001);
    phone.storage.setItem(key, JSON.stringify(state));
    phone.link.online = true;
    await settle(phone.client);

    const server = byId(await serverLots(alice));
    expect(Object.keys(server)).toEqual(['good-1', 'good-2']);
    expect(server['good-1'].notes).toBe('kept');
    expect(phone.client.getOutbox()).toHaveLength(0);
    const conflicts = phone.client.getConflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ source: 'rejected' });
    expect(conflicts[0].localLots[0].notes).toBe('edited');
    expect(byId(phone.client.getAllLots())).toEqual(server);
  });

  it('gives the brief figures for lots the client created: $180, $120, $40, $80 on two copies', async () => {
    const alice = await createUser(db, 'alice');
    const phone = device();
    phone.session.user = alice;
    phone.client.addLot(lot({ lotId: 'paid', cost: { state: 'known', unitCents: 4000 } }));
    phone.client.addLot(
      lot({ lotId: 'gift', cost: { state: 'known', unitCents: 0 }, acquisition: 'gift' })
    );
    phone.client.addLot(lot({ lotId: 'unknown' }));
    await settle(phone.client);
    quotes.set(UMBREON.id, { unitCents: 6000, asOf: '2026-12-17', source: 'fixture' });

    const { stats } = await serverStats(alice);
    expect(stats).toMatchObject(BRIEF_FIGURES);
  });
});
