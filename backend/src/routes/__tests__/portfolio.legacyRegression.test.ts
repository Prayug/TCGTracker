/**
 * Regression tests for the three vault data-loss paths found in the old
 * replace-all sync, driven only through the endpoints an old client uses:
 *   1. a snapshot holding one game's cards deleted the other game's holdings
 *      and open lots;
 *   2. two purchases of the same printing collapsed into one row;
 *   3. `purchase_price || 0` turned an unknown cost into a $0 basis.
 * Each of these failed against the previous implementation.
 */
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import { PortfolioService } from '../../services/portfolioService';
import {
  buildApp,
  closeDatabase,
  createLegacySchema,
  createUser,
  openDatabase,
  runVaultMigrations,
} from '../portfolio.testHarness';

// The suite shares a busy machine with other test runs; the default 5 s is too tight there.
jest.setTimeout(30_000);

// Quotes come from the card snapshot in these tests, never from a live table.
jest.mock('../../services/canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../pricing/quoteService', () => ({
  getCardQuote: jest.fn().mockResolvedValue(null),
}));

interface LegacyEntry {
  id: string;
  card: Record<string, unknown>;
  purchasePrice: number;
  costKnown?: boolean;
  purchaseDate: string;
  quantity: number;
  condition: string;
  notes?: string;
  game?: 'pokemon' | 'onepiece';
}

const umbreon = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  set: { id: 'swsh7', name: 'Evolving Skies' },
  number: '215',
};
const luffy = {
  id: 'OP05-119',
  name: 'Monkey.D.Luffy',
  set: { id: 'OP05', name: 'Awakening of the New Era' },
  number: '119',
};

function entry(overrides: Partial<LegacyEntry> & Pick<LegacyEntry, 'id' | 'card'>): LegacyEntry {
  return {
    purchasePrice: 0,
    purchaseDate: '2026-03-01T12:00:00.000Z',
    quantity: 1,
    condition: 'near-mint',
    game: 'pokemon',
    ...overrides,
  };
}

describe('legacy vault sync never loses or invents holdings', () => {
  let db: sqlite3.Database;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    db = await openDatabase();
    await createLegacySchema(db);
    await runVaultMigrations(db);
    app = buildApp(new PortfolioService(db));
  });

  afterAll(async () => {
    await closeDatabase(db);
  });

  const collection = async (auth: { Authorization: string }) => {
    const res = await request(app).get('/api/portfolio').set(auth);
    expect(res.status).toBe(200);
    return res.body.data.collection as Array<{
      card_id: string;
      quantity: number;
      purchase_price: number | null;
      purchase_date: string | null;
      client_vault_id: string | null;
      card_data: string | null;
    }>;
  };

  it('keeps One Piece holdings and open lots when a snapshot carries only Pokémon cards', async () => {
    const user = await createUser(db, 'mira');
    const pokemon = entry({
      id: 'vault-pk-1',
      card: umbreon,
      purchasePrice: 1800,
      costKnown: true,
      notes: 'Bought at the spring show',
    });
    const onePiece = entry({
      id: 'vault-op-1',
      card: luffy,
      purchasePrice: 240,
      costKnown: true,
      quantity: 2,
      game: 'onepiece',
    });

    const first = await request(app)
      .post('/api/portfolio/sync')
      .set(user.auth)
      .send({ cards: [pokemon, onePiece] });
    expect(first.status).toBe(200);

    // The client edits one Pokémon note and syncs the active game's array only.
    const second = await request(app)
      .post('/api/portfolio/sync')
      .set(user.auth)
      .send({ cards: [{ ...pokemon, notes: 'Bought at the spring show, table 14' }] });
    expect(second.status).toBe(200);

    const rows = await collection(user.auth);
    expect(rows.map((r) => r.card_id).sort()).toEqual(['OP05-119', 'swsh7-215']);
    const op = rows.find((r) => r.card_id === 'OP05-119')!;
    expect(op.quantity).toBe(2);
    expect(op.purchase_price).toBe(240);
    expect(JSON.parse(op.card_data!).game).toBe('onepiece');

    const lots = await request(app).get('/api/portfolio/lots?openOnly=true').set(user.auth);
    expect(lots.status).toBe(200);
    const openLotCards = (lots.body.data.lots as Array<{ card_id: string }>).map((l) => l.card_id);
    expect(openLotCards.sort()).toEqual(['OP05-119', 'swsh7-215']);
  });

  it('keeps two purchases of the same printing as two acquisitions', async () => {
    const user = await createUser(db, 'tomas');
    const cheap = entry({
      id: 'vault-a',
      card: umbreon,
      purchasePrice: 1500,
      costKnown: true,
      purchaseDate: '2025-06-10T00:00:00.000Z',
    });
    const dear = entry({
      id: 'vault-b',
      card: umbreon,
      purchasePrice: 2100,
      costKnown: true,
      purchaseDate: '2026-02-20T00:00:00.000Z',
    });

    const res = await request(app)
      .post('/api/portfolio/sync')
      .set(user.auth)
      .send({ cards: [cheap, dear] });
    expect(res.status).toBe(200);

    const rows = await collection(user.auth);
    expect(rows).toHaveLength(2);
    const byId = new Map(rows.map((r) => [r.client_vault_id, r]));
    expect(byId.get('vault-a')).toMatchObject({ quantity: 1, purchase_price: 1500 });
    expect(byId.get('vault-b')).toMatchObject({ quantity: 1, purchase_price: 2100 });
    expect(String(byId.get('vault-a')!.purchase_date)).toContain('2025-06-10');
    expect(String(byId.get('vault-b')!.purchase_date)).toContain('2026-02-20');
  });

  it('does not treat an unknown cost as a $0 basis in portfolio stats', async () => {
    const user = await createUser(db, 'ines');
    const marked = (id: string) => ({ ...umbreon, id, marketPrice: 60 });
    const res = await request(app)
      .post('/api/portfolio/sync')
      .set(user.auth)
      .send({
        cards: [
          entry({ id: 'vault-paid', card: marked('fx-1'), purchasePrice: 40, costKnown: true }),
          entry({ id: 'vault-gift', card: marked('fx-2'), purchasePrice: 0, costKnown: true }),
          entry({ id: 'vault-unknown', card: marked('fx-3'), purchasePrice: 0, costKnown: false }),
        ],
      });
    expect(res.status).toBe(200);

    const stats = await request(app).get('/api/portfolio/stats').set(user.auth);
    expect(stats.status).toBe(200);
    const s = stats.body.data.stats;
    expect(s.totalCards).toBe(3);
    expect(s.totalValue).toBe(180);
    expect(s.totalInvestment).toBe(40);
    // $120 of market value sits on the two copies with a known cost of $40.
    expect(s.profitLoss).toBe(80);
    expect(s.unrealizedPnl).toBe(80);
  });
});
