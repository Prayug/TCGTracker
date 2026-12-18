/**
 * A saved slab is only compared with today's price for the same company and
 * grade. It used to be set against the raw price of the print (the only price
 * the saved row could look up), so a PSA 10 saved at $3,505.47 read as "down
 * $2,023.47 since saved" when the raw copy was $1,482. Rows saved before the
 * basis was recorded are not compared at all. Real in-memory database; every
 * listing and price here is synthetic.
 */
import sqlite3 from 'sqlite3';

let mockDb: sqlite3.Database;
jest.mock('../../db/database', () => ({ getDb: () => mockDb }));

import { dealsMigrations } from '../../db/migrationModules/deals';
import {
  ensureSavedDealBasisColumns,
  recordSavedDealBasis,
  withSavedDealBasis,
  type GradedMarketLookup,
  type SavedDealBasis,
} from '../deals/savedDealBasis';

const run = (sql: string, params: unknown[] = []) =>
  new Promise<void>((resolve, reject) =>
    mockDb.run(sql, params, (err) => (err ? reject(err) : resolve()))
  );
const columns = () =>
  new Promise<string[]>((resolve, reject) =>
    mockDb.all('PRAGMA table_info(saved_ebay_deals)', (err, rows: Array<{ name: string }>) =>
      err ? reject(err) : resolve(rows.map((r) => r.name))
    )
  );

/** The table as migration 41 creates it, before any basis column existed. */
const CREATE_SAVED = `CREATE TABLE saved_ebay_deals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, game TEXT NOT NULL,
  ebay_listing_id TEXT NOT NULL, card_id TEXT NOT NULL, unique_identifier TEXT NOT NULL,
  listing_url TEXT NOT NULL, listing_price REAL NOT NULL, shipping_price REAL NOT NULL DEFAULT 0,
  market_price_snapshot REAL NOT NULL, discount_percent_snapshot REAL NOT NULL,
  match_confidence REAL NOT NULL, listing_end_time TEXT, status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, ebay_listing_id))`;

const insertSaved = (userId: number, listingId: string, snapshot: number) =>
  run(
    `INSERT INTO saved_ebay_deals (user_id, game, ebay_listing_id, card_id, unique_identifier,
       listing_url, listing_price, shipping_price, market_price_snapshot, discount_percent_snapshot,
       match_confidence)
     VALUES (?, 'pokemon', ?, 'swsh7-215', 'swsh7|215|umbreonvmax|holofoil',
       'https://www.ebay.com/itm/1', 1000, 5, ?, 20, 0.9)`,
    [userId, listingId, snapshot]
  );

const psa10: SavedDealBasis = {
  condition: 'graded',
  grader: 'psa',
  grade: '10',
  variantKey: 'holofoil',
  cardName: 'Umbreon VMAX',
  listingTitle: 'PSA 10 Umbreon VMAX 215/203 Evolving Skies',
  shippingKnown: true,
};
const raw: SavedDealBasis = { ...psa10, condition: 'raw', grader: 'psa', grade: '10' };

// The raw price listSavedDeals looks up for the print, whatever the saved copy was.
const RAW_NOW = 1482;
const row = (listingId: string) => ({
  ebayListingId: listingId,
  cardId: 'swsh7-215',
  currentMarketValue: RAW_NOW,
});

beforeEach(async () => {
  mockDb = new sqlite3.Database(':memory:');
  await run(CREATE_SAVED);
});

describe('saved deal basis', () => {
  it('migration 263 adds the columns once and keeps every saved row', async () => {
    await insertSaved(1, 'old', 900);
    const m263 = dealsMigrations.find((m) => m.id === 263)!;
    await m263.up(mockDb);
    await m263.up(mockDb);
    expect(await columns()).toEqual(
      expect.arrayContaining([
        'deal_condition',
        'grader',
        'grade',
        'variant_key',
        'card_name',
        'listing_title',
        'shipping_known',
      ])
    );
    const kept = await new Promise<Array<{ market_price_snapshot: number }>>((resolve, reject) =>
      mockDb.all('SELECT market_price_snapshot FROM saved_ebay_deals', (err, rows) =>
        err ? reject(err) : resolve(rows as Array<{ market_price_snapshot: number }>)
      )
    );
    expect(kept).toEqual([{ market_price_snapshot: 900 }]);
  });

  it('a saved PSA 10 is compared with the PSA 10 price today, never the raw price', async () => {
    await insertSaved(1, 'slab', 3505.47);
    await recordSavedDealBasis(1, 'slab', psa10);
    const asked: Array<[string, string | null, string, string]> = [];
    const lookup: GradedMarketLookup = async (cardId, variantKey, grader, grade) => {
      asked.push([cardId, variantKey, grader, grade]);
      return 3600;
    };
    const [out] = await withSavedDealBasis(1, [row('slab')], lookup);
    expect(asked).toEqual([['swsh7-215', 'holofoil', 'psa', '10']]);
    expect(out.currentMarketValue).toBe(3600);
    expect(out.basis).toMatchObject({ condition: 'graded', grader: 'psa', grade: '10' });
    expect(out.basis?.cardName).toBe('Umbreon VMAX');
  });

  it('a saved slab with no current price for its grade shows none, not the raw price', async () => {
    await insertSaved(1, 'slab', 3505.47);
    await recordSavedDealBasis(1, 'slab', psa10);
    const [none] = await withSavedDealBasis(1, [row('slab')], async () => null);
    expect(none.currentMarketValue).toBeNull();
    const [failed] = await withSavedDealBasis(1, [row('slab')], async () => {
      throw new Error('graded lookup failed');
    });
    expect(failed.currentMarketValue).toBeNull();
  });

  it('a raw copy keeps the raw price and records no grade', async () => {
    await insertSaved(1, 'raw', 1300);
    await recordSavedDealBasis(1, 'raw', raw);
    const lookup = jest.fn(async () => 3600);
    const [out] = await withSavedDealBasis(1, [row('raw')], lookup);
    expect(lookup).not.toHaveBeenCalled();
    expect(out.currentMarketValue).toBe(RAW_NOW);
    expect(out.basis).toMatchObject({ condition: 'raw', grader: null, grade: null });
  });

  it('a row saved before the basis was recorded is not compared with today', async () => {
    await insertSaved(1, 'legacy', 1300);
    await ensureSavedDealBasisColumns();
    const [out] = await withSavedDealBasis(1, [row('legacy')], async () => 3600);
    expect(out.basis).toBeNull();
    expect(out.currentMarketValue).toBeNull();
  });

  it("reads each reader's own basis for a listing two readers saved", async () => {
    await insertSaved(1, 'shared', 3505.47);
    await insertSaved(2, 'shared', 1300);
    await recordSavedDealBasis(1, 'shared', psa10);
    await recordSavedDealBasis(2, 'shared', raw);
    const [mine] = await withSavedDealBasis(1, [row('shared')], async () => 3600);
    const [theirs] = await withSavedDealBasis(2, [row('shared')], async () => 3600);
    expect(mine.currentMarketValue).toBe(3600);
    expect(theirs.currentMarketValue).toBe(RAW_NOW);
  });

  it('adds missing columns on a table created without them, safely twice at once', async () => {
    await Promise.all([ensureSavedDealBasisColumns(), ensureSavedDealBasisColumns()]);
    expect(await columns()).toContain('deal_condition');
    expect(await withSavedDealBasis(1, [], async () => 1)).toEqual([]);
  });
});
