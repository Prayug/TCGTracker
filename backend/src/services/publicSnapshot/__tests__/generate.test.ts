import fs from 'fs';
import os from 'os';
import path from 'path';
import sqlite3 from 'sqlite3';
import { runDb } from '../../../utils/dbAsync';
import {
  SNAPSHOT_FORMAT,
  SNAPSHOT_VERSION,
  canonicalJson,
  manifestHash,
  sha256Hex,
  type SnapshotManifest,
} from '../format';
import {
  MIN_COHORT_FOR_MEDIAN,
  SNAPSHOT_SOURCE_TABLES,
  generatePublicSnapshot,
  medianInt,
} from '../generate';

const NOW = Date.parse('2026-12-18T12:00:00Z');
/** The same manifest and hash are pinned in src/services/lastKnownGood's tests. */
const GOLDEN_MANIFEST_HASH = '4aed79f83deb9d3539552d2c9028b2eff2f7da281012ece5da6f71fd691cdbf6';
const PRIVATE_MARKER = 'PRIVATE-MARKER-7f3a';
const PRIVATE_EMAIL = 'collector@example.test';
/** A price no cohort median can land on: it must never appear in any file. */
const SINGLE_CARD_PRICE = 1482.37;

const open = (): sqlite3.Database => new sqlite3.Database(':memory:');
const close = (db: sqlite3.Database): Promise<void> =>
  new Promise((resolve) => db.close(() => resolve()));

async function createSourceTables(db: sqlite3.Database): Promise<void> {
  await runDb(
    db,
    `CREATE TABLE catalog_cards (language TEXT, cardId TEXT, cardName TEXT, setId TEXT,
       setName TEXT, setReleaseDate TEXT, cardNumber TEXT, rarity TEXT, imageSmall TEXT, syncedAt TEXT)`
  );
  await runDb(db, `CREATE TABLE card_mappings (uniqueIdentifier TEXT, language TEXT)`);
  await runDb(
    db,
    `CREATE TABLE canonical_price_history (uniqueIdentifier TEXT, date TEXT, price REAL)`
  );
  await runDb(
    db,
    `CREATE TABLE onepiece_catalog (catalogId TEXT, cardSetId TEXT, cardName TEXT, setId TEXT,
       setName TEXT, rarity TEXT, imageUrl TEXT, syncedAt TEXT)`
  );
  await runDb(
    db,
    `CREATE TABLE onepiece_price_history (catalogId TEXT, date TEXT, source TEXT, marketPrice REAL)`
  );
  await runDb(db, `CREATE TABLE sync_runs (runType TEXT, status TEXT, runDate TEXT)`);
}

/** Things a person owns. The generator must never read them. */
async function createPrivateTables(db: sqlite3.Database): Promise<void> {
  await runDb(db, `CREATE TABLE users (id INTEGER, email TEXT, password_hash TEXT)`);
  await runDb(db, `INSERT INTO users VALUES (1, ?, ?)`, [PRIVATE_EMAIL, PRIVATE_MARKER]);
  await runDb(
    db,
    `CREATE TABLE portfolio_lots (userId INTEGER, cardId TEXT, costCents INTEGER, note TEXT)`
  );
  await runDb(db, `INSERT INTO portfolio_lots VALUES (1, 'swsh7-215', 98765, ?)`, [PRIVATE_MARKER]);
  await runDb(db, `CREATE TABLE watchlists (userId INTEGER, name TEXT)`);
  await runDb(db, `INSERT INTO watchlists VALUES (1, ?)`, [PRIVATE_MARKER]);
}

async function seed(db: sqlite3.Database): Promise<void> {
  await createSourceTables(db);
  await createPrivateTables(db);
  const cards: Array<[string, string, string, string, string]> = [
    ['swsh7-215', 'Umbreon VMAX', 'swsh7', 'Evolving Skies', '2021/08/27'],
    ['swsh7-1', 'Pinsir', 'swsh7', 'Evolving Skies', '2021/08/27'],
    ['base1-4', 'Charizard', 'base1', 'Base', '1999/01/09'],
  ];
  for (const [id, name, setId, setName, released] of cards) {
    await runDb(
      db,
      `INSERT INTO catalog_cards VALUES ('en', ?, ?, ?, ?, ?, ?, 'Rare', ?, '2026-12-17 02:00:00')`,
      [id, name, setId, setName, released, id.split('-')[1], `https://images.example/${id}.png`]
    );
  }
  await runDb(
    db,
    `INSERT INTO onepiece_catalog VALUES ('OP-05::OP05-119::Luffy', 'OP05-119', 'Monkey.D.Luffy',
       'OP-05', 'Awakening of the New Era', 'SEC', 'https://images.example/op05-119.png', '2026-12-16 01:45:00')`
  );
  await runDb(db, `INSERT INTO sync_runs VALUES ('price_update', 'completed', '2026-12-17')`);
  // Six low-priced prints (enough for a median) and one expensive print alone in its band.
  const prices: Array<[string, number, number | null]> = [
    ['p1', 1.0, 1.0],
    ['p2', 2.0, 1.0],
    ['p3', 3.0, 4.0],
    ['p4', 4.0, 4.0],
    ['p5', 4.5, 3.0],
    ['p6', 4.75, null],
    ['big', SINGLE_CARD_PRICE, 1400.11],
  ];
  for (const [id, price, prior] of prices) {
    await runDb(db, `INSERT INTO card_mappings VALUES (?, 'en')`, [id]);
    await runDb(db, `INSERT INTO canonical_price_history VALUES (?, '2026-12-17', ?)`, [id, price]);
    if (prior != null) {
      await runDb(db, `INSERT INTO canonical_price_history VALUES (?, '2026-12-10', ?)`, [
        id,
        prior,
      ]);
    }
    // A carried-forward day after the last completed ingest: must not become the as-of date.
    await runDb(db, `INSERT INTO canonical_price_history VALUES (?, '2026-12-18', ?)`, [id, price]);
  }
}

const readAll = (dir: string): string =>
  fs
    .readdirSync(dir)
    .map((file) => fs.readFileSync(path.join(dir, file), 'utf8'))
    .join('\n');

const scopePayload = <T>(dir: string, manifest: SnapshotManifest, scope: string): T =>
  JSON.parse(fs.readFileSync(path.join(dir, manifest.scopes[scope].file), 'utf8')) as T;

interface Cohort {
  id: string;
  priced: number;
  medianCents: number | null;
  comparable: number;
  advancers: number | null;
  decliners: number | null;
  unchanged: number | null;
  medianChangeBps: number | null;
  withheld: string | null;
}
interface MarketPayload {
  pokemonAsOfBasis: string;
  groups: Array<{
    game: string;
    language: string | null;
    status: string;
    asOfDate: string | null;
    comparedWithDate: string | null;
    all: Cohort;
    bands: Cohort[];
  }>;
}

describe('public snapshot generator', () => {
  let db: sqlite3.Database;
  let dir: string;

  beforeEach(() => {
    db = open();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lkg-'));
  });
  afterEach(async () => {
    await close(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes a manifest with source time, scope, integrity and expiry', async () => {
    await seed(db);
    const { manifest, totalBytes } = await generatePublicSnapshot({
      db,
      outDir: dir,
      now: NOW,
      ttlMs: 72 * 3600 * 1000,
    });

    expect(manifest.format).toBe(SNAPSHOT_FORMAT);
    expect(manifest.version).toBe(SNAPSHOT_VERSION);
    expect(manifest.generatedAt).toBe('2026-12-18T12:00:00.000Z');
    expect(manifest.expiresAt).toBe('2026-12-21T12:00:00.000Z');
    // Newest source observation, not the time the file was written.
    expect(manifest.sourceTime).toBe('2026-12-17T02:00:00.000Z');
    expect(Object.keys(manifest.scopes).sort()).toEqual([
      'home',
      'lookup.onepiece',
      'lookup.pokemon.en',
      'lookup.pokemon.ja',
      'market.cohorts',
      'sets.onepiece',
      'sets.pokemon.en',
      'sets.pokemon.ja',
    ]);

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(onDisk).toEqual(manifest);
    const { integrity, ...unsigned } = manifest;
    expect(integrity).toEqual({ algorithm: 'sha256', manifest: manifestHash(unsigned) });

    let bytes = 0;
    for (const entry of Object.values(manifest.scopes)) {
      const body = fs.readFileSync(path.join(dir, entry.file));
      expect(sha256Hex(body)).toBe(entry.sha256);
      expect(body.length).toBe(entry.bytes);
      expect(entry.file).toContain(entry.sha256.slice(0, 16));
      bytes += body.length;
    }
    expect(totalBytes).toBe(bytes);
  });

  it('never writes anything a person owns, an account, or a single card price', async () => {
    await seed(db);
    const { manifest } = await generatePublicSnapshot({ db, outDir: dir, now: NOW });
    const everything = readAll(dir);

    expect(everything).not.toContain(PRIVATE_MARKER);
    expect(everything).not.toContain(PRIVATE_EMAIL);
    expect(everything).not.toContain('98765');
    expect(everything).not.toContain('148237');
    expect(everything).not.toContain('1482.37');
    expect(everything).not.toContain('140011');

    // The generator's whole read surface is the catalog and the price series.
    expect([...SNAPSHOT_SOURCE_TABLES].sort()).toEqual([
      'canonical_price_history',
      'card_mappings',
      'catalog_cards',
      'onepiece_catalog',
      'onepiece_price_history',
      'sync_runs',
    ]);
    expect(manifest.excluded.map((entry) => entry.scope)).toEqual(
      expect.arrayContaining(['prices.per-card', 'accounts', 'listings'])
    );
    for (const entry of Object.values(manifest.scopes)) {
      expect(['catalog-facts', 'derived-aggregate']).toContain(entry.redistribution);
    }
  });

  it('computes cohort counts exactly and withholds medians of small cohorts', async () => {
    await seed(db);
    const { manifest } = await generatePublicSnapshot({ db, outDir: dir, now: NOW });
    const market = scopePayload<MarketPayload>(dir, manifest, 'market.cohorts');
    const english = market.groups.find((g) => g.game === 'pokemon' && g.language === 'en');
    if (!english) throw new Error('no English group');

    // As of the last completed ingest, not the carried-forward day after it.
    expect(market.pokemonAsOfBasis).toBe('last-completed-ingest');
    expect(english.asOfDate).toBe('2026-12-17');
    expect(english.comparedWithDate).toBe('2026-12-10');
    expect(english.status).toBe('ok');

    // Seven priced; six comparable (p6 had no earlier price): 3 up, 1 down, 2 flat.
    expect(english.all.priced).toBe(7);
    expect(english.all.medianCents).toBe(400);
    expect(english.all.comparable).toBe(6);
    expect(english.all.advancers).toBe(3);
    expect(english.all.decliners).toBe(1);
    expect(english.all.unchanged).toBe(2);
    expect(english.all.advancers! + english.all.decliners! + english.all.unchanged!).toBe(
      english.all.comparable
    );
    // Changes in basis points: -2500, 0, 0, 588, 5000, 10000 → median of 0 and 588.
    expect(english.all.medianChangeBps).toBe(294);
    expect(english.all.withheld).toBeNull();

    const under5 = english.bands.find((band) => band.id === 'under-5');
    expect(under5).toMatchObject({ priced: 6, medianCents: 350, comparable: 5, withheld: null });

    // One print alone in a band: its count publishes, its price does not.
    const top = english.bands.find((band) => band.id === '100-plus');
    expect(top).toMatchObject({
      priced: 1,
      medianCents: null,
      comparable: 1,
      advancers: 1,
      medianChangeBps: null,
      withheld: 'small-cohort',
    });
    expect(MIN_COHORT_FOR_MEDIAN).toBeGreaterThanOrEqual(5);

    // A band nobody is in is a real zero with unknown medians, not an error.
    const mid = english.bands.find((band) => band.id === '25-to-100');
    expect(mid).toMatchObject({
      priced: 0,
      medianCents: null,
      comparable: 0,
      advancers: null,
      withheld: null,
    });

    // Japanese has a catalog table but no priced rows here.
    const japanese = market.groups.find((g) => g.language === 'ja');
    expect(japanese?.status).toBe('no_qualifying_rows');
    expect(japanese?.all.priced).toBe(0);
  });

  it('says so when the source is empty or missing instead of inventing zeros', async () => {
    const { manifest, missingSources } = await generatePublicSnapshot({
      db,
      outDir: dir,
      now: NOW,
    });
    expect(missingSources.sort()).toEqual([...SNAPSHOT_SOURCE_TABLES].sort());
    expect(manifest.sourceTime).toBeNull();
    expect(manifest.scopes.home.coverage).toBe('empty');
    expect(manifest.scopes['market.cohorts'].coverage).toBe('empty');
    expect(manifest.excluded.map((entry) => entry.scope)).toEqual(
      expect.arrayContaining(SNAPSHOT_SOURCE_TABLES.map((table) => `source.${table}`))
    );
  });

  it('keeps the previous generation readable and removes the one before it', async () => {
    await seed(db);
    const first = await generatePublicSnapshot({ db, outDir: dir, now: NOW });
    const firstHome = first.manifest.scopes['lookup.pokemon.en'].file;

    await runDb(
      db,
      `INSERT INTO catalog_cards VALUES ('en', 'swsh7-2', 'Heracross', 'swsh7', 'Evolving Skies',
         '2021/08/27', '2', 'Common', NULL, '2026-12-18 02:00:00')`
    );
    const second = await generatePublicSnapshot({ db, outDir: dir, now: NOW + 3600_000 });
    const secondHome = second.manifest.scopes['lookup.pokemon.en'].file;
    expect(secondHome).not.toBe(firstHome);
    // A reader still holding the first manifest can finish loading.
    expect(fs.existsSync(path.join(dir, firstHome))).toBe(true);
    expect(fs.existsSync(path.join(dir, `manifest.json.tmp`))).toBe(false);

    await runDb(
      db,
      `INSERT INTO catalog_cards VALUES ('en', 'swsh7-3', 'Caterpie', 'swsh7', 'Evolving Skies',
         '2021/08/27', '3', 'Common', NULL, '2026-12-18 03:00:00')`
    );
    await generatePublicSnapshot({ db, outDir: dir, now: NOW + 7200_000 });
    expect(fs.existsSync(path.join(dir, firstHome))).toBe(false);
    expect(fs.existsSync(path.join(dir, secondHome))).toBe(true);
  });

  it('is deterministic: the same database gives the same files', async () => {
    await seed(db);
    const a = await generatePublicSnapshot({ db, outDir: dir, now: NOW });
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'lkg-'));
    try {
      const b = await generatePublicSnapshot({ db, outDir: other, now: NOW });
      expect(b.manifest).toEqual(a.manifest);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('rejects a lifetime that is not positive', async () => {
    await expect(generatePublicSnapshot({ db, outDir: dir, now: NOW, ttlMs: 0 })).rejects.toThrow(
      'positive'
    );
  });
});

describe('snapshot format', () => {
  it('hashes the same value the same way whatever the key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: 'x' }] })).toBe(
      '{"a":[2,{"c":"x","d":null}],"b":1}'
    );
    expect(canonicalJson({ a: 1, skipped: undefined })).toBe('{"a":1}');
  });

  // The frontend reader (src/services/lastKnownGood) pins the same value.
  it('matches the hash the frontend reader expects', () => {
    expect(
      manifestHash({
        format: SNAPSHOT_FORMAT,
        version: SNAPSHOT_VERSION,
        generatedAt: '2026-12-18T12:00:00.000Z',
        sourceTime: '2026-12-17T02:00:00.000Z',
        expiresAt: '2026-12-21T12:00:00.000Z',
        scopes: {},
        excluded: [{ scope: 'accounts', reason: 'never published' }],
      })
    ).toBe(GOLDEN_MANIFEST_HASH);
  });

  it('takes the median of integer cents and leaves an empty list unknown', () => {
    expect(medianInt([])).toBeNull();
    expect(medianInt([300, 100, 200])).toBe(200);
    expect(medianInt([100, 201])).toBe(151);
  });
});
