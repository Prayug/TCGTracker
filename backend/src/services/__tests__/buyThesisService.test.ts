import type { Database } from 'sqlite3';
import { getDb } from '../../db/database';
import { getBuyThesisForCard } from '../buyThesis/service';

/**
 * The buy analysis must price the same print the card page shows. Invented
 * card and figures; the shape mirrors what the stored tables hold: a relay
 * feed copied onto missed days, a catalog copy, a re-filed sold guide, and a
 * cheaper finish that happens to be mapped first.
 */

const exec = (db: Database, sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (err) => (err ? reject(err) : resolve())));

const SCHEMA = [
  `CREATE TABLE catalog_cards (cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL,
     setName TEXT NOT NULL, cardNumber TEXT, rarity TEXT, setReleaseDate TEXT, tcgplayerPrices TEXT,
     syncedAt TEXT, language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE card_mappings (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL, cardNumber TEXT,
     rarity TEXT, uniqueIdentifier TEXT NOT NULL UNIQUE, variantKey TEXT DEFAULT 'normal',
     language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL,
     source TEXT NOT NULL, productId INTEGER, price REAL, subTypeName TEXT, lowPrice REAL,
     highPrice REAL, marketPrice REAL, volume INTEGER,
     PRIMARY KEY (uniqueIdentifier, date, source))`,
  `CREATE TABLE graded_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     variantKey TEXT NOT NULL DEFAULT 'normal', grader TEXT NOT NULL, grade TEXT NOT NULL,
     price REAL, soldListings INTEGER, fetchedAt TEXT, productId TEXT, verified INTEGER DEFAULT 0,
     sourceUrl TEXT, lastSoldDate TEXT, lastSoldPrice REAL, listedLow REAL, listedAvg REAL,
     listedCount INTEGER, listedFetchedAt TEXT)`,
  `CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, runType TEXT NOT NULL,
     runDate TEXT, status TEXT NOT NULL, completedAt TEXT)`,
  `CREATE TABLE population_cache (cardId TEXT, payload TEXT, fetchedAt TEXT)`,
  `CREATE TABLE prediction_runs (id INTEGER PRIMARY KEY AUTOINCREMENT)`,
  `CREATE TABLE card_predictions (card_id TEXT, run_id INTEGER, current_price REAL,
     expected_30d_return REAL, expected_90d_return REAL, confidence_score REAL, reliability TEXT,
     forecast_approach TEXT, forecast_meta_json TEXT)`,
];

const FOX = 'tst1-215';
const FOX_HOLO = 'tst1|215|emberfoxvmax|holofoil';
const FOX_REVERSE = 'tst1|215|emberfoxvmax|reverseholofoil';
const MOTH = 'tst1-107';
const MOTH_HOLO = 'tst1|107|goldmothstar|holofoil';
const NOW = new Date('2026-12-18T20:00:00Z');

const day = (offset: number): string =>
  new Date(Date.UTC(2026, 8, 1 + offset)).toISOString().slice(0, 10);

async function seed(db: Database): Promise<void> {
  for (const sql of SCHEMA) await exec(db, sql);
  await exec(
    db,
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber, rarity, setReleaseDate, syncedAt)
     VALUES (?, 'Emberfox VMAX', 'tst1', 'Test Skies', '215', 'Rare Secret', '2021/08/27', '2026-11-30 06:36:04')`,
    [FOX]
  );
  // The cheaper finish is mapped first, as it can be in the stored table.
  for (const [uid, variant] of [
    [FOX_REVERSE, 'reverseHolofoil'],
    [FOX_HOLO, 'holofoil'],
  ]) {
    await exec(
      db,
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, rarity, uniqueIdentifier, variantKey)
       VALUES (?, 'Emberfox VMAX', 'tst1', 'Test Skies', '215', 'Rare Secret', ?, ?)`,
      [FOX, uid, variant]
    );
  }

  const history = (uid: string, date: string, source: string, market: number) =>
    exec(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, productId, price, marketPrice)
       VALUES (?, ?, ?, 246723, ?, ?)`,
      [uid, date, source, market, market]
    );
  const run = (date: string, completedAt: string) =>
    exec(
      db,
      `INSERT INTO sync_runs (runType, runDate, status, completedAt) VALUES ('price_update', ?, 'completed', ?)`,
      [date, completedAt]
    );

  // 1 September to 30 November: a real relay read every day, drifting upward.
  for (let offset = 0; offset <= 90; offset++) {
    const date = day(offset);
    await run(date, `${date} 07:18:00`);
    await history(FOX_HOLO, date, 'tcgdex', 1900 + offset * 2 + (offset % 5) * 9);
    await history(FOX_REVERSE, date, 'tcgdex', 10 + (offset % 4) * 0.25);
  }
  const lastRead = 1900 + 90 * 2 + (90 % 5) * 9;
  // 1-3 December: no run; the 30 November figures were copied forward.
  for (const date of ['2026-12-01', '2026-12-02', '2026-12-03']) {
    await history(FOX_HOLO, date, 'tcgdex', lastRead);
  }
  // 4-5 December: real reads, backfilled on the 18th.
  await run('2026-12-04', '2026-12-18 09:07:20');
  await run('2026-12-05', '2026-12-18 10:10:56');
  await history(FOX_HOLO, '2026-12-04', 'tcgdex', 2069.14);
  await history(FOX_HOLO, '2026-12-05', 'tcgdex', 2069.14);
  // 6-18 December: no run; copies of the 30 November figures again.
  for (let d = 6; d <= 18; d++) {
    await history(FOX_HOLO, `2026-12-${String(d).padStart(2, '0')}`, 'tcgdex', lastRead);
  }
  // A mixed-condition sold guide, one chart point re-filed every day since 24 September.
  for (let offset = 23; offset <= 108; offset++) {
    await history(FOX_HOLO, day(offset), 'pricecharting_sold', 1876.17);
  }
  // The catalog copy, unchanged since mid October.
  for (let offset = 46; offset <= 108; offset++) {
    await history(FOX_HOLO, day(offset), 'catalog_fallback', 2264.7);
  }

  const graded = (
    variantKey: string,
    grader: string,
    grade: string,
    price: number,
    fetchedAt: string
  ) =>
    exec(
      db,
      `INSERT INTO graded_prices (cardId, variantKey, grader, grade, price, soldListings, listedCount, fetchedAt, verified)
       VALUES (?, ?, ?, ?, ?, 30, 12, ?, 1)`,
      [FOX, variantKey, grader, grade, price, fetchedAt]
    );
  // The reverse holo's guides sort after the holo's by row order.
  await graded('holofoil', 'ungraded', 'ungraded', 1612.5, '2026-12-18 09:21:49');
  await graded('holofoil', 'psa', '10', 3237.83, '2026-12-18 09:21:49');
  await graded('holofoil', 'psa', '9', 1950, '2026-12-18 09:21:49');
  await graded('reverseHolofoil', 'ungraded', 'ungraded', 9.75, '2026-12-18 09:21:49');
  await graded('reverseHolofoil', 'psa', '10', 85, '2026-12-18 09:21:49');
  await graded('reverseHolofoil', 'psa', '9', 30, '2026-12-18 09:21:49');

  // A second card whose PSA 10 guide is far above the last sale of that slab.
  await exec(
    db,
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, cardNumber, rarity, setReleaseDate, syncedAt)
     VALUES (?, 'Goldmoth Star', 'tst1', 'Test Skies', '107', 'Rare Holo Star', '2021/08/27', '2026-11-30 06:36:04')`,
    [MOTH]
  );
  await exec(
    db,
    `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, rarity, uniqueIdentifier, variantKey)
     VALUES (?, 'Goldmoth Star', 'tst1', 'Test Skies', '107', 'Rare Holo Star', ?, 'holofoil')`,
    [MOTH, MOTH_HOLO]
  );
  for (let offset = 60; offset <= 90; offset++) {
    await history(MOTH_HOLO, day(offset), 'tcgdex', 4000 + offset);
  }
  const thinSlab = (
    grader: string,
    grade: string,
    price: number,
    sold: number | null,
    soldOn: string | null
  ) =>
    exec(
      db,
      `INSERT INTO graded_prices (cardId, variantKey, grader, grade, price, soldListings, listedCount, fetchedAt, verified, lastSoldPrice, lastSoldDate)
       VALUES (?, 'holofoil', ?, ?, ?, 4, 0, '2026-12-18 09:21:49', 1, ?, ?)`,
      [MOTH, grader, grade, price, sold, soldOn]
    );
  await thinSlab('ungraded', 'ungraded', 4100, null, null);
  await thinSlab('psa', '10', 365750, 49000, '2026-10-02');
  await thinSlab('psa', '9', 21000, 18500, '2026-11-20');
}

describe('buy thesis reference price', () => {
  beforeAll(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: NOW });
    await seed(getDb());
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('prices the default finish, not whichever mapping row comes first', async () => {
    const analysis = await getBuyThesisForCard(FOX);
    // Old behaviour: `LIMIT 1` took the reverse holo and analysed a $10 card.
    expect(analysis?.currentPrice).toBeGreaterThan(1000);
  });

  it('uses the last real TCGplayer read, not a re-filed sold guide or a copy', async () => {
    const analysis = await getBuyThesisForCard(FOX);
    // Old behaviour: 1876.17, the sold guide's September chart point, treated as today's quote.
    expect(analysis?.currentPrice).toBe(2069.14);
  });

  it('does not count restated rows as price points', async () => {
    const analysis = await getBuyThesisForCard(FOX);
    // 91 daily reads plus the two backfilled days. The 16 copies are not observations.
    expect(analysis?.evidenceClock.priceObservations.counted).toBe(93);
  });

  it('reads graded guides for the same finish', async () => {
    const analysis = await getBuyThesisForCard(FOX);
    const spread = analysis?.signals.find((signal) => signal.id === 'grading_spread');
    // Old behaviour: the last row of any finish won, so the holo was compared with an $85 slab.
    expect(spread?.evidence.psa10).toBe(3237.83);
    expect(spread?.evidence.raw).toBe(1612.5);
  });

  it('withholds a PSA 10 guide that is more than double the last sale of that slab', async () => {
    const analysis = await getBuyThesisForCard(MOTH);
    // Old behaviour: a $365,750 extrapolated guide against a $49,000 sale drove a grading signal.
    expect(analysis?.signals.find((signal) => signal.id === 'grading_spread')).toBeUndefined();
    expect(JSON.stringify(analysis?.signals)).not.toContain('365750');
  });

  it('says which print, feed and day the analysis priced', async () => {
    const analysis = await getBuyThesisForCard(FOX);
    expect(analysis?.priceBasis).toMatchObject({
      finish: 'holofoil',
      finishLabel: 'Holofoil',
      finishDefaulted: true,
      feed: 'tcgdex',
      kind: 'market_mark',
      marketplace: 'tcgplayer',
      condition: 'Near Mint',
      observedDay: '2026-12-05',
      restatedRowsDropped: 16,
    });
    expect(analysis?.priceBasis.finishes.map((f) => f.variantKey)).toEqual([
      'holofoil',
      'reverseHolofoil',
    ]);
    // The same cents and the same day the quote endpoints give for this print.
    expect(analysis?.priceBasis.quote).toMatchObject({
      purpose: 'market_mark',
      line: { text: '$2,069.14 · Holofoil · Near Mint · Dec 5, 2026' },
    });
    expect(analysis?.priceBasis.quote?.traceRef).toMatch(/^qt1-[0-9a-f]{24}$/);
  });

  it('does not call a sold guide and a market mark a source disagreement', async () => {
    const analysis = await getBuyThesisForCard(FOX);
    // Old behaviour: the $1,876 guide against the $2,265 catalog copy read as feeds disagreeing.
    expect(
      analysis?.signals.find((signal) => signal.id === 'source_inconsistency')
    ).toBeUndefined();
  });

  it('analyses the finish that was asked for', async () => {
    const reverse = await getBuyThesisForCard(FOX, { variant: 'reverseHolofoil' });
    expect(reverse?.currentPrice).toBe(10.5);
    expect(reverse?.priceBasis).toMatchObject({
      finish: 'reverseHolofoil',
      finishLabel: 'Reverse Holofoil',
      finishDefaulted: false,
      feed: 'tcgdex',
      observedDay: '2026-11-30',
    });
    const spread = reverse?.signals.find((signal) => signal.id === 'grading_spread');
    expect(spread?.evidence.psa10).toBe(85);
    expect(spread?.evidence.raw).toBe(9.75);
  });

  it('reports no price for a finish the card does not have', async () => {
    const missing = await getBuyThesisForCard(FOX, { variant: '1stEditionHolofoil' });
    expect(missing?.currentPrice).toBeNull();
    expect(missing?.category).toBe('insufficient_data');
    expect(missing?.priceBasis).toMatchObject({ feed: null, observedDay: null, quote: null });
  });

  it('gives the same result every time for the same cutoff', async () => {
    const first = await getBuyThesisForCard(FOX, { asOf: '2026-12-18T20:00:00Z' });
    const second = await getBuyThesisForCard(FOX, { asOf: '2026-12-18T20:00:00Z' });
    expect(second).toEqual(first);
    expect(first?.currentPrice).toBe(2069.14);
    // Before the backfill landed, the newest known read was 30 November.
    const earlier = await getBuyThesisForCard(FOX, { asOf: '2026-12-10T12:00:00Z' });
    expect(earlier?.currentPrice).toBe(1900 + 90 * 2);
    expect(earlier?.priceBasis.quote?.line.day).toBe('2026-11-30');
  });

  it('returns nothing for a card it has never seen', async () => {
    expect(await getBuyThesisForCard('nope-1')).toBeNull();
  });
});
