import { describe, expect, it } from 'vitest';
import {
  knownCost,
  parseVaultMutationBatch,
  summarizeVaultLots,
  UNKNOWN_COST,
} from '@tcgtracker/shared';
import type { VaultLot, VaultLotInput, VaultMutationBatchRequest } from '@tcgtracker/shared';
import { VaultClient, VaultLocalError } from '../vaultClient';
import type { VaultSyncApi } from '../vaultClient';
import { FakeVaultServer, memoryStorage } from './fakeVaultServer';

const UMBREON = { id: 'swsh7-215', name: 'Umbreon VMAX', images: { small: 'u.png' }, hp: '310' };
const LUFFY = { id: 'OP05-119', name: 'Monkey.D.Luffy', cardColor: 'Purple' };

function lot(partial: Partial<VaultLotInput> & { lotId: string }): VaultLotInput {
  return {
    game: 'pokemon',
    cardId: UMBREON.id,
    cardName: UMBREON.name,
    condition: 'near-mint',
    quantity: 1,
    cost: UNKNOWN_COST,
    card: UMBREON,
    ...partial,
  };
}

function device(server: FakeVaultServer, storage = memoryStorage()) {
  const session = { user: null as string | null };
  const link = server.connect(() => session.user as string);
  let n = 0;
  const tag = Math.random().toString(36).slice(2, 7);
  const open = (api: VaultSyncApi = link) =>
    new VaultClient({
      storage,
      api,
      getAccountId: () => session.user,
      newId: (prefix) => `${prefix}-${tag}-${(n += 1)}`,
    });
  return { session, link, storage, open, client: open() };
}

/** Let queued background syncs finish. */
async function settle(client: VaultClient) {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await client.sync();
  }
}

const view = (storage: Storage, game: 'pokemon' | 'onepiece') =>
  JSON.parse(storage.getItem(`tcg_vault_cards_${game}`) ?? '[]') as Array<Record<string, unknown>>;

const stable = (l: VaultLot) => ({
  lotId: l.lotId,
  game: l.game,
  cardId: l.cardId,
  variant: l.variant,
  condition: l.condition,
  quantity: l.quantity,
  cost: l.cost,
  acquiredAt: l.acquiredAt,
  notes: l.notes,
  grade: l.grade,
  links: l.links.filter((x) => !x.removedAt).map((x) => [x.kind, x.ref]),
  sales: l.sales.map((s) => [s.saleId, s.quantity, s.unitPriceCents, s.realizedCents]),
  deleted: l.deletedAt !== null,
});

describe('loss paths of the old client', () => {
  it('a change that carries only one game never removes the other game', async () => {
    const server = new FakeVaultServer();
    const d = device(server);
    d.session.user = 'a';
    d.client.addLot(lot({ lotId: 'p1', cost: knownCost(4000) }));
    d.client.addLot(
      lot({ lotId: 'o1', game: 'onepiece', cardId: LUFFY.id, cardName: LUFFY.name, card: LUFFY })
    );
    await settle(d.client);

    // What the old code did: push the active game's array as if it were the vault.
    const pokemonOnly = view(d.storage, 'pokemon').map((e) => ({ ...e, notes: 'edited' }));
    d.client.upsertLegacyEntries(pokemonOnly);
    await settle(d.client);

    expect(server.lot('a', 'o1')).toMatchObject({ deletedAt: null, quantity: 1, game: 'onepiece' });
    expect(server.lot('a', 'p1')).toMatchObject({ notes: 'edited', deletedAt: null });
    expect(view(d.storage, 'onepiece')).toHaveLength(1);
  });

  it('an empty or partial list is never a deletion', async () => {
    const server = new FakeVaultServer();
    const d = device(server);
    d.session.user = 'a';
    d.client.addLot(lot({ lotId: 'p1' }));
    d.client.addLot(lot({ lotId: 'p2' }));
    await settle(d.client);
    expect(d.client.upsertLegacyEntries([])).toBeNull();
    d.client.upsertLegacyEntries([view(d.storage, 'pokemon')[0]]);
    await settle(d.client);
    expect(server.lots('a').filter((l) => !l.deletedAt)).toHaveLength(2);
    // Another writer blanking the array does not delete either: the view is rebuilt.
    d.storage.setItem('tcg_vault_cards_pokemon', '[]');
    d.client.ensureProjection();
    expect(view(d.storage, 'pokemon')).toHaveLength(2);
    d.storage.removeItem('tcg_vault_cards_pokemon');
    d.client.ensureProjection();
    expect(view(d.storage, 'pokemon')).toHaveLength(2);
  });

  it('signing in to an account that has rows does not replace local lots', async () => {
    const server = new FakeVaultServer();
    const other = device(server);
    other.session.user = 'a';
    other.client.addLot(lot({ lotId: 'server-1', cost: knownCost(1000) }));
    other.client.addLot(lot({ lotId: 'shared', notes: 'account copy' }));
    await settle(other.client);

    const d = device(server);
    d.client.addLot(lot({ lotId: 'guest-1', cost: knownCost(0), acquisition: 'gift' }));
    d.client.addLot(lot({ lotId: 'shared', notes: 'guest copy' }));
    d.client.addLot(
      lot({
        lotId: 'guest-op',
        game: 'onepiece',
        cardId: LUFFY.id,
        cardName: LUFFY.name,
        card: LUFFY,
      })
    );
    expect(view(d.storage, 'pokemon')).toHaveLength(2);

    d.session.user = 'a';
    await settle(d.client);

    const preview = d.client.guestImportPreview();
    expect(preview).toMatchObject({ waiting: true, ready: true, total: 3 });
    expect(preview.games.pokemon).toEqual({ new: 1, matching: 0, conflicting: 1 });
    expect(preview.games.onepiece).toEqual({ new: 1, matching: 0, conflicting: 0 });
    // Nothing merged yet, nothing sent, nothing lost; export works before any merge.
    expect(server.lots('a')).toHaveLength(2);
    const exported = JSON.parse(d.client.exportAll());
    expect(exported.guest.lots.map((l: VaultLot) => l.lotId).sort()).toEqual([
      'guest-1',
      'guest-op',
      'shared',
    ]);

    expect(d.client.confirmGuestImport()).toEqual({ added: 2, matching: 0, conflicting: 1 });
    await settle(d.client);
    expect(
      server
        .lots('a')
        .map((l) => l.lotId)
        .sort()
    ).toEqual(['guest-1', 'guest-op', 'server-1', 'shared']);
    expect(server.lot('a', 'guest-1')?.cost).toEqual({ state: 'known', unitCents: 0 });
    expect(server.lot('a', 'shared')?.notes).toBe('account copy');
    const conflict = d.client.getConflicts()[0];
    expect(conflict).toMatchObject({ source: 'guest_import' });
    expect(conflict.localLots[0].notes).toBe('guest copy');
    expect(d.client.snapshots().some((s) => s.reason === 'pre_merge')).toBe(true);

    // Keeping the guest copy adds it beside the account's, under its own id.
    d.client.resolveConflict(conflict.id, 'keep_mine');
    await settle(d.client);
    expect(server.lots('a').filter((l) => l.notes === 'guest copy')).toHaveLength(1);
    expect(server.lot('a', 'shared')?.notes).toBe('account copy');
    expect(d.client.guestImportPreview().waiting).toBe(false);
  });

  it('a new account takes the guest vault without asking, and declining keeps it for the guest', async () => {
    const server = new FakeVaultServer();
    const d = device(server);
    d.client.addLot(lot({ lotId: 'g1' }));
    d.session.user = 'fresh';
    await settle(d.client);
    expect(server.lots('fresh').map((l) => l.lotId)).toEqual(['g1']);

    const e = device(server);
    e.client.addLot(lot({ lotId: 'g2' }));
    e.session.user = 'fresh';
    await settle(e.client);
    e.client.dismissGuestImport();
    expect(e.client.guestImportPreview().waiting).toBe(false);
    expect(server.lot('fresh', 'g2')).toBeUndefined();
    e.session.user = null;
    expect(e.client.getLots().map((l) => l.lotId)).toEqual(['g2']);
  });

  it('two purchases of the same card and condition stay two lots', () => {
    const d = device(new FakeVaultServer());
    d.client.addLot(lot({ lotId: 'a', cost: knownCost(4000), acquiredAt: '2026-01-05' }));
    d.client.addLot(lot({ lotId: 'b', cost: knownCost(5500), acquiredAt: '2026-03-09' }));
    const entries = view(d.storage, 'pokemon');
    expect(entries.map((e) => [e.id, e.purchasePrice, e.purchaseDate])).toEqual([
      ['a', 40, '2026-01-05'],
      ['b', 55, '2026-03-09'],
    ]);
  });
});

describe('migration of the old local arrays', () => {
  it('keeps a snapshot and never drops an entry it cannot decode', () => {
    const d = device(new FakeVaultServer());
    const good = {
      id: 'v1',
      card: UMBREON,
      purchasePrice: 0,
      costKnown: false,
      quantity: 2,
      condition: 'raw',
      purchaseDate: '2025-05-01',
    };
    const zero = {
      id: 'v2',
      card: UMBREON,
      purchasePrice: 0,
      costKnown: true,
      quantity: 1,
      condition: 'raw',
      purchaseDate: '2025-05-02',
    };
    const unverified = {
      id: 'v3',
      card: UMBREON,
      purchasePrice: 61.5,
      quantity: 1,
      condition: 'raw',
      purchaseDate: '2025-05-03',
    };
    const broken = { id: 'v4', card: UMBREON, quantity: 'many' };
    d.storage.setItem('tcg_vault_cards', JSON.stringify([good, zero, unverified, broken, 'junk']));
    d.storage.setItem(
      'tcg_vault_cards_onepiece',
      JSON.stringify([
        {
          id: 'o1',
          card: LUFFY,
          purchasePrice: 3,
          costKnown: true,
          quantity: 1,
          condition: 'raw',
          purchaseDate: '2025-06-01',
        },
      ])
    );

    const lots = d.client.getLots();
    expect(lots.map((l) => [l.lotId, l.game, l.cost.state]).sort()).toEqual([
      ['o1', 'onepiece', 'known'],
      ['v1', 'pokemon', 'unknown'],
      ['v2', 'pokemon', 'known'],
      ['v3', 'pokemon', 'legacy_unverified'],
    ]);
    expect(d.client.getRecovery().map((r) => r.raw)).toEqual([broken, 'junk']);
    expect(view(d.storage, 'pokemon')).toHaveLength(5);
    expect(view(d.storage, 'pokemon')).toContainEqual(broken);
    const snapshot = d.client.snapshots().find((s) => s.reason === 'pre_migration');
    expect(JSON.parse((snapshot?.data as Record<string, string>).tcg_vault_cards)).toHaveLength(5);
    expect(d.storage.getItem('tcg_vault_cards')).toBeNull();
    // Reading again changes nothing.
    d.open().ensureProjection();
    expect(d.client.getLots()).toHaveLength(4);
    expect(d.client.getRecovery()).toHaveLength(2);
  });

  it('arrays filled by an old signed-in client are matched with the account, not pushed over it', async () => {
    const server = new FakeVaultServer();
    const first = device(server);
    first.session.user = 'a';
    first.client.addLot(lot({ lotId: 'v1', notes: 'server truth', cost: knownCost(900) }));
    await settle(first.client);

    const d = device(server);
    d.session.user = 'a';
    d.storage.setItem(
      'tcg_vault_cards_pokemon',
      JSON.stringify([
        {
          id: 'v1',
          card: UMBREON,
          purchasePrice: 0,
          quantity: 1,
          condition: 'near-mint',
          purchaseDate: '2025-01-01',
          game: 'pokemon',
        },
        {
          id: 'local-only',
          card: UMBREON,
          purchasePrice: 12,
          costKnown: true,
          quantity: 1,
          condition: 'raw',
          purchaseDate: '2025-01-02',
          game: 'pokemon',
        },
      ])
    );
    expect(d.client.getLots()).toHaveLength(2); // visible at once, even offline
    await settle(d.client);
    expect(server.lot('a', 'v1')).toMatchObject({ notes: 'server truth', cost: knownCost(900) });
    expect(d.client.getLot('v1')?.notes).toBe('server truth');
    // The lot the account lacks is not sent unasked, and not lost either.
    expect(server.lot('a', 'local-only')).toBeUndefined();
    const held = d.client.getConflicts();
    expect(held).toMatchObject([{ source: 'device_only', localLots: [{ lotId: 'local-only' }] }]);
    d.client.resolveConflict(held[0].id, 'keep_mine');
    await settle(d.client);
    expect(server.lot('a', 'local-only')?.cost).toEqual(knownCost(1200));
    expect(d.client.getStatus().phase).toBe('synced');
  });
});

describe('the first sync of a device the old site filled', () => {
  const entry = (id: string, cardId = UMBREON.id) => ({
    id,
    card: { ...UMBREON, id: cardId },
    purchasePrice: 12,
    costKnown: true,
    quantity: 1,
    condition: 'near-mint',
    purchaseDate: '2025-01-02',
    game: 'pokemon',
  });
  const held = (client: VaultClient) =>
    client
      .getConflicts()
      .filter((c) => c.source === 'device_only')
      .map((c) => c.localLots[0].lotId)
      .sort();
  const open = (server: FakeVaultServer) =>
    server
      .lots('a')
      .filter((l) => !l.deletedAt)
      .map((l) => l.lotId)
      .sort();

  /** An account whose server already holds `lots`, and a device with old arrays. */
  async function returning(lots: VaultLotInput[], entries: unknown[]) {
    const server = new FakeVaultServer();
    const other = device(server);
    other.session.user = 'a';
    for (const l of lots) other.client.addLot(l);
    await settle(other.client);
    const d = device(server);
    d.session.user = 'a';
    d.storage.setItem('tcg_vault_cards_pokemon', JSON.stringify(entries));
    return { server, d };
  }

  it('does not bring back holdings deleted on another device', async () => {
    const { server, d } = await returning(
      [lot({ lotId: 'kept' })],
      [entry('kept'), entry('gone-1', 'sv3-1'), entry('gone-2', 'sv3-2')]
    );
    await settle(d.client);
    expect(open(server)).toEqual(['kept']);
    expect(d.client.getLots().map((l) => l.lotId)).toEqual(['kept']);
    expect(held(d.client)).toEqual(['gone-1', 'gone-2']);
    expect(d.client.exportAll()).toContain('gone-1');

    // The decision survives a reload, and leaving them out is final.
    const reopened = d.open();
    await settle(reopened);
    expect(held(reopened)).toEqual(['gone-1', 'gone-2']);
    reopened.resolveDeviceOnly('keep_server');
    await settle(reopened);
    const again = d.open();
    await settle(again);
    expect(open(server)).toEqual(['kept']);
    expect(again.getStatus()).toMatchObject({ phase: 'synced', conflicts: 0 });
  });

  it('adds every held lot back when the collector asks for it', async () => {
    const { server, d } = await returning(
      [lot({ lotId: 'kept' })],
      [entry('kept'), entry('mine-1', 'sv3-1'), entry('mine-2', 'sv3-2')]
    );
    await settle(d.client);
    d.client.resolveDeviceOnly('keep_mine');
    await settle(d.client);
    expect(open(server)).toEqual(['kept', 'mine-1', 'mine-2']);
    expect(d.client.getStatus()).toMatchObject({ phase: 'synced', conflicts: 0 });
  });

  it('does not count a copy twice when the old site had merged two into one row', async () => {
    const { server, d } = await returning(
      [lot({ lotId: 'first', quantity: 2 })],
      [entry('first'), entry('second')]
    );
    await settle(d.client);
    expect(summarizeVaultLots(server.lots('a'), () => null).copies).toBe(2);
    expect(summarizeVaultLots(d.client.getAllLots(), () => null).copies).toBe(2);
    expect(d.client.getConflicts()[0].message).toContain('Your account holds 2 × this card');
  });

  it('does not refill an account that was emptied after the old site had synced it', async () => {
    const { server, d } = await returning([], [entry('gone')]);
    d.storage.setItem('tcg_vault_synced', '1');
    await settle(d.client);
    expect(open(server)).toEqual([]);
    expect(held(d.client)).toEqual(['gone']);
  });

  it('still sends everything to an account that was never used', async () => {
    const { server, d } = await returning([], [entry('v1'), entry('v2', 'sv3-2')]);
    await settle(d.client);
    expect(open(server)).toEqual(['v1', 'v2']);
    expect(d.client.getConflicts()).toEqual([]);
  });

  it('treats arrays the old site rewrote after a failed first sync the same way', async () => {
    const { server, d } = await returning([lot({ lotId: 'kept' })], [entry('kept')]);
    d.link.online = false;
    d.client.getLots();
    await settle(d.client);
    // Back on the old site, which writes its own copy of the arrays.
    d.storage.setItem(
      'tcg_vault_cards_pokemon',
      JSON.stringify([entry('kept'), entry('late', 'sv3-9')])
    );
    d.link.online = true;
    const back = d.open();
    await settle(back);
    expect(open(server)).toEqual(['kept']);
    expect(held(back)).toEqual(['late']);
  });
});

describe('lots the server does not hold any more', () => {
  /** The server validates requests as the real one does: a bad request is refused whole. */
  function strict(link: ReturnType<FakeVaultServer['connect']>, refuses: (id: string) => boolean) {
    const send = link.sendMutations.bind(link);
    link.sendMutations = async (request: VaultMutationBatchRequest) => {
      const bad =
        !parseVaultMutationBatch(request).ok ||
        request.mutations.some((m) =>
          m.ops.some((op) => op.type === 'lot.create' && refuses(op.lot.lotId))
        );
      if (bad) {
        const issues = [{ path: 'mutations.0.ops.0.lot', message: 'refused' }];
        throw { response: { status: 400, data: { code: 'invalid_request', issues } } };
      }
      return send(request);
    };
  }

  /** A device that synced `count` lots, then met a server that was reset. */
  async function afterReset(count: number, refuses: (id: string) => boolean = () => false) {
    const d = device(new FakeVaultServer());
    d.session.user = 'a';
    for (let i = 0; i < count; i += 1) d.client.addLot(lot({ lotId: `l${i}`, quantity: 2 }));
    await settle(d.client);
    return {
      d,
      async restore() {
        const server = new FakeVaultServer();
        server.epoch = 'epoch-2';
        const link = server.connect(() => 'a');
        strict(link, refuses);
        const client = d.open(link);
        await settle(client);
        return { server, client };
      },
    };
  }

  it('sends a sold-out lot with its sales, and the lots beside it', async () => {
    const { d, restore } = await afterReset(3);
    d.client.sellLot('l1', {
      saleId: 's1',
      quantity: 2,
      unitPriceCents: 900,
      soldAt: '2026-02-01',
    });
    await settle(d.client);
    expect(d.client.getLot('l1')?.quantity).toBe(0);

    const { server, client } = await restore();
    expect(client.getConflicts()).toEqual([]);
    expect(
      server
        .lots('a')
        .map((l) => [l.lotId, l.quantity, l.sales.map((s) => s.saleId)])
        .sort()
    ).toEqual([
      ['l0', 2, []],
      ['l1', 0, ['s1']],
      ['l2', 2, []],
    ]);
  });

  it('one lot the server refuses does not take the others with it', async () => {
    const { restore } = await afterReset(9, (id) => id === 'l4');
    const { server, client } = await restore();
    expect(server.lots('a')).toHaveLength(8);
    expect(client.getLots()).toHaveLength(8);
    expect(client.getOutbox()).toEqual([]);
    const conflicts = client.getConflicts();
    expect(conflicts).toMatchObject([{ source: 'rejected' }]);
    expect(conflicts[0].localLots.map((l) => l.lotId)).toEqual(['l4']);
  });

  it('deleting a lot that is already gone needs no decision', async () => {
    const server = new FakeVaultServer();
    const phone = device(server);
    phone.session.user = 'a';
    phone.client.addLot(lot({ lotId: 'x' }));
    await settle(phone.client);
    const laptop = device(server);
    laptop.session.user = 'a';
    await settle(laptop.client);
    laptop.link.online = false;
    laptop.client.removeLot('x');
    phone.client.removeLot('x');
    await settle(phone.client);
    laptop.link.online = true;
    await settle(laptop.client);
    expect(laptop.client.getStatus()).toMatchObject({ phase: 'synced', conflicts: 0 });
    expect(laptop.client.getLots()).toEqual([]);
  });
});

describe('transactions', () => {
  it('applies a bundle as one unit, rejects it whole, and undoes it whole', async () => {
    const server = new FakeVaultServer();
    const d = device(server);
    d.session.user = 'a';
    d.client.addLot(lot({ lotId: 'keep', quantity: 2 }));
    expect(() =>
      d.client.applyTransaction({
        kind: 'trade',
        ops: [
          { type: 'lot.create', lot: lot({ lotId: 'in-1' }) },
          {
            type: 'lot.sell',
            lotId: 'keep',
            sale: { saleId: 's', quantity: 5, unitPriceCents: 1, soldAt: '2026-01-01' },
          },
        ],
      })
    ).toThrowError(VaultLocalError);
    expect(d.client.getLot('in-1')).toBeNull();

    const bundle = d.client.applyTransaction({
      kind: 'bundle',
      label: 'Saturday show',
      ops: [
        { type: 'lot.create', lot: lot({ lotId: 'b1', cost: knownCost(500) }) },
        { type: 'lot.create', lot: lot({ lotId: 'b2', cost: knownCost(700) }) },
        { type: 'lot.update', lotId: 'keep', patch: { notes: 'traded one away', quantity: 1 } },
      ],
    });
    await settle(d.client);
    expect(server.lots('a').filter((l) => !l.deletedAt)).toHaveLength(3);
    expect(d.client.canUndo(bundle.mutationId)).toBe(true);

    d.client.undo(bundle.mutationId);
    expect(d.client.getLots().map((l) => [l.lotId, l.quantity, l.notes])).toEqual([
      ['keep', 2, null],
    ]);
    await settle(d.client);
    expect(
      server
        .lots('a')
        .filter((l) => !l.deletedAt)
        .map((l) => [l.lotId, l.quantity])
    ).toEqual([['keep', 2]]);
    expect(d.client.getLots().map((l) => l.lotId)).toEqual(['keep']);
    expect(d.client.getOutbox()).toHaveLength(0);
  });

  it('refuses to delete a lot through the wrong game', () => {
    const d = device(new FakeVaultServer());
    d.client.addLot(lot({ lotId: 'p1' }));
    expect(() =>
      d.client.applyTransaction({ ops: [{ type: 'lot.delete', lotId: 'p1', game: 'onepiece' }] })
    ).toThrowError(/other game/);
    expect(d.client.getLots()).toHaveLength(1);
  });
});

describe('the collector scenario from the brief', () => {
  it('keeps every lot, flag, link, sale and the second game through sales, edits, sign-out, reordering, a lost ACK and offline work', async () => {
    const server = new FakeVaultServer();
    const phone = device(server);

    // Guest snapshot: one card saved before the account exists on this device.
    phone.client.addLot(
      lot({ lotId: 'guest-gift', cost: knownCost(0), acquisition: 'gift', notes: 'from Sam' })
    );

    phone.session.user = 'A';
    const tab1 = phone.client;
    const tab2 = phone.open();
    await settle(tab1); // new account: the guest lot comes along

    tab1.applyTransaction({
      kind: 'add',
      ops: [
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'buy-1',
            quantity: 3,
            cost: knownCost(4000),
            acquiredAt: '2026-01-05',
            variant: 'holofoil',
            links: [{ linkId: 'img-1', kind: 'image', ref: 'photo:1' }],
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'buy-2',
            quantity: 1,
            cost: knownCost(5500),
            acquiredAt: '2026-03-09',
            variant: 'holofoil',
            notes: 'second purchase',
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'reverse',
            variant: 'reverseHolofoil',
            links: [{ linkId: 'pocket-1', kind: 'binder_pocket', ref: 'binder:12/slot:40' }],
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'slab',
            condition: 'graded',
            cost: { state: 'legacy_unverified', unitCents: 61000 },
            grade: { company: 'PSA', grade: '10', certNumber: '12345678' },
            links: [{ linkId: 'report-1', kind: 'grading_report', ref: 'grading:77' }],
          }),
        },
        {
          type: 'lot.create',
          lot: lot({
            lotId: 'luffy',
            game: 'onepiece',
            cardId: LUFFY.id,
            cardName: LUFFY.name,
            card: LUFFY,
            quantity: 4,
            cost: knownCost(250),
            notes: 'box pull',
          }),
        },
      ],
    });
    await settle(tab1);
    const untouched = () =>
      ['buy-2', 'reverse', 'slab', 'luffy', 'guest-gift'].map((id) =>
        stable(server.lot('A', id) as VaultLot)
      );
    const baseline = untouched();
    expect(baseline.every((l) => !l.deleted)).toBe(true);

    // Sell part of one lot.
    tab1.sellLot('buy-1', {
      saleId: 'sale-1',
      quantity: 1,
      unitPriceCents: 6000,
      soldAt: '2026-04-01',
    });
    await settle(tab1);
    expect(server.lot('A', 'buy-1')).toMatchObject({ quantity: 2 });
    expect(server.lot('A', 'buy-1')?.sales[0]).toMatchObject({
      saleId: 'sale-1',
      realizedCents: 2000,
    });

    // Edit only a Pokemon note, from the second tab, which sees the first tab's work.
    expect(tab2.getLot('buy-1')?.quantity).toBe(2);
    tab2.updateLot('buy-2', { notes: 'second purchase, sleeved' });
    await settle(tab2);
    expect(server.lot('A', 'luffy')).toMatchObject({
      quantity: 4,
      notes: 'box pull',
      deletedAt: null,
    });

    // Two tabs change things while offline; the later change reaches the server first.
    phone.link.online = false;
    tab1.updateLot('luffy', { notes: 'box pull, graded later' });
    tab2.addLot(lot({ lotId: 'offline-add', cost: knownCost(999), acquiredAt: '2026-05-01' }));
    await settle(tab1);
    expect(tab1.getStatus()).toMatchObject({ phase: 'error', pending: 2 });
    phone.link.online = true;
    let reversed = false;
    const backwards: VaultSyncApi = {
      fetchLots: (q) => phone.link.fetchLots(q),
      sendMutations: (request: VaultMutationBatchRequest) => {
        if (reversed) return phone.link.sendMutations(request);
        reversed = true;
        return phone.link.sendMutations({ ...request, mutations: request.mutations.slice(-1) });
      },
    };
    const tab3 = phone.open(backwards);
    await tab3.sync();
    expect(server.lot('A', 'offline-add')).toBeUndefined(); // held until the earlier one lands
    expect(tab3.getOutbox()).toHaveLength(2);
    await settle(tab3);
    expect(server.lot('A', 'luffy')?.notes).toBe('box pull, graded later');
    expect(server.lot('A', 'offline-add')?.cost).toEqual(knownCost(999));
    expect(tab1.getOutbox()).toHaveLength(0);

    // Lose an ACK, then replay the write: exactly one effect.
    phone.link.loseNextAck = true;
    const sale2 = tab1.sellLot('luffy', {
      saleId: 'sale-2',
      quantity: 1,
      unitPriceCents: 400,
      soldAt: '2026-05-02',
    });
    await tab1.sync();
    expect(tab1.getOutbox().map((m) => m.mutationId)).toEqual([sale2.mutationId]);
    await settle(tab1);
    await settle(tab1);
    expect(server.appliedLog.filter((id) => id === sale2.mutationId)).toHaveLength(1);
    expect(server.lot('A', 'luffy')).toMatchObject({ quantity: 3 });
    expect(server.lot('A', 'luffy')?.sales).toHaveLength(1);
    expect(tab1.getLot('luffy')?.quantity).toBe(3);

    // Sign out and back in on the same device.
    phone.session.user = null;
    expect(tab1.getLots()).toHaveLength(0);
    expect(view(phone.storage, 'pokemon')).toHaveLength(0);
    phone.session.user = 'A';
    expect(tab1.getLots()).toHaveLength(7);
    await settle(tab1);

    // User B on the same device, and on the server, never sees A's data.
    phone.session.user = 'B';
    expect(tab1.getLots()).toHaveLength(0);
    expect(view(phone.storage, 'pokemon')).toEqual([]);
    expect(view(phone.storage, 'onepiece')).toEqual([]);
    tab1.addLot(lot({ lotId: 'b-own' }));
    await settle(tab1);
    expect(server.lots('B').map((l) => l.lotId)).toEqual(['b-own']);
    expect(JSON.parse(tab1.exportAll()).lots).toHaveLength(1);
    expect(server.lots('A').some((l) => l.lotId === 'b-own')).toBe(false);
    phone.session.user = 'A';

    // A second device of A's that was offline: it edits a stale lot and adds one.
    const laptop = device(server);
    laptop.session.user = 'A';
    await settle(laptop.client);
    laptop.link.online = false;
    laptop.client.updateLot('buy-2', { notes: 'laptop note' });
    laptop.client.addLot(lot({ lotId: 'laptop-add', cost: UNKNOWN_COST }));
    tab1.updateLot('buy-2', { notes: 'phone note' });
    await settle(tab1);
    laptop.link.online = true;
    await settle(laptop.client);
    // The concurrent edit is returned as a conflict, not merged; the add still lands.
    expect(server.lot('A', 'buy-2')?.notes).toBe('phone note');
    expect(server.lot('A', 'laptop-add')).toBeDefined();
    const conflict = laptop.client.getConflicts()[0];
    expect(conflict.conflicts[0]).toMatchObject({ code: 'lot_changed', lotId: 'buy-2' });
    expect(conflict.localLots[0].notes).toBe('laptop note');
    expect(laptop.client.getLot('buy-2')?.notes).toBe('phone note');
    expect(laptop.client.getStatus().phase).toBe('attention');
    laptop.client.resolveConflict(conflict.id, 'keep_server');
    expect(laptop.client.getStatus().phase).toBe('synced');
    tab1.updateLot('buy-2', { notes: 'second purchase, sleeved' });
    await settle(tab1);
    await settle(laptop.client);

    // Everything unrelated is exactly as it was recorded.
    const expected = baseline.map((l) =>
      l.lotId === 'buy-2'
        ? { ...l, notes: 'second purchase, sleeved' }
        : l.lotId === 'luffy'
          ? { ...l, quantity: 3, notes: 'box pull, graded later', sales: [['sale-2', 1, 400, 150]] }
          : l
    );
    expect(untouched()).toEqual(expected);
    expect(stable(server.lot('A', 'buy-1') as VaultLot)).toMatchObject({
      quantity: 2,
      variant: 'holofoil',
      cost: knownCost(4000),
      acquiredAt: '2026-01-05',
      links: [['image', 'photo:1']],
      sales: [['sale-1', 1, 6000, 2000]],
    });
    expect(stable(server.lot('A', 'slab') as VaultLot)).toMatchObject({
      cost: { state: 'legacy_unverified', unitCents: 61000 },
      grade: { company: 'PSA', grade: '10', certNumber: '12345678' },
      links: [['grading_report', 'grading:77']],
    });
    expect(stable(server.lot('A', 'reverse') as VaultLot)).toMatchObject({
      variant: 'reverseHolofoil',
      cost: { state: 'unknown' },
      links: [['binder_pocket', 'binder:12/slot:40']],
    });
    expect(stable(server.lot('A', 'guest-gift') as VaultLot)).toMatchObject({
      cost: { state: 'known', unitCents: 0 },
      notes: 'from Sam',
    });

    // Both of A's devices hold what the server holds, and the totals agree.
    const byId = (lots: VaultLot[]) =>
      lots.map(stable).sort((x, y) => x.lotId.localeCompare(y.lotId));
    expect(byId(laptop.client.getAllLots())).toEqual(byId(server.lots('A')));
    expect(byId(tab1.getAllLots())).toEqual(byId(server.lots('A')));
    const stats = summarizeVaultLots(tab1.getAllLots(), () => null);
    expect(stats).toMatchObject({ saleCount: 2, realizedCents: 2150, costUnknownCopies: 2 });
    // The legacy view still shows one row per acquisition, in the right game.
    expect(
      view(phone.storage, 'pokemon')
        .map((e) => e.id)
        .sort()
    ).toEqual(['buy-1', 'buy-2', 'guest-gift', 'laptop-add', 'offline-add', 'reverse', 'slab']);
    expect(view(phone.storage, 'onepiece').map((e) => [e.id, e.quantity])).toEqual([['luffy', 3]]);
  });
});
