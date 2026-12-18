import sqlite3 from 'sqlite3';
import { packsMigrations } from '../../../db/migrationModules/packs';
import { allDbRows, runDb } from '../../../utils/dbAsync';
import { PackPoolService, POOL_MAX_AGE_MS, isPackEligibleSet, dollarsToCents } from '../packPool';

function openDb(): Promise<sqlite3.Database> {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(':memory:', (err) => (err ? reject(err) : resolve(db)));
  });
}

const CATALOG_SCHEMA = [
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

interface Mapping {
  cardId: string;
  name: string;
  setId?: string;
  setName?: string;
  number?: string;
  variant?: string;
  image?: string;
  prices?: Array<[date: string, source: string, price: number | null]>;
}

async function addMapping(db: sqlite3.Database, mapping: Mapping): Promise<void> {
  const uid = `${mapping.cardId}::${mapping.variant ?? 'normal'}`;
  await runDb(
    db,
    `INSERT INTO card_mappings
       (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, imageSmall, variantKey)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      mapping.cardId,
      mapping.name,
      mapping.setId ?? 'swsh7',
      mapping.setName ?? 'Evolving Skies',
      mapping.number ?? '1',
      uid,
      mapping.image ?? null,
      mapping.variant ?? 'normal',
    ]
  );
  for (const [date, source, price] of mapping.prices ?? []) {
    await runDb(
      db,
      'INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice) VALUES (?, ?, ?, ?)',
      [uid, date, source, price]
    );
  }
}

async function createDb(withPackTables = true): Promise<sqlite3.Database> {
  const db = await openDb();
  for (const sql of CATALOG_SCHEMA) await runDb(db, sql);
  if (withPackTables) for (const migration of packsMigrations) await migration.up(db);
  return db;
}

function service(db: sqlite3.Database, clock = { now: new Date('2026-12-18T12:00:00Z') }) {
  const errors: string[] = [];
  let pauses = 0;
  const pools = new PackPoolService({
    db: () => db,
    now: () => clock.now,
    pause: async () => {
      pauses += 1;
    },
    chunkRows: 2,
    onError: (message) => errors.push(message),
  });
  return { pools, errors, clock, pauses: () => pauses };
}

describe('pool eligibility helpers', () => {
  it('keeps promos and product pseudo-sets out of packs', () => {
    expect(isPackEligibleSet('swsh7', 'Evolving Skies')).toBe(true);
    expect(isPackEligibleSet('swshp', 'SWSH Black Star Promos')).toBe(false);
    expect(isPackEligibleSet('mcd21', "McDonald's Collection 2021")).toBe(false);
    expect(isPackEligibleSet('jumbocards', 'Jumbo Cards')).toBe(false);
    expect(isPackEligibleSet('x', 'World Championship Decks')).toBe(false);
  });

  it('turns dollars into whole cents and unknown into null, never 0', () => {
    expect(dollarsToCents(12.34)).toBe(1234);
    expect(dollarsToCents(0.1 + 0.2)).toBe(30);
    expect(dollarsToCents(null)).toBeNull();
    expect(dollarsToCents(Number.NaN)).toBeNull();
  });
});

describe('building the Pokémon pool', () => {
  let db: sqlite3.Database;

  beforeEach(async () => {
    db = await createDb();
    // Latest date wins; the best market price on that date stands for the card.
    await addMapping(db, {
      cardId: 'swsh7-215',
      name: 'Umbreon VMAX',
      number: '215',
      image: 'https://img.test/umbreon.png',
      prices: [
        ['2026-12-01', 'tcgcsv', 10],
        ['2026-12-05', 'tcgcsv', 12.34],
        ['2026-12-05', 'tcgdex', 12.5],
        ['2026-12-10', 'cardmarket', 99],
      ],
    });
    // The reverse-holo variant of the same card id is worth more.
    await addMapping(db, {
      cardId: 'swsh7-215',
      name: 'Umbreon VMAX',
      number: '215',
      variant: 'reverseholofoil',
      prices: [['2026-12-05', 'tcgcsv', 20]],
    });
    // Same physical card under a TCGCSV id: must collapse into the one above.
    await addMapping(db, {
      cardId: 'tcgcsv-9001',
      name: 'Umbreon VMAX',
      number: '215',
      prices: [['2026-12-05', 'tcgcsv', 21]],
    });
    await addMapping(db, {
      cardId: 'swsh7-1',
      name: 'Pinsir',
      number: '1',
      prices: [
        ['2026-12-01', 'tcgcsv', 0.25],
        ['2026-12-05', 'tcgcsv', null],
      ],
    });
    await addMapping(db, { cardId: 'swsh7-2', name: 'Unpriced Card', number: '2' });
    await addMapping(db, {
      cardId: 'swsh7-3',
      name: 'Zero Card',
      number: '3',
      prices: [['2026-12-05', 'tcgcsv', 0]],
    });
    await addMapping(db, {
      cardId: 'swshp-1',
      name: 'Promo Card',
      setId: 'swshp',
      setName: 'SWSH Black Star Promos',
      prices: [['2026-12-05', 'tcgcsv', 40]],
    });
    await addMapping(db, {
      cardId: 'base1-4',
      name: 'Charizard',
      setId: 'base1',
      setName: 'Base Set',
      number: '4',
      prices: [['2026-11-30', 'catalog_fallback', 350]],
    });
    await runDb(
      db,
      `INSERT INTO graded_prices (cardId, variantKey, grader, grade, price, verified) VALUES
         ('swsh7-215', 'normal', 'psa', '10', 900, 1),
         ('swsh7-215', 'reverseholofoil', 'psa', '10', 700, 1),
         ('base1-4', 'normal', 'psa', '10', 12000, 0),
         ('tcgcsv-9001', 'normal', 'psa', '9', 300, 1)`
    );
  });

  it('prices each card from its latest dated row and leaves unknown prices out', async () => {
    const { pools, pauses } = service(db);
    const pool = await pools.rebuild('pokemon');

    expect(pool.entries.map((e) => [e.cardId, e.priceCents, e.psa10Cents, e.band])).toEqual([
      ['base1-4', 35000, null, 'vintage'],
      // Reverse holo ($20.00) stands for the card; its own PSA 10 is preferred
      // over the pricier normal-variant slab; the TCGCSV twin is collapsed.
      ['swsh7-215', 2000, 70000, 'modern'],
    ]);
    expect(pool.pricesFrom).toBe('2026-11-30');
    expect(pool.pricesTo).toBe('2026-12-05');
    // Eight mapping rows read two at a time.
    expect(pauses()).toBe(4);
  });

  it('gives the same version for the same data and a new one when a price moves', async () => {
    const first = await service(db).pools.rebuild('pokemon');
    const second = await service(db, { now: new Date('2026-12-19T00:00:00Z') }).pools.rebuild(
      'pokemon'
    );
    expect(second.version).toBe(first.version);

    await runDb(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice)
       VALUES ('base1-4::normal', '2026-12-06', 'tcgcsv', 360)`
    );
    const third = await service(db).pools.rebuild('pokemon');
    expect(third.version).not.toBe(first.version);
    expect(third.pricesTo).toBe('2026-12-06');
  });

  it('answers "warming" with progress while the first build runs, then "ready"', async () => {
    const { pools } = service(db);
    const state = await pools.getState('pokemon');
    expect(state.status).toBe('warming');

    const ready = await pools.whenReady('pokemon', 5000);
    expect(ready.status).toBe('ready');
    expect(ready.status === 'ready' && ready.pool.entries).toHaveLength(2);
  });

  it('serves the stored pool after a restart without reading price history again', async () => {
    const first = await service(db).pools.rebuild('pokemon');
    // If the restarted service rebuilt instead of loading, this would fail.
    await runDb(db, 'DROP TABLE price_history');

    const restarted = service(db);
    const state = await restarted.pools.getState('pokemon');
    expect(state.status).toBe('ready');
    expect(state.status === 'ready' && state.pool.version).toBe(first.version);
    expect(state.status === 'ready' && state.refreshing).toBe(false);
  });

  it('keeps serving a stale pool while it rebuilds in the background', async () => {
    const run = service(db);
    const first = await run.pools.rebuild('pokemon');

    await runDb(
      db,
      `INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice)
       VALUES ('base1-4::normal', '2026-12-17', 'tcgcsv', 400)`
    );
    run.clock.now = new Date(run.clock.now.getTime() + POOL_MAX_AGE_MS + 1);

    const stale = await run.pools.getState('pokemon');
    expect(stale.status === 'ready' && stale.pool.version).toBe(first.version);
    expect(stale.status === 'ready' && stale.refreshing).toBe(true);

    const fresh = await run.pools.rebuild('pokemon');
    expect(fresh.version).not.toBe(first.version);
    const after = await run.pools.getState('pokemon');
    expect(after.status === 'ready' && after.pool.version).toBe(fresh.version);
    expect(after.status === 'ready' && after.refreshing).toBe(false);
  });

  it('reports a failed build, waits out a cooldown, then recovers', async () => {
    await runDb(db, 'ALTER TABLE card_mappings RENAME TO card_mappings_gone');
    const run = service(db);

    await expect(run.pools.rebuild('pokemon')).rejects.toThrow(/card_mappings/);
    const failed = await run.pools.getState('pokemon');
    expect(failed.status).toBe('failed');
    expect(run.errors.some((message) => message.includes('build failed'))).toBe(true);

    await runDb(db, 'ALTER TABLE card_mappings_gone RENAME TO card_mappings');
    // Still inside the cooldown: no new build is started.
    expect((await run.pools.getState('pokemon')).status).toBe('failed');

    run.clock.now = new Date(run.clock.now.getTime() + 31_000);
    const recovered = await run.pools.whenReady('pokemon', 5000);
    expect(recovered.status).toBe('ready');
  });

  it('still works in memory on a database that has no pack tables yet', async () => {
    const bare = await createDb(false);
    await addMapping(bare, {
      cardId: 'swsh7-9',
      name: 'Lone Card',
      number: '9',
      prices: [['2026-12-05', 'tcgcsv', 5]],
    });
    const run = service(bare);
    const pool = await run.pools.rebuild('pokemon');
    expect(pool.entries).toHaveLength(1);
    expect((await run.pools.getState('pokemon')).status).toBe('ready');
    expect(run.errors.join(' ')).toMatch(/pack pool/i);
  });

  it('stores one compact row per game', async () => {
    await service(db).pools.rebuild('pokemon');
    const rows = await allDbRows<{ game: string; cardCount: number; payload: string }>(
      db,
      'SELECT game, cardCount, payload FROM pack_pools'
    );
    expect(rows.map((row) => [row.game, row.cardCount])).toEqual([['pokemon', 2]]);
    expect(JSON.parse(rows[0].payload)).toHaveLength(2);
  });
});

describe('building the One Piece pool', () => {
  it('uses catalog prices, has no slabs and drops unpriced cards', async () => {
    const db = await createDb();
    await runDb(
      db,
      `INSERT INTO onepiece_catalog
         (catalogId, cardSetId, cardName, setId, setName, rarity, imageUrl, marketPrice, syncedAt)
       VALUES
         ('OP-01::OP01-120_p1::Shanks (Parallel)', 'OP01-120', 'Shanks (Parallel)', 'OP-01',
          'Romance Dawn', 'SEC', 'https://img.test/shanks.jpg', 72.01, '2026-11-29 10:00:00'),
         ('OP-01::OP01-001::Roronoa Zoro', 'OP01-001', 'Roronoa Zoro', 'OP-01',
          'Romance Dawn', 'L', NULL, NULL, '2026-11-29 10:00:00'),
         ('OP-01::OP01-002::Trafalgar Law', 'OP01-002', 'Trafalgar Law', 'OP-01',
          'Romance Dawn', 'L', NULL, 0, '2026-11-29 10:00:00')`
    );
    const pool = await service(db).pools.rebuild('onepiece');
    expect(pool.entries).toHaveLength(1);
    expect(pool.entries[0]).toMatchObject({
      cardId: 'OP-01::OP01-120_p1::Shanks (Parallel)',
      number: 'OP01-120',
      priceCents: 7201,
      psa10Cents: null,
      band: 'onepiece',
      priceDate: '2026-11-29',
    });
    expect(pool.index.candidates.every((candidate) => candidate.kind === 'raw')).toBe(true);
  });
});
