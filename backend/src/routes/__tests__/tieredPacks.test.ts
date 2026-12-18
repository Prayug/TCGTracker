/**
 * Play-money packs over HTTP: catalog odds, draws that survive a retry, the
 * warming and empty states, and the simulated collection staying out of the
 * real vault.
 */
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import sqlite3 from 'sqlite3';
import { env } from '../../config/env';
import { packsMigrations } from '../../db/migrationModules/packs';
import { authenticate } from '../../middleware/auth';
import { findPack } from '../../services/packs/packConfig';
import { PackDrawService } from '../../services/packs/packDrawService';
import { PackPoolService } from '../../services/packs/packPool';
import { SimulatedPullStore } from '../../services/packs/simulatedPulls';
import { allDbRows, runDb } from '../../utils/dbAsync';
import { createTieredPackRouter } from '../tieredPacks';

const SCHEMA = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     username TEXT UNIQUE NOT NULL,
     email TEXT UNIQUE NOT NULL,
     password_hash TEXT NOT NULL
   )`,
  // The vault tables as the account migrations leave them.
  `CREATE TABLE user_collections (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     quantity INTEGER DEFAULT 1,
     purchase_price REAL,
     purchase_date DATETIME,
     condition TEXT,
     notes TEXT,
     card_data TEXT,
     client_vault_id TEXT
   )`,
  `CREATE TABLE portfolio_lots (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL,
     collection_id INTEGER,
     card_id TEXT NOT NULL,
     card_name TEXT NOT NULL,
     quantity INTEGER NOT NULL DEFAULT 1,
     cost_basis REAL NOT NULL DEFAULT 0,
     acquired_at TEXT,
     sold_at TEXT,
     sale_price REAL,
     realized_pnl REAL
   )`,
  `CREATE TABLE card_mappings (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     cardId TEXT NOT NULL,
     cardName TEXT NOT NULL,
     setId TEXT NOT NULL,
     setName TEXT NOT NULL,
     cardNumber TEXT,
     rarity TEXT,
     uniqueIdentifier TEXT NOT NULL UNIQUE,
     imageSmall TEXT,
     imageLarge TEXT,
     variantKey TEXT DEFAULT 'normal'
   )`,
  `CREATE TABLE price_history (
     uniqueIdentifier TEXT NOT NULL DEFAULT '',
     date TEXT NOT NULL,
     source TEXT NOT NULL DEFAULT 'tcgcsv',
     marketPrice REAL,
     PRIMARY KEY (uniqueIdentifier, date, source)
   )`,
  `CREATE TABLE graded_prices (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     cardId TEXT NOT NULL,
     variantKey TEXT NOT NULL DEFAULT 'normal',
     grader TEXT NOT NULL,
     grade TEXT NOT NULL,
     price REAL,
     verified INTEGER DEFAULT 0
   )`,
  `CREATE TABLE onepiece_catalog (
     catalogId TEXT PRIMARY KEY,
     cardSetId TEXT NOT NULL,
     cardName TEXT NOT NULL,
     setId TEXT NOT NULL,
     setName TEXT NOT NULL,
     rarity TEXT,
     imageUrl TEXT,
     marketPrice REAL,
     syncedAt TEXT
   )`,
];

const starter = findPack('starter-25')!;

function openDb(): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(':memory:', (err) => (err ? reject(err) : resolve(db)));
  });
}

/** Four invented cards in every Starter bracket, normal and boosted. */
async function seedCatalog(db: sqlite3.Database): Promise<void> {
  const prices = new Set<number>();
  for (const mode of ['normal', 'boosted'] as const) {
    for (const bracket of starter.brackets[mode]) {
      const span = bracket.maxCents - bracket.minCents;
      for (let i = 0; i < 4; i++) prices.add(bracket.minCents + Math.floor((span * i) / 4));
    }
  }
  let n = 0;
  for (const cents of [...prices].sort((a, b) => a - b)) {
    n += 1;
    const uid = `test-${n}::normal`;
    await runDb(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier,
         imageSmall) VALUES (?, ?, 'swsh7', 'Evolving Skies', ?, ?, ?)`,
      [`swsh7-${n}`, `Test Card ${n}`, String(n), uid, `https://img.test/${n}.png`]
    );
    await runDb(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice)
       VALUES (?, '2026-12-05', 'tcgcsv', ?)`,
      [uid, cents / 100]
    );
  }
}

interface Harness {
  db: sqlite3.Database;
  app: express.Express;
  pools: PackPoolService;
  clock: { now: Date };
  auth: { Authorization: string };
  otherAuth: { Authorization: string };
  userId: number;
}

async function createHarness(options: { seed?: boolean } = {}): Promise<Harness> {
  const db = await openDb();
  for (const sql of SCHEMA) await runDb(db, sql);
  for (const migration of packsMigrations) await migration.up(db);
  if (options.seed !== false) await seedCatalog(db);

  const clock = { now: new Date('2026-12-18T12:00:00Z') };
  const pools = new PackPoolService({ db: () => db, now: () => clock.now, chunkRows: 10 });
  const draws = new PackDrawService(pools, { now: () => clock.now });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/packs',
    createTieredPackRouter({ draws, simulated: new SimulatedPullStore(() => db), authenticate })
  );

  const users: Array<{ id: number; auth: { Authorization: string } }> = [];
  for (const username of ['mina', 'tobias']) {
    const email = `${username}@collectors.test`;
    const { lastID } = await runDb(
      db,
      'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
      [username, email, 'not-a-real-hash']
    );
    const token = jwt.sign({ id: lastID, email, username }, env.jwt.secret, { expiresIn: '1h' });
    users.push({ id: lastID, auth: { Authorization: `Bearer ${token}` } });
  }
  return {
    db,
    app,
    pools,
    clock,
    auth: users[0].auth,
    otherAuth: users[1].auth,
    userId: users[0].id,
  };
}

function drawBody(drawId: string, extra: Record<string, unknown> = {}) {
  return { game: 'pokemon', packId: 'starter-25', mode: 'normal', drawId, excluded: [], ...extra };
}

describe('GET /api/packs/tiered', () => {
  it('lists configured chances with unknown odds while the pool is warming', async () => {
    const { app } = await createHarness();
    const res = await request(app).get('/api/packs/tiered?game=pokemon').expect(200);
    expect(res.body.pool.status).toBe('warming');
    const mode = res.body.packs[0].modes.normal;
    expect(mode.brackets.map((b: { configuredPercent: number }) => b.configuredPercent)).toEqual([
      40.6, 30.6, 25.4, 3, 0.3, 0.1,
    ]);
    // Not known yet is null, never a zero that would read as "no chance".
    expect(mode.expectedValueCents).toBeNull();
    expect(mode.beatCostPercent).toBeNull();
    expect(mode.brackets[0].candidates).toBeNull();
    expect(mode.brackets[0].available).toBeNull();
  });

  it('reports exact odds, EV and the pool they come from once it is ready', async () => {
    const { app, pools } = await createHarness();
    const pool = await pools.rebuild('pokemon');
    const res = await request(app).get('/api/packs/tiered?game=pokemon').expect(200);

    expect(res.body.pool).toMatchObject({
      status: 'ready',
      version: pool.version,
      pricesTo: '2026-12-05',
      cards: pool.entries.length,
    });
    expect(res.body.slabs).toBe(true);
    const normal = res.body.packs[0].modes.normal;
    expect(normal.available).toBe(true);
    expect(
      normal.brackets.reduce(
        (sum: number, b: { effectivePercent: number }) => sum + b.effectivePercent,
        0
      )
    ).toBeCloseTo(100, 9);
    expect(Number.isInteger(normal.expectedValueCents)).toBe(true);
    expect(normal.beatCostPercent).toBeGreaterThan(0);
    expect(normal.beatCostPercent).toBeLessThan(100);
    expect(normal.net.p10Cents).toBeLessThanOrEqual(normal.net.p50Cents);
    expect(normal.net.p50Cents).toBeLessThanOrEqual(normal.net.p90Cents);
  });

  it('rejects an unknown game', async () => {
    const { app } = await createHarness();
    await request(app).get('/api/packs/tiered?game=yugioh').expect(400);
  });
});

describe('POST /api/packs/tiered/draw', () => {
  it('answers 503 pool_warming with progress instead of hanging, then draws once ready', async () => {
    const { app, pools } = await createHarness();
    // Hold the build open so the draw has to give up waiting.
    jest.spyOn(pools, 'whenReady').mockImplementationOnce(() => pools.getState('pokemon'));

    const warming = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('first-draw-0001'))
      .expect(503);
    expect(warming.body.error).toBe('pool_warming');
    expect(warming.body.retryAfterMs).toBeGreaterThan(0);
    expect(warming.headers['retry-after']).toBeDefined();

    await pools.rebuild('pokemon');
    const ready = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('first-draw-0001'))
      .expect(200);
    expect(ready.body.pull.card.name).toMatch(/^Test Card/);
    expect(ready.headers['cache-control']).toBe('no-store');
  });

  it('pulls a card whose value is inside the bracket it reports', async () => {
    const { app, pools } = await createHarness();
    await pools.rebuild('pokemon');
    for (let i = 0; i < 40; i++) {
      const { body } = await request(app)
        .post('/api/packs/tiered/draw')
        .send(drawBody(`in-range-${String(i).padStart(4, '0')}`))
        .expect(200);
      expect(body.pull.valueCents).toBeGreaterThanOrEqual(body.bracket.minCents);
      expect(body.pull.valueCents).toBeLessThan(body.bracket.maxCents + 1);
      expect(body.pull.card.marketPrice).toBe(body.pull.rawPriceCents / 100);
      expect(body.pull.card.images.small).toMatch(/^https:\/\/img\.test\//);
    }
  });

  it('returns the same pull when the same draw is retried, even after the pool changes', async () => {
    const { app, pools, db, clock } = await createHarness();
    await pools.rebuild('pokemon');

    const first = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('retry-draw-0001'))
      .expect(200);
    expect(first.body.replayed).toBe(false);

    // A price refresh lands between the attempt and its retry.
    await runDb(
      db,
      "UPDATE price_history SET marketPrice = marketPrice + 0.01, date = '2026-12-06'"
    );
    clock.now = new Date(clock.now.getTime() + 60_000);
    const rebuilt = await pools.rebuild('pokemon');
    expect(rebuilt.version).not.toBe(first.body.poolVersion);

    const retry = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('retry-draw-0001', { excluded: ['something-else'] }))
      .expect(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.pull).toEqual(first.body.pull);
    expect(retry.body.bracket).toEqual(first.body.bracket);
    expect(retry.body.poolVersion).toBe(first.body.poolVersion);
  });

  it('rolls the same pull again from the seed when the replay memory has expired', async () => {
    const { app, pools, clock } = await createHarness();
    await pools.rebuild('pokemon');
    const first = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('seeded-draw-0001'))
      .expect(200);

    clock.now = new Date(clock.now.getTime() + 31 * 60 * 1000);
    const later = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('seeded-draw-0001'))
      .expect(200);
    expect(later.body.replayed).toBe(false);
    expect(later.body.pull).toEqual(first.body.pull);
  });

  it('skips cards already pulled this session and flags a bracket that has run out', async () => {
    const { app, pools } = await createHarness();
    const pool = await pools.rebuild('pokemon');
    const everything = pool.entries.map((entry) => entry.identity);

    const { body } = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('exhausted-0001', { excluded: everything }))
      .expect(200);
    expect(body.repeatedBracket).toBe(true);
    expect(body.pull.valueCents).toBeGreaterThanOrEqual(body.bracket.minCents);
  });

  it('answers 409 pack_empty when the pool has no card in any bracket, never a substitute', async () => {
    const { app, pools, db } = await createHarness({ seed: false });
    await runDb(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier)
       VALUES ('swsh7-900', 'Bulk Card', 'swsh7', 'Evolving Skies', '900', 'bulk::normal')`
    );
    await runDb(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice)
       VALUES ('bulk::normal', '2026-12-05', 'tcgcsv', 0.05)`
    );
    await pools.rebuild('pokemon');

    const res = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('empty-pack-0001'))
      .expect(409);
    expect(res.body.error).toBe('pack_empty');

    const catalog = await request(app).get('/api/packs/tiered?game=pokemon').expect(200);
    expect(catalog.body.packs[0].modes.normal.available).toBe(false);
    expect(catalog.body.packs[0].modes.normal.expectedValueCents).toBeNull();
  });

  it('validates the request', async () => {
    const { app } = await createHarness();
    const post = (body: Record<string, unknown>) =>
      request(app).post('/api/packs/tiered/draw').send(body);
    expect((await post(drawBody('short'))).status).toBe(400);
    expect((await post(drawBody('valid-id-0001', { mode: 'turbo' }))).status).toBe(400);
    expect((await post(drawBody('valid-id-0001', { game: 'yugioh' }))).status).toBe(400);
    expect((await post(drawBody('valid-id-0001', { packId: 'diamond-9000' }))).status).toBe(404);
    expect((await post(drawBody('valid-id-0001', { excluded: 'all' }))).status).toBe(400);
    expect(
      (await post(drawBody('valid-id-0001', { excluded: new Array(2001).fill('x') }))).status
    ).toBe(400);
  });
});

describe('the simulated collection stays out of the real vault', () => {
  async function vaultSnapshot(db: sqlite3.Database) {
    return {
      holdings: await allDbRows(db, 'SELECT * FROM user_collections ORDER BY id'),
      lots: await allDbRows(db, 'SELECT * FROM portfolio_lots ORDER BY id'),
      totals: await allDbRows(
        db,
        `SELECT
           (SELECT COUNT(*) FROM user_collections) AS holdingRows,
           (SELECT SUM(quantity) FROM user_collections) AS cardsOwned,
           (SELECT SUM(purchase_price * quantity) FROM user_collections) AS costOfHoldings,
           (SELECT COUNT(*) FROM portfolio_lots) AS lotRows,
           (SELECT SUM(cost_basis) FROM portfolio_lots) AS costBasis,
           (SELECT SUM(realized_pnl) FROM portfolio_lots) AS realizedPnl`
      ),
    };
  }

  function toSave(draw: {
    drawId: string;
    poolVersion: string;
    pull: {
      kind: string;
      valueCents: number;
      grader: string | null;
      grade: string | null;
      card: {
        id: string;
        name: string;
        number: string;
        set: { name: string };
        images?: { small?: string };
      };
    };
  }) {
    return {
      game: 'pokemon',
      simulator: 'bracket',
      drawId: draw.drawId,
      packId: 'starter-25',
      packName: 'Starter Pack',
      cardId: draw.pull.card.id,
      cardName: draw.pull.card.name,
      setName: draw.pull.card.set.name,
      cardNumber: draw.pull.card.number,
      rarity: null,
      imageUrl: draw.pull.card.images?.small ?? null,
      pullKind: draw.pull.kind,
      grader: draw.pull.grader,
      grade: draw.pull.grade,
      valueCents: draw.pull.valueCents,
      packPriceCents: 2500,
      poolVersion: draw.poolVersion,
      openedAt: '2026-12-18T12:00:00.000Z',
    };
  }

  it('opening and saving simulated packs changes nothing the vault owns, values or reports', async () => {
    const { app, pools, db, auth, userId } = await createHarness();
    await pools.rebuild('pokemon');

    // A real vault: two holdings (one with unknown cost) and one closed lot.
    await runDb(
      db,
      `INSERT INTO user_collections (user_id, card_id, card_name, quantity, purchase_price, condition)
       VALUES (?, 'swsh7-215', 'Umbreon VMAX', 2, 410.5, 'near-mint'),
              (?, 'base1-4', 'Charizard', 1, NULL, 'lightly-played')`,
      [userId, userId]
    );
    await runDb(
      db,
      `INSERT INTO portfolio_lots (user_id, card_id, card_name, quantity, cost_basis, acquired_at,
         sold_at, sale_price, realized_pnl)
       VALUES (?, 'swsh7-215', 'Umbreon VMAX', 2, 821, '2026-03-01', NULL, NULL, NULL),
              (?, 'sv3-125', 'Charizard ex', 1, 60, '2026-01-10', '2026-06-01', 95, 35)`,
      [userId, userId]
    );
    const before = await vaultSnapshot(db);

    const pulls = [];
    for (let i = 0; i < 25; i++) {
      const { body } = await request(app)
        .post('/api/packs/tiered/draw')
        .send(drawBody(`vault-proof-${String(i).padStart(4, '0')}`))
        .expect(200);
      pulls.push(toSave(body));
    }
    const saved = await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls })
      .expect(201);
    expect(saved.body.saved).toBe(25);

    const listed = await request(app)
      .get('/api/packs/simulated?game=pokemon')
      .set(auth)
      .expect(200);
    expect(listed.body.pulls).toHaveLength(25);

    expect(await vaultSnapshot(db)).toEqual(before);
    expect(before.totals).toEqual([
      {
        holdingRows: 2,
        cardsOwned: 3,
        costOfHoldings: 821,
        lotRows: 2,
        costBasis: 881,
        realizedPnl: 35,
      },
    ]);
  });

  it('saves a draw once however many times the save is retried', async () => {
    const { app, pools, auth } = await createHarness();
    await pools.rebuild('pokemon');
    const { body } = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('save-once-0001'))
      .expect(200);

    const first = await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls: [toSave(body)] });
    const again = await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls: [toSave(body)] });
    expect(first.body.saved).toBe(1);
    expect(again.body.saved).toBe(0);
    const listed = await request(app).get('/api/packs/simulated?game=pokemon').set(auth);
    expect(listed.body.pulls).toHaveLength(1);
    expect(listed.body.pulls[0]).toMatchObject({
      simulator: 'bracket',
      drawId: 'save-once-0001',
      valueCents: body.pull.valueCents,
      packPriceCents: 2500,
    });
  });

  it('keeps an unpriced pull as unknown rather than $0', async () => {
    const { app, auth } = await createHarness();
    const pull = {
      game: 'onepiece',
      simulator: 'set',
      drawId: 'OP-05-box-0001',
      packId: 'OP-05',
      packName: 'Awakening of the New Era',
      cardId: 'OP-05::OP05-001::Sabo',
      cardName: 'Sabo',
      pullKind: 'raw',
      openedAt: '2026-12-18T12:00:00.000Z',
    };
    await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls: [pull] })
      .expect(201);
    const listed = await request(app).get('/api/packs/simulated?game=onepiece').set(auth);
    expect(listed.body.pulls[0].valueCents).toBeNull();
    expect(listed.body.pulls[0].packPriceCents).toBeNull();
  });

  it('requires sign-in and keeps each account to its own pulls', async () => {
    const { app, pools, auth, otherAuth } = await createHarness();
    await pools.rebuild('pokemon');
    const { body } = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('private-0001'))
      .expect(200);

    await request(app).get('/api/packs/simulated?game=pokemon').expect(401);
    await request(app)
      .post('/api/packs/simulated')
      .send({ pulls: [toSave(body)] })
      .expect(401);

    await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls: [toSave(body)] })
      .expect(201);
    const mine = await request(app).get('/api/packs/simulated?game=pokemon').set(auth);
    const theirs = await request(app).get('/api/packs/simulated?game=pokemon').set(otherAuth);
    expect(mine.body.pulls).toHaveLength(1);
    expect(theirs.body.pulls).toHaveLength(0);

    const id = mine.body.pulls[0].id;
    await request(app).delete(`/api/packs/simulated/${id}`).set(otherAuth).expect(404);
    await request(app).delete(`/api/packs/simulated/${id}`).set(auth).expect(200);
    expect(
      (await request(app).get('/api/packs/simulated?game=pokemon').set(auth)).body.pulls
    ).toEqual([]);
  });

  it('rejects malformed pulls and clears one game at a time', async () => {
    const { app, pools, auth } = await createHarness();
    await pools.rebuild('pokemon');
    const { body } = await request(app)
      .post('/api/packs/tiered/draw')
      .send(drawBody('clear-0001'))
      .expect(200);

    const bad = { ...toSave(body), valueCents: 12.5 };
    await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls: [bad] })
      .expect(400);
    await request(app).post('/api/packs/simulated').set(auth).send({ pulls: [] }).expect(400);
    await request(app).delete('/api/packs/simulated').set(auth).expect(400);

    await request(app)
      .post('/api/packs/simulated')
      .set(auth)
      .send({ pulls: [toSave(body)] })
      .expect(201);
    const cleared = await request(app)
      .delete('/api/packs/simulated?game=onepiece')
      .set(auth)
      .expect(200);
    expect(cleared.body.removed).toBe(0);
    const removed = await request(app)
      .delete('/api/packs/simulated?game=pokemon')
      .set(auth)
      .expect(200);
    expect(removed.body.removed).toBe(1);
  });
});
