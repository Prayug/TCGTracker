/**
 * Albums: layout maths at every size, reflow with locks, the migration of
 * existing 3x3 binders, one copy in one pocket, vacancy on sale, stale-tab
 * conflicts and the next attainable pocket. In-memory SQLite, real migrations.
 */
import express from 'express';
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import { bindersMigrations } from '../../db/migrationModules/binders';
import { createBinderRouter } from '../../routes/binders';
import {
  closeDatabase,
  createLegacySchema,
  createUser,
  openDatabase,
  runVaultMigrations,
} from '../../routes/portfolio.testHarness';
import type { TestUser } from '../../routes/portfolio.testHarness';
import { allDbRows, runDb } from '../../utils/dbAsync';
import {
  ALBUM_LAYOUTS,
  AlbumError,
  BinderService,
  arrangementProblem,
  planReflow,
  type AlbumLayout,
} from '../binderService';

jest.setTimeout(30_000);

const LEGACY_BINDER_TABLES = [
  `CREATE TABLE binders (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     name TEXT NOT NULL DEFAULT 'My Binder',
     game TEXT NOT NULL DEFAULT 'pokemon',
     pages INTEGER NOT NULL DEFAULT 1,
     slots_per_page INTEGER NOT NULL DEFAULT 9,
     theme_description TEXT,
     budget_cents INTEGER,
     constraints_json TEXT,
     total_cost_cents INTEGER,
     created_at TEXT DEFAULT (datetime('now')),
     updated_at TEXT DEFAULT (datetime('now')),
     FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
   )`,
  `CREATE TABLE binder_slots (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     binder_id INTEGER NOT NULL,
     page_number INTEGER NOT NULL DEFAULT 1,
     slot_position INTEGER NOT NULL,
     card_id TEXT NOT NULL,
     card_snapshot TEXT,
     market_price_cents INTEGER,
     notes TEXT,
     created_at TEXT DEFAULT (datetime('now')),
     FOREIGN KEY (binder_id) REFERENCES binders(id) ON DELETE CASCADE,
     UNIQUE(binder_id, page_number, slot_position)
   )`,
];

async function migrateBinders(db: sqlite3.Database) {
  for (const m of bindersMigrations) await m.up(db);
}

async function addLot(
  db: sqlite3.Database,
  userId: number,
  lotId: string,
  cardId: string,
  quantity: number,
  game = 'pokemon'
) {
  const now = '2026-12-18T09:00:00.000Z';
  await runDb(
    db,
    `INSERT INTO vault_lots (user_id, lot_id, game, card_id, card_name, condition, quantity, cost_state,
       card_json, origin, game_source, version, created_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'near-mint', ?, 'unknown', ?, 'device', 'explicit', 1, 1, ?, ?)`,
    [
      userId,
      lotId,
      game,
      cardId,
      `Card ${cardId}`,
      quantity,
      JSON.stringify({ id: cardId, name: `Card ${cardId}`, number: '1', set: { name: 'Set' } }),
      now,
      now,
    ]
  );
}

async function sell(db: sqlite3.Database, userId: number, lotId: string, quantity: number) {
  await runDb(
    db,
    'UPDATE vault_lots SET quantity = quantity - ? WHERE user_id = ? AND lot_id = ?',
    [quantity, userId, lotId]
  );
  await runDb(
    db,
    `INSERT INTO vault_lot_sales (user_id, lot_id, sale_id, quantity, unit_price_cents, sold_at, version, created_at)
     VALUES (?, ?, ?, ?, 5000, '2026-12-18', 2, '2026-12-18')`,
    [userId, lotId, `sale-${lotId}-${quantity}`, quantity]
  );
}

function expectAlbumError(promise: Promise<unknown>, status: number, code: string) {
  return expect(promise).rejects.toMatchObject({ status, code });
}

describe('layout maths', () => {
  const layouts = Object.keys(ALBUM_LAYOUTS) as AlbumLayout[];

  it('defines 2x2, 3x3 and 3x4 pages', () => {
    expect(ALBUM_LAYOUTS['2x2'].perPage).toBe(4);
    expect(ALBUM_LAYOUTS['3x3'].perPage).toBe(9);
    expect(ALBUM_LAYOUTS['3x4']).toEqual({ rows: 4, cols: 3, perPage: 12 });
  });

  it.each(layouts.flatMap((from) => layouts.map((to) => [from, to] as const)))(
    'reflows %s to %s keeping every card, in order, on enough pages',
    (from, to) => {
      const per = ALBUM_LAYOUTS[from].perPage;
      const pockets = [0, 1, per - 1, per, per + 1, 2 * per + 1].map((index, i) => ({
        id: i + 1,
        index,
        locked: false,
      }));
      const plan = planReflow(pockets, from, to, 3, undefined);
      const indexes = plan.placements.map((p) => p.index);
      expect(new Set(indexes).size).toBe(pockets.length);
      expect(plan.placements.map((p) => p.id)).toEqual(pockets.map((p) => p.id));
      expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
      // Without locks nothing shifts: reading order and gaps are kept.
      expect(indexes).toEqual(pockets.map((p) => p.index));
      expect(plan.pages * ALBUM_LAYOUTS[to].perPage).toBeGreaterThanOrEqual(3 * per);
      expect(plan.conflicts).toEqual([]);
    }
  );

  it('keeps a locked centre in the centre when 3x3 becomes 3x4, flowing the rest around it', () => {
    // Page 2's centre (index 13 on 3x3) is locked; page 1 is full.
    const pockets = [
      ...Array.from({ length: 9 }, (_, i) => ({ id: i + 1, index: i, locked: false })),
      { id: 100, index: 13, locked: true },
    ];
    const plan = planReflow(pockets, '3x3', '3x4', 2);
    const centre = plan.placements.find((p) => p.id === 100)!;
    // Page 2 of a 3x4 album starts at 12; row 2, column 2 is 12 + 3 + 1.
    expect(centre.index).toBe(16);
    expect(plan.conflicts).toEqual([]);
    expect(plan.placements.filter((p) => p.id !== 100).map((p) => p.index)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  it('asks for a resolution when a locked spot does not exist on the new page', () => {
    // Right column of a 3x3 page has no spot on a 2x2 page.
    const pockets = [
      { id: 1, index: 0, locked: false },
      { id: 2, index: 2, locked: true },
      { id: 3, index: 3, locked: false },
    ];
    const preview = planReflow(pockets, '3x3', '2x2', 1);
    expect(preview.conflicts).toEqual([{ id: 2, index: 2, page: 1, row: 1, col: 3 }]);
    // Previewed as keep-order: the locked card keeps reading position 2.
    expect(preview.placements).toEqual([
      { id: 1, index: 0 },
      { id: 2, index: 2 },
      { id: 3, index: 3 },
    ]);
    const unlocked = planReflow(pockets, '3x3', '2x2', 1, 'unlock');
    expect(unlocked.conflicts).toHaveLength(1);
    expect(unlocked.placements.map((p) => p.index)).toEqual([0, 2, 3]);
  });

  it('shifts unlocked cards past a locked pocket that lands on their spot', () => {
    // Locked card at page 2 row 1 col 1 of 2x2 (index 4) goes to 3x3 index 9;
    // an unlocked card already at 9 steps to 10.
    const plan = planReflow(
      [
        { id: 1, index: 4, locked: true },
        { id: 2, index: 9, locked: false },
      ],
      '2x2',
      '3x3',
      3
    );
    expect(plan.placements).toEqual([
      { id: 1, index: 9 },
      { id: 2, index: 10 },
    ]);
    expect(plan.shifted).toBe(2);
  });

  it('refuses arrangements that move a locked pocket or stack two cards', () => {
    const current = [
      { id: 1, index: 0, locked: true },
      { id: 2, index: 1, locked: false },
    ];
    expect(arrangementProblem(current, [{ slotId: 1, index: 5 }], 9)).toMatch(/locked/);
    expect(arrangementProblem(current, [{ slotId: 2, index: 0 }], 9)).toMatch(/share/);
    expect(arrangementProblem(current, [{ slotId: 2, index: 7 }], 9)).toBeNull();
  });
});

describe('albums on the database', () => {
  let db: sqlite3.Database;
  let service: BinderService;
  let user: TestUser;
  let other: TestUser;

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    for (const sql of LEGACY_BINDER_TABLES) await runDb(db, sql);
    user = await createUser(db, 'ash');
    other = await createUser(db, 'misty');
  });

  afterEach(async () => {
    await closeDatabase(db);
  });

  const start = async () => {
    await migrateBinders(db);
    service = new BinderService(
      db,
      () => new Date('2026-12-18T12:00:00.000Z'),
      () => 'tok_'.padEnd(24, 'x')
    );
  };

  it('reads existing 3x3 binders after the migration, including plans saved past pocket 9', async () => {
    const { lastID: binderId } = await runDb(
      db,
      `INSERT INTO binders (user_id, name, pages, slots_per_page, budget_cents) VALUES (?, 'Old plan', 1, 9, 7500)`,
      [user.id]
    );
    for (let i = 0; i < 12; i++) {
      await runDb(
        db,
        'INSERT INTO binder_slots (binder_id, page_number, slot_position, card_id, market_price_cents) VALUES (?, 1, ?, ?, ?)',
        [binderId, i, `card-${i}`, 100 + i]
      );
    }
    await start();
    await migrateBinders(db); // idempotent
    const album = (await service.getAlbum(binderId, user.id))!;
    expect(album.layout).toBe('3x3');
    expect(album.version).toBe(1);
    expect(album.pages).toBe(2);
    expect(album.slots).toHaveLength(12);
    expect(album.slots.every((s) => s.kind === 'planned' && !s.locked && !s.mirror)).toBe(true);
    const tenth = album.slots.find((s) => s.cardId === 'card-10')!;
    expect(tenth).toMatchObject({ index: 10, page: 2, row: 1, col: 2, marketPriceCents: 110 });
    expect(album.counts).toEqual({ owned: 0, planned: 12, vacant: 0, mirrors: 0, empty: 6 });
    // The legacy reader still works.
    expect((await service.getBinderWithSlots(binderId, user.id))!.slots).toHaveLength(12);
  });

  it('creates an empty album with any layout', async () => {
    await start();
    const album = await service.createAlbum(user.id, {
      name: 'Eeveelutions',
      game: 'pokemon',
      layout: '3x4',
      pages: 5,
    });
    expect(album).toMatchObject({ layout: '3x4', rows: 4, cols: 3, slotsPerPage: 12, pages: 5 });
    expect(album.counts.empty).toBe(60);
  });

  it('assigns one physical copy to at most one physical pocket, unless mirrored', async () => {
    await start();
    await addLot(db, user.id, 'lot-umbreon', 'swsh7-215', 1);
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    const b = await service.createAlbum(user.id, {
      name: 'B',
      game: 'pokemon',
      layout: '2x2',
      pages: 1,
    });
    const filled = await service.fillPocket(user.id, a.id, { index: 4, lotId: 'lot-umbreon' });
    expect(filled.slots[0]).toMatchObject({
      kind: 'owned',
      vaultLotId: 'lot-umbreon',
      copyIndex: 0,
    });
    // Refilling the same pocket with the same copy is a no-op, not a second placement.
    await service.fillPocket(user.id, a.id, { index: 4, lotId: 'lot-umbreon' });

    const refused = service.fillPocket(user.id, b.id, { index: 0, lotId: 'lot-umbreon' });
    await expect(refused).rejects.toMatchObject({
      status: 409,
      code: 'copy_in_use',
      details: {
        placedAt: [expect.objectContaining({ binderId: a.id, index: 4, page: 1, pocket: 5 })],
      },
    });

    const mirrored = await service.fillPocket(user.id, b.id, {
      index: 0,
      lotId: 'lot-umbreon',
      mirror: true,
    });
    expect(mirrored.slots[0]).toMatchObject({ kind: 'owned', mirror: true, copyIndex: null });
    expect(mirrored.counts).toMatchObject({ owned: 0, mirrors: 1 });
    const placed = await allDbRows<{ n: number }>(
      db,
      'SELECT COUNT(*) AS n FROM binder_slots WHERE copy_key IS NOT NULL'
    );
    expect(placed[0].n).toBe(1);

    // Another user's lot id is not yours.
    await expectAlbumError(
      service.fillPocket(other.id, a.id, { index: 1, lotId: 'lot-umbreon' }),
      404,
      'not_found'
    );
  });

  it('lets a lot of three fill three pockets and refuses a fourth', async () => {
    await start();
    await addLot(db, user.id, 'lot-3', 'base1-4', 3);
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '2x2',
      pages: 1,
    });
    for (const index of [0, 1, 2])
      await service.fillPocket(user.id, a.id, { index, lotId: 'lot-3' });
    await expectAlbumError(
      service.fillPocket(user.id, a.id, { index: 3, lotId: 'lot-3' }),
      409,
      'copy_in_use'
    );
    await expectAlbumError(
      service.fillPocket(user.id, a.id, { index: 3, lotId: 'missing' }),
      404,
      'lot_not_found'
    );
  });

  it('leaves an intentional vacancy when a copy is sold, and never re-counts it', async () => {
    await start();
    await addLot(db, user.id, 'lot-2', 'swsh7-95', 2);
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    await service.fillPocket(user.id, a.id, { index: 0, lotId: 'lot-2' });
    await service.fillPocket(user.id, a.id, { index: 1, lotId: 'lot-2' });
    await service.fillPocket(user.id, a.id, { index: 2, lotId: 'lot-2', mirror: true });

    await sell(db, user.id, 'lot-2', 1);
    const after = (await service.getAlbum(a.id, user.id))!;
    const [first, second, mirror] = after.slots;
    expect(first).toMatchObject({ kind: 'owned', copyIndex: 0 });
    expect(second).toMatchObject({
      kind: 'vacant',
      cardId: 'swsh7-95',
      vacancyReason: 'sold',
      vacatedAt: '2026-12-18T12:00:00.000Z',
      copyIndex: null,
    });
    expect(mirror).toMatchObject({ kind: 'owned', mirror: true });
    expect(after.counts).toMatchObject({ owned: 1, vacant: 1, mirrors: 1 });
    expect(after.version).toBeGreaterThan(a.version);

    // Buying another copy later does not silently refill the vacancy.
    await runDb(db, `UPDATE vault_lots SET quantity = 2 WHERE lot_id = 'lot-2'`);
    expect((await service.getAlbum(a.id, user.id))!.slots[1].kind).toBe('vacant');

    // Selling the rest vacates the mirror too.
    await sell(db, user.id, 'lot-2', 2);
    const empty = (await service.getAlbum(a.id, user.id))!;
    expect(empty.slots.map((s) => s.kind)).toEqual(['vacant', 'vacant', 'vacant']);

    // Committing the album to the vault adds nothing: vacancies and copies are not purchases.
    expect(await service.commitToVault(a.id, user.id)).toBe(0);
  });

  it('leaves pockets alone when a loose copy is sold, and counts a lot across albums', async () => {
    await start();
    await addLot(db, user.id, 'lot-loose', 'swsh7-95', 2);
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    await service.fillPocket(user.id, a.id, { index: 0, lotId: 'lot-loose' });
    const both = await service.fillPocket(user.id, a.id, { index: 1, lotId: 'lot-loose' });
    // Copy 1 stays in pocket 2; copy 0 goes back to being loose.
    await service.clearPockets(a.id, user.id, both.version, [both.slots[0].id]);
    await sell(db, user.id, 'lot-loose', 1);
    const kept = (await service.getAlbum(a.id, user.id))!;
    expect(kept.slots).toHaveLength(1);
    expect(kept.slots[0]).toMatchObject({ index: 1, kind: 'owned', copyIndex: 0 });
    // One copy held, one placed: nothing else can be filled from the lot.
    await expectAlbumError(
      service.fillPocket(user.id, a.id, { index: 5, lotId: 'lot-loose' }),
      409,
      'copy_in_use'
    );

    // Two albums share a lot of two; selling one vacates exactly one pocket,
    // even when only one album is opened.
    await addLot(db, user.id, 'lot-shared', 'sv3-125', 2);
    const b = await service.createAlbum(user.id, {
      name: 'B',
      game: 'pokemon',
      layout: '2x2',
      pages: 1,
    });
    await service.fillPocket(user.id, a.id, { index: 3, lotId: 'lot-shared' });
    await service.fillPocket(user.id, b.id, { index: 0, lotId: 'lot-shared' });
    await sell(db, user.id, 'lot-shared', 1);
    const bAfter = (await service.getAlbum(b.id, user.id))!;
    expect(bAfter.slots[0]).toMatchObject({ kind: 'vacant', vacancyReason: 'sold' });
    const placed = await allDbRows<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM binder_slots WHERE vault_lot_id = 'lot-shared' AND copy_key IS NOT NULL`
    );
    expect(placed[0].n).toBe(1);
    const aAfter = (await service.getAlbum(a.id, user.id))!;
    expect(aAfter.slots.find((s) => s.index === 3)).toMatchObject({ kind: 'owned', copyIndex: 0 });
  });

  it('tells a stale tab about the newer album before refusing a lock it has not seen', async () => {
    await start();
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    let album = await service.planPocket(a.id, user.id, a.version, { index: 0, cardId: 'x' });
    album = await service.planPocket(a.id, user.id, album.version, { index: 1, cardId: 'y' });
    const stale = album.version;
    const [x] = album.slots;
    // The other tab locks pocket 1.
    const locked = await service.setLocked(a.id, user.id, stale, [x.id], true);
    const attempts: Promise<unknown>[] = [
      service.clearPockets(a.id, user.id, stale, [x.id]),
      service.arrange(a.id, user.id, stale, [{ slotId: x.id, index: 5 }]),
      service.planPocket(a.id, user.id, stale, { index: 0, cardId: 'z' }),
      service.updateAlbum(a.id, user.id, { expectedVersion: stale, name: 'Renamed' }),
      service.changeLayout(a.id, user.id, {
        layout: '3x4',
        expectedVersion: stale,
        resolution: 'keep-order',
      }),
    ];
    for (const attempt of attempts) {
      await expect(attempt).rejects.toMatchObject({
        status: 409,
        code: 'stale_version',
        details: { binder: expect.objectContaining({ version: locked.version }) },
      });
    }
    const unchanged = (await service.getAlbum(a.id, user.id))!;
    expect(unchanged.version).toBe(locked.version);
    expect(unchanged.name).toBe('A');
  });

  it('detects a stale tab and returns the album as it now is', async () => {
    await start();
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    let album = await service.planPocket(a.id, user.id, a.version, { index: 0, cardId: 'x' });
    album = await service.planPocket(a.id, user.id, album.version, { index: 1, cardId: 'y' });
    const v = album.version;
    const [x, y] = album.slots;
    // Tab one swaps the two cards.
    const swapped = await service.arrange(a.id, user.id, v, [
      { slotId: x.id, index: 1 },
      { slotId: y.id, index: 0 },
    ]);
    expect(swapped.slots.map((s) => s.cardId)).toEqual(['y', 'x']);
    // Tab two still holds version v and tries to lock: refused with the latest album.
    try {
      await service.setLocked(a.id, user.id, v, [x.id], true);
      throw new Error('expected a conflict');
    } catch (err) {
      expect(err).toBeInstanceOf(AlbumError);
      const e = err as AlbumError;
      expect(e.code).toBe('stale_version');
      expect((e.details.binder as { version: number }).version).toBe(swapped.version);
    }
    // Retrying on the latest version goes through.
    const locked = await service.setLocked(a.id, user.id, swapped.version, [x.id], true);
    expect(locked.slots.find((s) => s.id === x.id)?.locked).toBe(true);
    await expectAlbumError(
      service.arrange(a.id, user.id, locked.version, [{ slotId: x.id, index: 5 }]),
      422,
      'invalid_arrangement'
    );
  });

  it('applies a layout change only with a resolution when a locked spot disappears', async () => {
    await start();
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    let album = a;
    for (const [index, cardId] of [
      [0, 'a'],
      [2, 'b'],
      [4, 'c'],
    ] as const) {
      album = await service.planPocket(a.id, user.id, album.version, { index, cardId });
    }
    album = await service.setLocked(a.id, user.id, album.version, [album.slots[1].id], true);
    const preview = await service.changeLayout(a.id, user.id, { layout: '2x2', dryRun: true });
    expect(preview.plan.conflicts).toHaveLength(1);
    expect(preview.binder.version).toBe(album.version);
    await expectAlbumError(
      service.changeLayout(a.id, user.id, { layout: '2x2', expectedVersion: album.version }),
      422,
      'needs_resolution'
    );
    const applied = await service.changeLayout(a.id, user.id, {
      layout: '2x2',
      expectedVersion: album.version,
      resolution: 'keep-order',
    });
    expect(applied.binder).toMatchObject({ layout: '2x2', slotsPerPage: 4 });
    expect(applied.binder.slots.map((s) => [s.cardId, s.index, s.locked])).toEqual([
      ['a', 0, false],
      ['b', 2, true],
      ['c', 4, false],
    ]);
    expect(applied.binder.pages).toBeGreaterThanOrEqual(3);
  });

  it('takes a cover only from the art of a card in the album, and never drops pages that hold cards', async () => {
    await start();
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '2x2',
      pages: 3,
    });
    const planned = await service.planPocket(a.id, user.id, a.version, {
      index: 5,
      cardId: 'swsh7-215',
      cardSnapshot: JSON.stringify({
        cardId: 'swsh7-215',
        cardName: 'Umbreon VMAX',
        imageLarge: 'u.png',
      }),
    });
    await expectAlbumError(
      service.updateAlbum(a.id, user.id, { cover: { kind: 'art', cardId: 'not-here' } }),
      422,
      'cover_not_in_album'
    );
    const covered = await service.updateAlbum(a.id, user.id, {
      expectedVersion: planned.version,
      cover: { kind: 'art', cardId: 'swsh7-215' },
    });
    expect(covered.cover).toEqual({
      kind: 'art',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      image: 'u.png',
    });
    await expectAlbumError(service.updateAlbum(a.id, user.id, { pages: 1 }), 422, 'pages_in_use');
    expect((await service.updateAlbum(a.id, user.id, { pages: 2, name: 'Renamed' })).name).toBe(
      'Renamed'
    );
  });

  it('finds the next attainable pocket: an owned unplaced copy first, then the cheapest plan', async () => {
    await start();
    const a = await service.createAlbum(user.id, {
      name: 'A',
      game: 'pokemon',
      layout: '3x3',
      pages: 1,
    });
    let album = await service.planPocket(a.id, user.id, a.version, {
      index: 0,
      cardId: 'pricey',
      marketPriceCents: 500,
    });
    album = await service.planPocket(a.id, user.id, album.version, {
      index: 1,
      cardId: 'cheap',
      marketPriceCents: 100,
    });
    await service.planPocket(a.id, user.id, album.version, { index: 2, cardId: 'unknown' });
    expect(await service.nextAttainablePocket(user.id)).toMatchObject({
      cardId: 'cheap',
      reason: 'planned',
      plannedPriceCents: 100,
      index: 1,
      page: 1,
      pocket: 2,
      candidates: 3,
    });
    await addLot(db, user.id, 'lot-pricey', 'pricey', 1);
    const next = await service.nextAttainablePocket(user.id);
    expect(next).toMatchObject({ cardId: 'pricey', reason: 'owned_copy', lotId: 'lot-pricey' });
    await service.fillPocket(user.id, a.id, { index: next!.index, lotId: next!.lotId! });
    expect((await service.nextAttainablePocket(user.id))?.cardId).toBe('cheap');
    expect((await service.nextAttainablePocket(user.id, { cardId: 'unknown' }))?.index).toBe(2);
    expect(await service.nextAttainablePocket(user.id, { cardId: 'nothing' })).toBeNull();
    expect(await service.nextAttainablePocket(other.id)).toBeNull();
  });
});

describe('album routes', () => {
  let db: sqlite3.Database;
  let app: express.Express;
  let user: TestUser;

  beforeAll(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    for (const sql of LEGACY_BINDER_TABLES) await runDb(db, sql);
    await migrateBinders(db);
    user = await createUser(db, 'brock');
    app = express();
    app.use(express.json());
    app.use('/api/binders', createBinderRouter(new BinderService(db)));
  });

  afterAll(async () => {
    await closeDatabase(db);
  });

  it('asks a guest to sign in instead of failing', async () => {
    expect((await request(app).get('/api/binders/albums')).status).toBe(401);
    expect((await request(app).get('/api/binders/next-pocket')).status).toBe(401);
  });

  it('accepts a draft with more than nine pockets on page 1, as the set page sends', async () => {
    // Its own collector, so the other route tests see only their albums.
    const drafter = await createUser(db, 'gary');
    const slots = Array.from({ length: 12 }, (_, i) => ({
      pageNumber: 1,
      slotPosition: i,
      cardId: `swsh7-${i + 1}`,
    }));
    const created = await request(app)
      .post('/api/binders')
      .set(drafter.auth)
      .send({ name: 'Evolving Skies: missing', game: 'pokemon', slots });
    expect(created.status).toBe(201);
    const album = await request(app)
      .get(`/api/binders/albums/${created.body.binder.id}`)
      .set(drafter.auth);
    expect(album.body.binder).toMatchObject({ layout: '3x3', pages: 2 });
    expect(album.body.binder.slots.map((s: { index: number }) => s.index)).toEqual(
      Array.from({ length: 12 }, (_, i) => i)
    );
    expect(album.body.binder.slots[9]).toMatchObject({ page: 2, row: 1, col: 1 });

    // A page size alone picks the matching layout.
    const twelve = await request(app)
      .post('/api/binders')
      .set(drafter.auth)
      .send({ name: 'Twelve', game: 'pokemon', slotsPerPage: 12 });
    const read = await request(app)
      .get(`/api/binders/albums/${twelve.body.binder.id}`)
      .set(drafter.auth);
    expect(read.body.binder).toMatchObject({ layout: '3x4', slotsPerPage: 12 });
  });

  it('creates, fills, shares without cost or account data, and resolves conflicts over HTTP', async () => {
    const created = await request(app)
      .post('/api/binders/albums')
      .set(user.auth)
      .send({ name: 'Straw Hats', game: 'onepiece', layout: '3x4', pages: 2 });
    expect(created.status).toBe(201);
    const album = created.body.binder;
    expect(album).toMatchObject({ layout: '3x4', slotsPerPage: 12, pages: 2, version: 1 });

    const planned = await request(app)
      .post(`/api/binders/albums/${album.id}/plan`)
      .set(user.auth)
      .send({
        expectedVersion: 1,
        index: 13,
        cardId: 'OP05-119',
        cardSnapshot: JSON.stringify({
          cardId: 'OP05-119',
          cardName: 'Monkey.D.Luffy',
          imageSmall: 'x.png',
        }),
        marketPriceCents: 4200,
      });
    expect(planned.status).toBe(200);
    expect(planned.body.binder.slots[0]).toMatchObject({ index: 13, page: 2, row: 1, col: 2 });

    const stale = await request(app)
      .post(`/api/binders/albums/${album.id}/lock`)
      .set(user.auth)
      .send({ expectedVersion: 1, slotIds: [planned.body.binder.slots[0].id], locked: true });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'stale_version', binder: { version: 2 } });

    const bad = await request(app)
      .post(`/api/binders/albums/${album.id}/arrange`)
      .set(user.auth)
      .send({ expectedVersion: 2, placements: [] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('invalid_request');

    const shared = await request(app).post(`/api/binders/albums/${album.id}/share`).set(user.auth);
    expect(shared.body.path).toBe(`/binders?preview=${shared.body.token}`);
    const preview = await request(app).get(`/api/binders/shared/${shared.body.token}`);
    expect(preview.status).toBe(200);
    expect(preview.body.album.pockets[0]).toEqual({
      index: 13,
      kind: 'planned',
      mirror: false,
      cardId: 'OP05-119',
      cardName: 'Monkey.D.Luffy',
      cardNumber: null,
      setName: null,
      imageSmall: 'x.png',
      imageLarge: null,
    });
    const text = JSON.stringify(preview.body);
    expect(text).not.toMatch(/4200|budget|userId|user_id|vaultLotId|price|brock/i);

    await request(app).delete(`/api/binders/albums/${album.id}/share`).set(user.auth);
    expect((await request(app).get(`/api/binders/shared/${shared.body.token}`)).status).toBe(404);

    const listed = await request(app).get('/api/binders/albums').set(user.auth);
    expect(listed.body.binders.map((b: { name: string }) => b.name)).toEqual(['Straw Hats']);
    const next = await request(app).get('/api/binders/next-pocket?cardId=OP05-119').set(user.auth);
    expect(next.body.pocket).toMatchObject({
      binderId: album.id,
      page: 2,
      pocket: 2,
      reason: 'planned',
    });
  });
});
