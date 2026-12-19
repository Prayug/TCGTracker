/**
 * Upgrade and restore. These start from the schema production had before the
 * lot store, with rows already in it, and check that the migration leaves the
 * old rows untouched, that every holding arrives as a lot, and that the same
 * holds after the database is restored from a backup.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import type { VaultExport, VaultLot } from '@tcgtracker/shared';
import { PortfolioService } from '../../services/portfolioService';
import {
  allDbRows,
  buildApp,
  closeDatabase,
  countingIds,
  createLegacySchema,
  createUser,
  openDatabase,
  runDb,
  runVaultMigrations,
  tableCount,
  tickingClock,
} from '../portfolio.testHarness';
import type { TestUser } from '../portfolio.testHarness';

// The suite shares a busy machine with other test runs; the default 5 s is too tight there.
jest.setTimeout(30_000);

jest.mock('../../services/canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../pricing/quoteService', () => ({
  getCardQuote: jest.fn().mockResolvedValue(null),
}));

const umbreon = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  set: { id: 'swsh7', name: 'Evolving Skies' },
};
const luffy = { id: 'OP05-119', name: 'Monkey.D.Luffy', cardColor: 'Purple' };

interface Seeded {
  mira: TestUser;
  tomas: TestUser;
}

/** Rows as the old sync, the old single-item endpoints and the binder action wrote them. */
async function seedLegacyRows(db: sqlite3.Database): Promise<Seeded> {
  const mira = await createUser(db, 'mira');
  const tomas = await createUser(db, 'tomas');

  const collection = async (
    userId: number,
    row: {
      cardId: string;
      name: string;
      quantity: number | null;
      price: number | null;
      condition: string | null;
      notes?: string | null;
      cardData?: string | null;
      clientId?: string | null;
      date?: string | null;
    }
  ) =>
    (
      await runDb(
        db,
        `INSERT INTO user_collections
           (user_id, card_id, card_name, quantity, purchase_price, purchase_date, condition, notes,
            card_data, client_vault_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          row.cardId,
          row.name,
          row.quantity,
          row.price,
          row.date ?? null,
          row.condition,
          row.notes ?? null,
          row.cardData ?? null,
          row.clientId ?? null,
        ]
      )
    ).lastID;
  const openLot = (
    userId: number,
    collectionId: number,
    cardId: string,
    name: string,
    qty: number,
    cost: number
  ) =>
    runDb(
      db,
      `INSERT INTO portfolio_lots (user_id, collection_id, card_id, card_name, quantity, cost_basis, condition)
       VALUES (?, ?, ?, ?, ?, ?, 'near-mint')`,
      [userId, collectionId, cardId, name, qty, cost]
    );

  // 1. Written by the old sync: two local purchases already collapsed into one row of 2.
  const merged = await collection(mira.id, {
    cardId: 'swsh7-215',
    name: 'Umbreon VMAX',
    quantity: 2,
    price: 1500,
    condition: 'near-mint',
    notes: 'Show purchase',
    date: '2025-06-10T00:00:00.000Z',
    clientId: 'vault-umbreon',
    cardData: JSON.stringify({
      id: 'vault-umbreon',
      card: umbreon,
      purchasePrice: 1500,
      costKnown: true,
      purchaseDate: '2025-06-10T00:00:00.000Z',
      quantity: 2,
      condition: 'near-mint',
      notes: 'Show purchase',
      game: 'pokemon',
      gradingResult: { grade: 9.5, label: 'Gem Mint' },
    }),
  });
  await openLot(mira.id, merged, 'swsh7-215', 'Umbreon VMAX', 2, 1500);

  // 2. One Piece holding with an explicit game and a confirmed $0 cost.
  const onePiece = await collection(mira.id, {
    cardId: 'OP05-119',
    name: 'Monkey.D.Luffy',
    quantity: 1,
    price: 0,
    condition: 'raw',
    clientId: 'vault-luffy',
    cardData: JSON.stringify({
      id: 'vault-luffy',
      card: luffy,
      purchasePrice: 0,
      costKnown: true,
      purchaseDate: '2026-01-05T00:00:00.000Z',
      quantity: 1,
      condition: 'raw',
      game: 'onepiece',
    }),
  });
  await openLot(mira.id, onePiece, 'OP05-119', 'Monkey.D.Luffy', 1, 0);

  // 3. Written before the cost flag existed: a price nobody confirmed.
  await collection(mira.id, {
    cardId: 'base1-4',
    name: 'Charizard',
    quantity: 1,
    price: 320,
    condition: 'lightly-played',
    clientId: 'vault-zard',
    cardData: JSON.stringify({
      id: 'vault-zard',
      card: { id: 'base1-4', name: 'Charizard' },
      purchasePrice: 320,
      purchaseDate: '2024-11-11T00:00:00.000Z',
      quantity: 1,
      condition: 'lightly-played',
    }),
  });

  // 4. Written by the binder "add to vault" action: a slot snapshot, not a vault entry.
  await collection(mira.id, {
    cardId: 'OP01-077',
    name: 'Perona',
    quantity: 2,
    price: 0.2,
    condition: 'NM',
    notes: 'Added from binder: Thriller Bark',
    cardData: JSON.stringify({
      cardName: 'Perona',
      setName: 'Romance Dawn',
      imageUrl: 'perona.jpg',
    }),
  });

  // 5. A snapshot that is not JSON at all.
  await collection(mira.id, {
    cardId: 'sv1-1',
    name: 'Sprigatito',
    quantity: 4,
    price: null,
    condition: null,
    cardData: '{"id":"vault-sprig","card":{"id":"sv1-1"',
  });

  // 6. A row no lot can be made from: it holds zero copies.
  await collection(mira.id, {
    cardId: 'sv1-2',
    name: 'Floragato',
    quantity: 0,
    price: 3,
    condition: 'damaged',
  });

  // A lot sold through the old "close lot" button, and a sale whose collection row is gone.
  await runDb(
    db,
    `INSERT INTO portfolio_lots
       (user_id, collection_id, card_id, card_name, quantity, cost_basis, acquired_at, sold_at,
        sale_price, realized_pnl, condition, notes)
     VALUES (?, NULL, 'swsh7-218', 'Rayquaza VMAX', 2, 400, '2025-01-02', '2026-10-01', 650.5, 501, 'near-mint', 'Sold online')`,
    [mira.id]
  );
  await runDb(
    db,
    `INSERT INTO portfolio_lots
       (user_id, collection_id, card_id, card_name, quantity, cost_basis, sold_at, sale_price, realized_pnl)
     VALUES (?, NULL, 'sv2-9', 'Wattrel', 1, 0, '2026-10-05', NULL, NULL)`,
    [mira.id]
  );

  // Another account, holding the same printing.
  await collection(tomas.id, {
    cardId: 'swsh7-215',
    name: 'Umbreon VMAX',
    quantity: 1,
    price: 999,
    condition: 'near-mint',
    clientId: 'vault-umbreon',
    cardData: JSON.stringify({
      id: 'vault-umbreon',
      card: umbreon,
      purchasePrice: 999,
      costKnown: true,
      purchaseDate: '2026-05-05T00:00:00.000Z',
      quantity: 1,
      condition: 'near-mint',
      game: 'pokemon',
    }),
  });

  return { mira, tomas };
}

const legacyTables = async (db: sqlite3.Database) => ({
  user_collections: await allDbRows(db, 'SELECT * FROM user_collections ORDER BY id'),
  portfolio_lots: await allDbRows(db, 'SELECT * FROM portfolio_lots ORDER BY id'),
});

const newService = (db: sqlite3.Database, idPrefix = 'id') =>
  new PortfolioService(db, { now: tickingClock(), newId: countingIds(idPrefix) });

const exportFor = async (app: ReturnType<typeof buildApp>, user: TestUser) =>
  (await request(app).get('/api/portfolio/vault/export').set(user.auth)).body.data as VaultExport;

/** The invariants every account must satisfy after an upgrade, however it got there. */
function expectMigratedVault(exported: VaultExport) {
  const lots = new Map(exported.lots.map((lot) => [lot.lotId, lot]));
  expect([...lots.keys()].sort()).toEqual([
    'legacy-c4',
    'legacy-c5',
    'legacy-l3',
    'vault-luffy',
    'vault-umbreon',
    'vault-zard',
  ]);

  expect(lots.get('vault-umbreon')).toMatchObject({
    game: 'pokemon',
    gameSource: 'explicit',
    origin: 'legacy_migration',
    cardId: 'swsh7-215',
    quantity: 2,
    cost: { state: 'known', unitCents: 150000 },
    acquiredAt: '2025-06-10T00:00:00.000Z',
    notes: 'Show purchase',
    condition: 'near-mint',
    card: umbreon,
    extra: { gradingResult: { grade: 9.5, label: 'Gem Mint' } },
    deletedAt: null,
  });
  expect(lots.get('vault-luffy')).toMatchObject({
    game: 'onepiece',
    quantity: 1,
    cost: { state: 'known', unitCents: 0 },
  });
  expect(lots.get('vault-zard')).toMatchObject({
    game: 'pokemon',
    gameSource: 'legacy_default',
    cost: { state: 'legacy_unverified', unitCents: 32000 },
  });
  // The binder row: game read from the card id, the market price it stored left unverified.
  expect(lots.get('legacy-c4')).toMatchObject({
    game: 'onepiece',
    gameSource: 'inferred',
    cardName: 'Perona',
    quantity: 2,
    condition: 'NM',
    cost: { state: 'legacy_unverified', unitCents: 20 },
    notes: 'Added from binder: Thriller Bark',
  });
  // The unreadable snapshot: the holding survives from its columns, with an unknown cost.
  expect(lots.get('legacy-c5')).toMatchObject({
    cardId: 'sv1-1',
    cardName: 'Sprigatito',
    quantity: 4,
    condition: 'raw',
    cost: { state: 'unknown' },
  });
  // The old sale keeps its lot, its price and the figure the old server reported.
  const sold = lots.get('legacy-l3')!;
  expect(sold).toMatchObject({
    quantity: 0,
    cost: { state: 'legacy_unverified', unitCents: 40000 },
    extra: { legacyRealizedPnl: 501 },
  });
  expect(sold.sales).toEqual([
    expect.objectContaining({
      saleId: 'legacy-s3',
      quantity: 2,
      unitPriceCents: 65050,
      soldAt: '2026-10-01',
      realizedCents: null,
      voidedAt: null,
    }),
  ]);

  // Nothing was dropped: what could not become a lot is held verbatim.
  expect(exported.recovery.map((item) => [item.source, item.reason])).toEqual([
    [
      'legacy_migration',
      'The stored card snapshot could not be read. The holding was kept from its other fields.',
    ],
    ['legacy_migration', 'The quantity is not a whole number of 1 or more.'],
    ['legacy_migration', 'The sale has no usable price or date.'],
  ]);
  expect(
    exported.recovery.map((item) => (item.raw as { row: { card_id: string } }).row.card_id)
  ).toEqual(['sv1-1', 'sv1-2', 'sv2-9']);
}

describe('upgrade from the old schema', () => {
  let db: sqlite3.Database;
  let users: Seeded;

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    users = await seedLegacyRows(db);
  });

  afterEach(async () => {
    await closeDatabase(db);
  });

  it('leaves every old row as it was and reads each holding into a lot', async () => {
    const before = await legacyTables(db);
    await runVaultMigrations(db);
    expect(await legacyTables(db)).toEqual(before);
    expect(await tableCount(db, 'vault_lots')).toBe(0);

    const app = buildApp(newService(db));
    const exported = await exportFor(app, users.mira);
    expectMigratedVault(exported);
    expect(exported.version).toBe(1);
    expect(await legacyTables(db)).toEqual(before);

    // Old clients read the same holdings back, with the ids they already hold locally.
    const legacy = (await request(app).get('/api/portfolio').set(users.mira.auth)).body.data
      .collection as Array<{ client_vault_id: string; quantity: number; card_data: string }>;
    expect(legacy.map((row) => row.client_vault_id).sort()).toEqual([
      'legacy-c4',
      'legacy-c5',
      'vault-luffy',
      'vault-umbreon',
      'vault-zard',
    ]);
    const umbreonEntry = JSON.parse(
      legacy.find((row) => row.client_vault_id === 'vault-umbreon')!.card_data
    );
    expect(umbreonEntry).toMatchObject({
      id: 'vault-umbreon',
      purchasePrice: 1500,
      costKnown: true,
      quantity: 2,
      game: 'pokemon',
      gradingResult: { grade: 9.5, label: 'Gem Mint' },
    });
  });

  it('is idempotent: running the migration and opening the account again adds nothing', async () => {
    await runVaultMigrations(db);
    const app = buildApp(newService(db));
    const first = await exportFor(app, users.mira);

    await runVaultMigrations(db);
    for (const migration of (await import('../../db/migrationModules/vault')).vaultMigrations) {
      await migration.up(db);
    }
    const second = await exportFor(buildApp(newService(db)), users.mira);
    expect(second).toEqual({ ...first, exportedAt: second.exportedAt });
    expect(await tableCount(db, 'vault_mutations')).toBe(1);
  });

  it('keeps accounts apart when both hold a lot with the same legacy id', async () => {
    await runVaultMigrations(db);
    const app = buildApp(newService(db));
    const tomas = await exportFor(app, users.tomas);
    expect(tomas.lots.map((lot) => [lot.lotId, lot.quantity, lot.cost])).toEqual([
      ['vault-umbreon', 1, { state: 'known', unitCents: 99900 }],
    ]);
    expect(tomas.recovery).toEqual([]);
    const mira = await exportFor(app, users.mira);
    expect(mira.lots.find((lot) => lot.lotId === 'vault-umbreon')!.quantity).toBe(2);
  });

  it('lets the old client that still holds both purchases locally restore them as two lots', async () => {
    await runVaultMigrations(db);
    const app = buildApp(newService(db));
    await exportFor(app, users.mira);

    // The device never pulled the collapsed row: it still has both purchases.
    const local = [
      {
        id: 'vault-umbreon',
        card: umbreon,
        purchasePrice: 1500,
        costKnown: true,
        purchaseDate: '2025-06-10T00:00:00.000Z',
        quantity: 1,
        condition: 'near-mint',
        notes: 'Show purchase',
        game: 'pokemon',
        gradingResult: { grade: 9.5, label: 'Gem Mint' },
      },
      {
        id: 'vault-umbreon-second',
        card: umbreon,
        purchasePrice: 2100,
        costKnown: true,
        purchaseDate: '2026-02-20T00:00:00.000Z',
        quantity: 1,
        condition: 'near-mint',
        game: 'pokemon',
      },
    ];
    const res = await request(app)
      .post('/api/portfolio/sync')
      .set(users.mira.auth)
      .send({ cards: local });
    expect(res.body.data).toMatchObject({ created: 1, updated: 1, deleted: 0 });

    const lots = new Map((await exportFor(app, users.mira)).lots.map((lot) => [lot.lotId, lot]));
    expect(lots.get('vault-umbreon')).toMatchObject({
      quantity: 1,
      cost: { state: 'known', unitCents: 150000 },
    });
    expect(lots.get('vault-umbreon-second')).toMatchObject({
      quantity: 1,
      cost: { state: 'known', unitCents: 210000 },
      acquiredAt: '2026-02-20T00:00:00.000Z',
    });
    // Everything else, the One Piece holding included, is still there.
    expect(lots.get('vault-luffy')!.quantity).toBe(1);
    expect(lots.size).toBe(7);
  });

  it('picks up rows another writer adds to the old table after the upgrade', async () => {
    await runVaultMigrations(db);
    const app = buildApp(newService(db));
    await exportFor(app, users.mira);

    // The binder action: one more copy of a card it added before, and a card it never added.
    await runDb(
      db,
      `UPDATE user_collections SET quantity = quantity + 1 WHERE user_id = ? AND card_id = 'OP01-077'`,
      [users.mira.id]
    );
    await runDb(
      db,
      `INSERT INTO user_collections (user_id, card_id, card_name, quantity, purchase_price, condition, notes, card_data)
       VALUES (?, 'OP01-015', 'Tony Tony.Chopper', 1, 1.25, 'NM', 'Added from binder: Straw Hats', '{"cardName":"Tony Tony.Chopper"}')`,
      [users.mira.id]
    );

    const after = await exportFor(app, users.mira);
    const lots = new Map(after.lots.map((lot) => [lot.lotId, lot]));
    expect(lots.get('legacy-c4')!.quantity).toBe(2);
    expect(lots.get('legacy-c4+2')).toMatchObject({
      cardId: 'OP01-077',
      game: 'onepiece',
      quantity: 1,
      cost: { state: 'legacy_unverified', unitCents: 20 },
    });
    expect(lots.get('legacy-c8')).toMatchObject({
      cardId: 'OP01-015',
      game: 'onepiece',
      quantity: 1,
      cost: { state: 'legacy_unverified', unitCents: 125 },
    });
    expect(after.version).toBe(2);
    // And only once.
    expect((await exportFor(app, users.mira)).version).toBe(2);
  });
});

describe('restore from a backup', () => {
  let dir: string;
  const open: sqlite3.Database[] = [];
  const openFile = async (name: string) => {
    const db = await openDatabase(path.join(dir, name));
    open.push(db);
    return db;
  };
  const closeAll = async () => {
    for (const db of open.splice(0)) await closeDatabase(db);
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-restore-'));
  });

  afterEach(async () => {
    await closeAll();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const mutation = (seq: number, baseVersion: number, ops: unknown[]) => ({
    mutationId: `phone-${seq}`,
    deviceId: 'phone',
    seq,
    baseVersion,
    ops,
  });
  const send = (app: ReturnType<typeof buildApp>, user: TestUser, body: object) =>
    request(app).post('/api/portfolio/vault/mutations').set(user.auth).send(body);

  it('gives the same vault when a pre-upgrade backup is restored and upgraded again', async () => {
    let db = await openFile('live.db');
    await createLegacySchema(db);
    const users = await seedLegacyRows(db);
    await closeAll();
    fs.copyFileSync(path.join(dir, 'live.db'), path.join(dir, 'backup-before-upgrade.db'));

    db = await openFile('live.db');
    await runVaultMigrations(db);
    const live = await exportFor(buildApp(newService(db)), users.mira);
    expectMigratedVault(live);

    const restored = await openFile('backup-before-upgrade.db');
    await runVaultMigrations(restored);
    const again = await exportFor(buildApp(newService(restored)), users.mira);
    expectMigratedVault(again);
    // Same lot ids, quantities, costs, sales and links: devices keep their references.
    expect(again.lots).toEqual(live.lots);
  });

  it('holds every invariant after a post-upgrade backup is restored, and sends devices that are ahead back to reload', async () => {
    let db = await openFile('live.db');
    await createLegacySchema(db);
    const users = await seedLegacyRows(db);
    await runVaultMigrations(db);
    let app = buildApp(newService(db));
    await exportFor(app, users.mira);

    const sale = mutation(1, 1, [
      {
        type: 'lot.sell',
        lotId: 'vault-umbreon',
        sale: {
          saleId: 'sale-1',
          quantity: 1,
          unitPriceCents: 200000,
          feesCents: 2600,
          soldAt: '2026-12-01',
        },
      },
      {
        type: 'link.put',
        lotId: 'vault-luffy',
        link: { linkId: 'pocket-1', kind: 'binder_pocket', ref: 'binder:3/slot:1' },
      },
      {
        type: 'link.put',
        lotId: 'vault-umbreon',
        link: { linkId: 'report-1', kind: 'grading_report', ref: 'grading:grade-77' },
      },
    ]);
    expect((await send(app, users.mira, { mutations: [sale] })).body.data.results[0].status).toBe(
      'applied'
    );
    const atBackup = await exportFor(app, users.mira);
    const tomasAtBackup = await exportFor(app, users.tomas);
    expect(atBackup.version).toBe(2);
    await closeAll();
    fs.copyFileSync(path.join(dir, 'live.db'), path.join(dir, 'backup.db'));

    // Work that happens after the backup and is lost with the restore.
    db = await openFile('live.db');
    app = buildApp(newService(db));
    const lost = mutation(2, 2, [{ type: 'lot.delete', lotId: 'vault-luffy', game: 'onepiece' }]);
    expect((await send(app, users.mira, { mutations: [lost] })).body.data.version).toBe(3);
    await closeAll();

    // Restore.
    fs.copyFileSync(path.join(dir, 'backup.db'), path.join(dir, 'live.db'));
    db = await openFile('live.db');
    await runVaultMigrations(db);
    const service = newService(db, 'after-restore');
    app = buildApp(service);

    const restored = await exportFor(app, users.mira);
    expect({ ...restored, exportedAt: '' }).toEqual({ ...atBackup, exportedAt: '' });
    expect({ ...(await exportFor(app, users.tomas)), exportedAt: '' }).toEqual({
      ...tomasAtBackup,
      exportedAt: '',
    });
    const lots = new Map(restored.lots.map((lot: VaultLot) => [lot.lotId, lot]));
    expect(lots.get('vault-umbreon')).toMatchObject({ quantity: 1 });
    expect(lots.get('vault-umbreon')!.sales[0]).toMatchObject({
      saleId: 'sale-1',
      realizedCents: 200000 - 2600 - 150000,
    });
    expect(lots.get('vault-umbreon')!.links[0].ref).toBe('grading:grade-77');
    expect(lots.get('vault-luffy')).toMatchObject({ deletedAt: null, quantity: 1 });
    expect(lots.get('vault-luffy')!.links[0].ref).toBe('binder:3/slot:1');
    const orphans = await allDbRows(
      db,
      `SELECT s.sale_id FROM vault_lot_sales s
       LEFT JOIN vault_lots l ON l.user_id = s.user_id AND l.lot_id = s.lot_id WHERE l.id IS NULL`
    );
    expect(orphans).toEqual([]);

    // A write the backup already holds is still recognised: replaying it has no second effect.
    const replay = await send(app, users.mira, { mutations: [sale] });
    expect(replay.body.data.results[0]).toMatchObject({
      status: 'applied',
      replayed: true,
      version: 2,
    });
    expect(await tableCount(db, 'vault_lot_sales')).toBe(2);

    // The device that saw version 3 is ahead of the restored server.
    const ahead = await request(app).get('/api/portfolio/vault/lots?since=3').set(users.mira.auth);
    expect(ahead.body.data).toMatchObject({ resyncRequired: true, version: 2 });
    const staleWrite = await send(app, users.mira, {
      mutations: [
        mutation(3, 3, [{ type: 'lot.update', lotId: 'vault-zard', patch: { notes: 'x' } }]),
      ],
    });
    expect(staleWrite.body.data.results[0]).toMatchObject({
      status: 'rejected',
      code: 'base_version_ahead',
      serverVersion: 2,
    });

    // After the operator rotates the epoch, every device learns of the restore on its next request.
    expect(await service.rotateVaultEpoch()).toBe(2);
    const afterRotate = await send(app, users.mira, {
      epoch: atBackup.epoch,
      mutations: [
        mutation(2, 2, [{ type: 'lot.update', lotId: 'vault-zard', patch: { notes: 'y' } }]),
      ],
    });
    expect(afterRotate.body.data.results[0]).toMatchObject({
      status: 'rejected',
      code: 'epoch_mismatch',
    });
    expect(afterRotate.body.data.epoch).not.toBe(atBackup.epoch);

    // Reloaded, the device carries on from the restored history.
    const carryOn = await send(app, users.mira, {
      epoch: afterRotate.body.data.epoch,
      mutations: [
        mutation(2, 2, [{ type: 'lot.update', lotId: 'vault-zard', patch: { notes: 'y' } }]),
      ],
    });
    expect(carryOn.body.data.results[0]).toMatchObject({ status: 'applied', version: 3 });
  });
});
