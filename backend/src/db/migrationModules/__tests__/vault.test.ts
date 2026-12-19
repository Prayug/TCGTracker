/**
 * The vault migration inside the real migration chain: a database built by
 * the production bootstrap ends up with the lot store, the legacy tables the
 * import reads still have the columns it expects, and the service works on it.
 */
import { getDb, initializeDatabase } from '../../database';
import { runMigrations } from '../../migrations';
import { PortfolioService } from '../../../services/portfolioService';
import { allDbRows, getDbRow, runDb } from '../../../utils/dbAsync';

jest.mock('../../../services/canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../../pricing/quoteService', () => ({
  getCardQuote: jest.fn().mockResolvedValue(null),
}));

describe('vault migration in the full chain', () => {
  beforeAll(async () => {
    // The bootstrap schedules a vacuum and a recurring checkpoint on real
    // timers; left running they keep the test process alive after the run.
    const handle = { ref: () => handle, unref: () => handle };
    const timeout = jest.spyOn(global, 'setTimeout').mockImplementation((() => handle) as never);
    const interval = jest.spyOn(global, 'setInterval').mockImplementation((() => handle) as never);
    try {
      await initializeDatabase();
    } finally {
      timeout.mockRestore();
      interval.mockRestore();
    }
    await runMigrations(getDb());
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      getDb().close((err) => (err ? reject(err) : resolve()))
    );
  });

  const columns = async (table: string) =>
    (await allDbRows<{ name: string }>(getDb(), `PRAGMA table_info(${table})`)).map((c) => c.name);

  it('creates the lot store and records the migration', async () => {
    const db = getDb();
    const tables = (
      await allDbRows<{ name: string }>(
        db,
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'vault_%' ORDER BY name`
      )
    ).map((row) => row.name);
    expect(tables).toEqual([
      'vault_accounts',
      'vault_devices',
      'vault_legacy_imports',
      'vault_lot_changes',
      'vault_lot_links',
      'vault_lot_sales',
      'vault_lots',
      'vault_mutations',
      'vault_recovery',
    ]);
    expect(await getDbRow(db, 'SELECT id, name FROM migrations WHERE id = 100')).toEqual({
      id: 100,
      name: 'vault_lot_store',
    });
    // Running the chain again is a no-op.
    await runMigrations(db);
  });

  it('still has every legacy column the import reads', async () => {
    expect(await columns('user_collections')).toEqual(
      expect.arrayContaining([
        'id',
        'user_id',
        'card_id',
        'card_name',
        'quantity',
        'purchase_price',
        'purchase_date',
        'condition',
        'notes',
        'card_data',
        'client_vault_id',
      ])
    );
    expect(await columns('portfolio_lots')).toEqual(
      expect.arrayContaining([
        'id',
        'user_id',
        'collection_id',
        'card_id',
        'card_name',
        'quantity',
        'cost_basis',
        'acquired_at',
        'sold_at',
        'sale_price',
        'realized_pnl',
        'condition',
        'notes',
      ])
    );
  });

  it('refuses a cost that is neither a known amount nor explicitly unknown', async () => {
    const db = getDb();
    await runDb(
      db,
      `INSERT INTO users (username, email, password_hash) VALUES ('schema', 'schema@collectors.test', 'x')`
    );
    const user = await getDbRow<{ id: number }>(
      db,
      `SELECT id FROM users WHERE username = 'schema'`
    );
    const insert = (state: string, cents: number | null, game = 'pokemon') =>
      runDb(
        db,
        `INSERT INTO vault_lots
           (user_id, lot_id, game, card_id, card_name, condition, quantity, cost_state,
            cost_unit_cents, origin, game_source, version, created_version, created_at, updated_at)
         VALUES (?, ?, ?, 'c', 'n', 'raw', 1, ?, ?, 'client', 'explicit', 1, 1, 't', 't')`,
        [user!.id, `${state}-${cents}-${game}`, game, state, cents]
      );
    await expect(insert('unknown', 0)).rejects.toThrow(/CHECK/);
    await expect(insert('known', null)).rejects.toThrow(/CHECK/);
    await expect(insert('known', -1)).rejects.toThrow(/CHECK/);
    await expect(insert('free', 0)).rejects.toThrow(/CHECK/);
    await expect(insert('known', 0, 'lorcana')).rejects.toThrow(/CHECK/);
    await expect(insert('known', 0)).resolves.toBeDefined();
    await expect(insert('unknown', null)).resolves.toBeDefined();
  });

  it('serves an account from a database the production bootstrap built', async () => {
    const db = getDb();
    await runDb(
      db,
      `INSERT INTO users (username, email, password_hash) VALUES ('chain', 'chain@collectors.test', 'x')`
    );
    const user = await getDbRow<{ id: number }>(
      db,
      `SELECT id FROM users WHERE username = 'chain'`
    );
    await runDb(
      db,
      `INSERT INTO user_collections (user_id, card_id, card_name, quantity, purchase_price, condition)
       VALUES (?, 'swsh7-215', 'Umbreon VMAX', 2, 1500, 'near-mint')`,
      [user!.id]
    );
    const service = new PortfolioService(db);
    const { lots } = await service.listVaultLots(user!.id);
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({
      cardId: 'swsh7-215',
      quantity: 2,
      cost: { state: 'legacy_unverified', unitCents: 150000 },
      origin: 'legacy_migration',
    });
    const result = await service.applyVaultMutations(user!.id, {
      mutations: [
        {
          mutationId: 'm1',
          deviceId: 'phone',
          seq: 1,
          baseVersion: 1,
          ops: [
            {
              type: 'lot.sell',
              lotId: lots[0].lotId,
              sale: { saleId: 's1', quantity: 1, unitPriceCents: 200000, soldAt: '2026-12-01' },
            },
          ],
        },
      ],
    });
    expect(result.results[0].status).toBe('applied');
    // Foreign keys are on in the bootstrap: a sale cannot point at a lot that does not exist.
    await expect(
      runDb(
        db,
        `INSERT INTO vault_lot_sales
           (user_id, lot_id, sale_id, quantity, unit_price_cents, sold_at, version, created_at)
         VALUES (?, 'no-such-lot', 's2', 1, 1, '2026-12-01', 1, 't')`,
        [user!.id]
      )
    ).rejects.toThrow(/FOREIGN KEY/);
  });
});
