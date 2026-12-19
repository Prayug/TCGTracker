/**
 * The history endpoints: the account answer reads only the signed-in user's
 * lots and is cached per collection version; the device answer validates
 * what it is sent and stores nothing.
 */
import express from 'express';
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import { PortfolioService } from '../../services/portfolioService';
import { PortfolioHistoryService, type MarkPoint } from '../../services/portfolioHistory';
import { createPortfolioRouter } from '../portfolio';
import {
  closeDatabase,
  countingIds,
  createLegacySchema,
  createUser,
  openDatabase,
  runVaultMigrations,
  tableCount,
  tickingClock,
} from '../portfolio.testHarness';

const marks = new Map<string, MarkPoint[]>([
  [
    'pokemon|swsh7-215|holofoil',
    [
      { day: '2026-12-10', cents: 100000 },
      { day: '2026-12-15', cents: 110000 },
    ],
  ],
]);

describe('portfolio history routes', () => {
  let db: sqlite3.Database;
  let app: express.Express;
  let loadMarks: jest.Mock;

  beforeEach(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    const service = new PortfolioService(db, {
      now: tickingClock(),
      newId: countingIds(),
      resolveQuote: async () => null,
    });
    loadMarks = jest.fn(async () => marks);
    const history = new PortfolioHistoryService({
      loadMarks,
      now: () => new Date('2026-12-18T12:00:00.000Z'),
    });
    app = express();
    app.use(express.json({ limit: '20mb' }));
    app.use('/api/portfolio', createPortfolioRouter(service, history));
  });

  afterEach(async () => {
    await closeDatabase(db);
  });

  const lotInput = (lotId: string, quantity: number) => ({
    lotId,
    game: 'pokemon',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    variant: 'holofoil',
    condition: 'near-mint',
    quantity,
    cost: { state: 'known', unitCents: 90000 },
    acquiredAt: '2026-12-12',
  });

  it('answers from the signed-in account only, cached until the collection changes', async () => {
    const alice = await createUser(db, 'alice');
    const bob = await createUser(db, 'bob');
    const add = (user: typeof alice, lotId: string, quantity: number, seq: number) =>
      request(app)
        .post('/api/portfolio/vault/mutations')
        .set(user.auth)
        .send({
          mutations: [
            {
              mutationId: `${lotId}-m`,
              deviceId: `${user.username}-device`,
              seq,
              baseVersion: 0,
              ops: [{ type: 'lot.create', lot: lotInput(lotId, quantity) }],
            },
          ],
        })
        .expect(200);
    await add(alice, 'a1', 2, 1);
    await add(bob, 'b1', 5, 1);

    await request(app).get('/api/portfolio/vault/history?game=pokemon').expect(401);
    const first = await request(app)
      .get('/api/portfolio/vault/history?game=pokemon&days=30')
      .set(alice.auth)
      .expect(200);
    const h = first.body.data.history;
    expect(first.body.data.cached).toBe(false);
    expect(h.from).toBe('2026-11-19');
    expect(h.to).toBe('2026-12-18');
    // Alice's two copies, bought Dec 12 at $900 and marked $1,000 then $1,100.
    expect(h.totals.depositsCents).toBe(180000);
    expect(h.totals.acquisitionsCents).toBe(200000);
    expect(h.totals.movementCents).toBe(20000);
    // Dec 15's mark is 3 days old on Dec 18 (inside the 7-day limit).
    expect(h.totals.endValueCents).toBe(220000);

    const again = await request(app)
      .get('/api/portfolio/vault/history?game=pokemon&days=30')
      .set(alice.auth)
      .expect(200);
    expect(again.body.data.cached).toBe(true);
    expect(loadMarks).toHaveBeenCalledTimes(1);

    await add(alice, 'a2', 1, 2);
    const changed = await request(app)
      .get('/api/portfolio/vault/history?game=pokemon&days=30')
      .set(alice.auth)
      .expect(200);
    expect(changed.body.data.cached).toBe(false);
    expect(changed.body.data.history.totals.depositsCents).toBe(270000);
  });

  it('computes a device answer from the lots it is sent, refusing malformed input and storing nothing', async () => {
    const lot = {
      ...lotInput('g1', 1),
      createdAt: '2026-12-12T10:00:00.000Z',
      deletedAt: null,
      grade: null,
      card: { set: { id: 'swsh7', name: 'Evolving Skies' } },
      sales: [],
    };
    const res = await request(app)
      .post('/api/portfolio/history/device')
      .send({ game: 'pokemon', days: 30, lots: [lot] })
      .expect(200);
    expect(res.body.data.history.totals.endValueCents).toBe(110000);
    expect(res.body.data.history.attribution.set[0].label).toBe('Evolving Skies');
    expect(await tableCount(db, 'vault_lots')).toBe(0);

    const bad = await request(app)
      .post('/api/portfolio/history/device')
      .send({ game: 'pokemon', lots: [{ ...lot, quantity: -1 }] })
      .expect(400);
    expect(bad.body.issues[0].path).toBe('lots.0.quantity');
  });
});
