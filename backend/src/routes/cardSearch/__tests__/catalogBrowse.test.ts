import express from 'express';
import request from 'supertest';
import { getDb } from '../../../db/database';

const searchCardsByName = jest.fn();

jest.mock('../../../services/pokemonApiClient', () => ({
  pokemonApiClient: { searchCardsBulk: jest.fn() },
}));
jest.mock('../../../services/cardCache', () => ({
  pokemonApiCache: new Map(),
  POKEMON_CACHE_TTL: 5 * 60 * 1000,
  POKEMON_PERSISTENT_CACHE_TTL: 6 * 60 * 60 * 1000,
  getPersistentPokemonCache: jest.fn().mockResolvedValue(null),
  savePersistentPokemonCache: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../services/cardEnrichment', () => ({
  enrichCardsWithInvestmentData: async (cards: unknown[]) => cards,
}));
jest.mock('../../../services/catalogSync', () => ({
  upsertJapaneseCatalogCards: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../services/providers/tcgdexJaCatalogProvider', () => ({
  tcgdexJaCatalogProvider: {
    searchCardsByName: (...args: unknown[]) => searchCardsByName(...args),
  },
}));
// This suite checks ordering, bands and paging over the browser's own cached
// figures, so the /api/quotes mark loader is stubbed: by default it knows none
// of these cards. catalogBrowseQuote.test.ts runs the real resolver.
jest.mock('../../../services/cardDatabase', () => ({
  ...jest.requireActual('../../../services/cardDatabase'),
  loadRecordMarks: jest.fn(),
}));

import catalogRoutes, {
  type BrowseEntry,
  type BrowseFilters,
  type BrowseRequest,
  NO_BROWSE_FILTERS,
  browseFinish,
  compareBrowseEntries,
  createCatalogBrowser,
  inBrowsePriceBand,
  movementPct,
  parseBrowseRequest,
  rarityTier,
} from '../catalogRoutes';
import {
  type RecordMark,
  getCatalogCardsForQuery,
  loadRecordMarks,
} from '../../../services/cardDatabase';
import { notifyMarketDataChanged } from '../../../services/moverSummaryService';

const recordMarks = loadRecordMarks as jest.MockedFunction<typeof loadRecordMarks>;

beforeEach(() => {
  recordMarks.mockReset();
  recordMarks.mockResolvedValue(new Map());
});

const mark = (over: Partial<RecordMark>): RecordMark => ({
  price: null,
  variantKey: 'normal',
  kind: 'market_mark',
  feed: 'tcgdex',
  freshness: 'fresh',
  observedDay: LATEST,
  traceRef: 'qt-test',
  ...over,
});

const run = (sql: string, params: unknown[] = []) =>
  new Promise<void>((resolve, reject) => {
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()));
  });

/** The fixture's "today". Quotes are dated against it; the browser's clock is pinned to it. */
const NOW = Date.parse('2026-03-20T12:00:00Z');
const LATEST = '2026-03-19';
const WEEK_AGO = '2026-03-12';
const MONTH_AGO = '2026-02-17';

interface FixtureQuote {
  date: string;
  market: number;
  source?: string;
  variant?: string;
}

interface FixtureCard {
  id: string;
  name: string;
  setId?: string;
  setName?: string;
  release?: string | null;
  rarity?: string | null;
  types?: string[];
  listing?: Record<string, { market: number }>;
  lang?: 'en' | 'ja';
  matchName?: string;
  quotes?: FixtureQuote[];
}

async function insertCard(card: FixtureCard) {
  await run(
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber,
       rarity, types, tcgplayerPrices, language, matchName)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      card.id,
      card.name,
      card.setId ?? 'fx1',
      card.setName ?? 'Fixture One',
      card.release === undefined ? '2021/05/01' : card.release,
      card.id.split('-').pop() ?? '',
      card.rarity === undefined ? 'Common' : card.rarity,
      card.types ? JSON.stringify(card.types) : null,
      card.listing ? JSON.stringify(card.listing) : null,
      card.lang ?? 'en',
      card.matchName ?? null,
    ]
  );
  const variants = new Set((card.quotes ?? []).map((q) => q.variant ?? 'normal'));
  for (const variant of variants) {
    await run('INSERT INTO card_mappings (cardId, uniqueIdentifier, variantKey) VALUES (?, ?, ?)', [
      card.id,
      `${card.id}:${variant}`,
      variant,
    ]);
  }
  for (const q of card.quotes ?? []) {
    await run(
      `INSERT INTO canonical_price_history (uniqueIdentifier, date, price, marketPrice, source)
       VALUES (?, ?, ?, ?, ?)`,
      [`${card.id}:${q.variant ?? 'normal'}`, q.date, q.market, q.market, q.source ?? 'tcgcsv']
    );
  }
}

/**
 * 130 "Voltkit" prints. The search ranks by newest set first, so a first page of
 * 25 is all "Fixture Three" commons under $3. The only three cards over $150 sit
 * in the oldest set at the very end of that order, and nine cards (every 13th
 * below them) have no price at all.
 */
function voltkit(): FixtureCard[] {
  const sets = [
    { setId: 'fx3', setName: 'Fixture Three', release: '2024/03/01' },
    { setId: 'fx2', setName: 'Fixture Two', release: '2022/03/01' },
    { setId: 'fx1', setName: 'Fixture One', release: '2020/03/01' },
  ];
  return Array.from({ length: 130 }, (_, i) => {
    const n = i + 1;
    const set = sets[Math.min(2, Math.floor(i / 50))];
    const id = `${set.setId}-${String(n).padStart(3, '0')}`;
    const grail = n >= 128;
    const unpriced = n % 13 === 0 && !grail;
    return {
      id,
      name: `Voltkit ${String(n).padStart(3, '0')}`,
      ...set,
      rarity: grail ? 'Special Illustration Rare' : n % 2 ? 'Common' : 'Rare Holo',
      types: [n % 2 ? 'Lightning' : 'Metal'],
      quotes: unpriced
        ? []
        : [{ date: LATEST, market: grail ? 150 + (n - 128) * 100 : 1 + n / 100 }],
    };
  });
}

const EXTRA: FixtureCard[] = [
  // The query "emberfox" is exactly this card's id; the name matches are worth far more.
  { id: 'emberfox', name: 'Trainer Token', quotes: [{ date: LATEST, market: 0.75 }] },
  { id: 'fx2-900', name: 'Emberfox', quotes: [{ date: LATEST, market: 400 }] },
  { id: 'fx2-901', name: 'Emberfox ex', quotes: [{ date: LATEST, market: 90 }] },
  // Movement, all on the same feed unless stated.
  {
    id: 'mv-1',
    name: 'Tidewing Rising',
    quotes: [
      { date: MONTH_AGO, market: 10 },
      { date: WEEK_AGO, market: 10 },
      { date: LATEST, market: 12 },
    ],
  },
  {
    id: 'mv-2',
    name: 'Tidewing Falling',
    quotes: [
      { date: MONTH_AGO, market: 30 },
      { date: WEEK_AGO, market: 20 },
      { date: LATEST, market: 18 },
    ],
  },
  {
    id: 'mv-3',
    name: 'Tidewing Flat',
    quotes: [
      { date: WEEK_AGO, market: 10 },
      { date: LATEST, market: 10.2 },
    ],
  },
  {
    // A week ago this card was only quoted by another feed: the gap between feeds is not a move.
    id: 'mv-4',
    name: 'Tidewing Other Feed',
    quotes: [
      { date: WEEK_AGO, market: 5, source: 'tcgdex' },
      { date: LATEST, market: 12, source: 'tcgcsv' },
    ],
  },
  {
    // Last quoted three weeks ago: nothing is known about this week.
    id: 'mv-5',
    name: 'Tidewing Stale',
    quotes: [
      { date: '2026-02-20', market: 10 },
      { date: '2026-02-27', market: 20 },
    ],
  },
  {
    // Pennies double on a one-cent tick.
    id: 'mv-6',
    name: 'Tidewing Pennies',
    quotes: [
      { date: WEEK_AGO, market: 0.1 },
      { date: LATEST, market: 0.2 },
    ],
  },
  // Sorting unknowns.
  { id: 'so-1', name: 'Quillmoth Dated', release: '2019/01/01', rarity: 'Rare Holo' },
  { id: 'so-2', name: 'Quillmoth Undated', release: null, rarity: null },
  { id: 'so-3', name: 'Quillmoth Newest', release: '2025-06-01', rarity: 'Promo' },
  // No price history, but the catalog carries a listing price.
  { id: 'li-1', name: 'Glimmerpaw', listing: { holofoil: { market: 42.5 } }, rarity: 'Rare Holo' },
  // Two price mappings: the card shows its default finish, not its dearer print.
  {
    id: 'va-1',
    name: 'Glimmerpaw Twin',
    quotes: [
      { date: LATEST, market: 3, variant: 'normal' },
      { date: LATEST, market: 8, variant: 'reverseholofoil' },
    ],
  },
  // Japanese catalog rows keep their script; matchName is the English name.
  { id: 'ja-1', name: 'ピカチュウ', matchName: 'Pikachu', lang: 'ja', setName: 'テスト' },
  { id: 'ja-2', name: 'ピカチュウex', matchName: 'Pikachu ex', lang: 'ja', setName: 'テスト' },
  { id: 'ja-3', name: 'ライチュウ', matchName: 'Raichu', lang: 'ja', setName: 'テスト' },
];

const TABLES = ['catalog_cards', 'card_mappings', 'canonical_price_history', 'price_history'];

beforeAll(async () => {
  for (const table of TABLES) await run(`DROP TABLE IF EXISTS ${table}`);
  await run(`CREATE TABLE catalog_cards (
    cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
    setReleaseDate TEXT, cardNumber TEXT, rarity TEXT, types TEXT, artist TEXT,
    imageSmall TEXT, imageLarge TEXT, tcgplayerProductId TEXT, tcgplayerPrices TEXT,
    language TEXT NOT NULL DEFAULT 'en', matchName TEXT)`);
  await run('CREATE TABLE card_mappings (cardId TEXT, uniqueIdentifier TEXT, variantKey TEXT)');
  await run(`CREATE TABLE canonical_price_history (
    uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL, price REAL NOT NULL, marketPrice REAL,
    lowPrice REAL, highPrice REAL, volume INTEGER, source TEXT NOT NULL,
    PRIMARY KEY (uniqueIdentifier, date))`);
  // Only read by the legacy search the parity test compares against.
  await run(`CREATE TABLE price_history (uniqueIdentifier TEXT, date TEXT, source TEXT,
    price REAL, marketPrice REAL, lowPrice REAL, highPrice REAL)`);
  for (const card of [...voltkit(), ...EXTRA]) await insertCard(card);
}, 60000);

afterAll(async () => {
  for (const table of TABLES) await run(`DROP TABLE IF EXISTS ${table}`);
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

beforeEach(() => {
  searchCardsByName.mockReset();
  searchCardsByName.mockResolvedValue([]);
});

const browser = () => createCatalogBrowser({ now: () => NOW });

const req = (
  over: Omit<Partial<BrowseRequest>, 'filters'> & { filters?: Partial<BrowseFilters> } = {}
): BrowseRequest => ({
  query: 'voltkit',
  language: 'en' as const,
  sort: 'price-high' as const,
  offset: 0,
  limit: 25,
  ...over,
  filters: { ...NO_BROWSE_FILTERS, ...over.filters },
});

const ids = (result: { data: unknown[] }) => result.data.map((c) => (c as { id: string }).id);

describe('filters apply to the whole matching catalog, not to a first page', () => {
  it('finds the three cards over $150 that the newest-first order puts last', async () => {
    const result = await browser().browse(req({ filters: { price: '150-plus' } }));
    expect(result.universe).toBe(130);
    expect(result.total).toBe(3);
    expect(ids(result)).toEqual(['fx1-130', 'fx1-129', 'fx1-128']);
  });

  it('sorts by price across every match before cutting the page', async () => {
    const high = await browser().browse(req({ limit: 3 }));
    expect(ids(high)).toEqual(['fx1-130', 'fx1-129', 'fx1-128']);
    const low = await browser().browse(req({ sort: 'price-low', limit: 2 }));
    expect(ids(low)).toEqual(['fx3-001', 'fx3-002']);
  });

  it('reports the full-universe total for a facet and matches its facet count', async () => {
    const b = browser();
    const all = await b.browse(req());
    const metal = all.facets.types.find((t) => t.value === 'Metal');
    expect(metal?.count).toBe(65);
    const filtered = await b.browse(req({ filters: { type: 'Metal' } }));
    expect(filtered.total).toBe(65);
    // Facet counts describe the search, so picking one never hides the others.
    expect(filtered.facets).toEqual(all.facets);
    expect(all.facets.sets).toEqual([
      { value: 'Fixture Three', count: 50 },
      { value: 'Fixture Two', count: 50 },
      { value: 'Fixture One', count: 30 },
    ]);
  });

  it('combines facets with a price band over the universe', async () => {
    const result = await browser().browse(
      req({ filters: { set: 'Fixture One', finish: 'illustration', price: '150-plus' } })
    );
    expect(result.total).toBe(3);
    const none = await browser().browse(
      req({ filters: { set: 'Fixture Three', price: '150-plus' } })
    );
    expect(none.total).toBe(0);
    expect(none.universe).toBe(130);
    expect(none.data).toEqual([]);
  });

  it('treats a card with no price as unpriced, never as under $10', async () => {
    const b = browser();
    const cheap = await b.browse(req({ filters: { price: 'under-10' }, limit: 600 }));
    expect(cheap.total).toBe(118);
    const priced = await b.browse(req({ filters: { quick: 'priced' }, limit: 600 }));
    expect(priced.total).toBe(121);
    const everything = await b.browse(req({ limit: 600 }));
    const unpriced = everything.data.filter(
      (c) => (c as { marketPrice?: number }).marketPrice == null
    );
    expect(unpriced).toHaveLength(9);
  });
});

describe('paging', () => {
  it.each(['price-high', 'price-low', 'name-asc', 'date-old', 'rarity'] as const)(
    'walks every match exactly once in a stable order (%s)',
    async (sort) => {
      const b = browser();
      const whole = ids(await b.browse(req({ sort, limit: 600 })));
      expect(whole).toHaveLength(130);
      const paged: string[] = [];
      for (let offset = 0; offset < 130; offset += 25) {
        paged.push(...ids(await b.browse(req({ sort, offset, limit: 25 }))));
      }
      expect(paged).toEqual(whole);
      expect(new Set(paged).size).toBe(130);
    }
  );

  it('puts unpriced cards last in both price directions', async () => {
    const b = browser();
    for (const sort of ['price-high', 'price-low'] as const) {
      const whole = await b.browse(req({ sort, limit: 600 }));
      const known = whole.data.map((c) => (c as { marketPrice?: number }).marketPrice != null);
      expect(known.indexOf(false)).toBe(121);
      expect(known.slice(121).every((k) => !k)).toBe(true);
    }
  });

  it('returns an empty page past the end with the real total', async () => {
    const result = await browser().browse(req({ offset: 500 }));
    expect(result.data).toEqual([]);
    expect(result.total).toBe(130);
  });
});

describe('ordering', () => {
  it('keeps an exact id match first under every sort', async () => {
    const b = browser();
    for (const sort of ['price-high', 'price-low', 'name-desc', 'rarity'] as const) {
      const result = await b.browse(req({ query: 'emberfox', sort }));
      expect(ids(result)[0]).toBe('emberfox');
      expect(result.total).toBe(3);
    }
    const high = await b.browse(req({ query: 'emberfox' }));
    expect(ids(high)).toEqual(['emberfox', 'fx2-900', 'fx2-901']);
  });

  it('answers a card id with that card alone', async () => {
    const result = await browser().browse(req({ query: 'fx1-128' }));
    expect(ids(result)).toEqual(['fx1-128']);
    const miss = await browser().browse(req({ query: 'fx9-999' }));
    expect(miss.total).toBe(0);
  });

  it('sorts a missing release date last, newest first or oldest first', async () => {
    const b = browser();
    const newest = await b.browse(req({ query: 'quillmoth', sort: 'date-new' }));
    expect(ids(newest)).toEqual(['so-3', 'so-1', 'so-2']);
    const oldest = await b.browse(req({ query: 'quillmoth', sort: 'date-old' }));
    expect(ids(oldest)).toEqual(['so-1', 'so-3', 'so-2']);
  });

  it('sorts cards with no rarity tier after ranked ones', async () => {
    const result = await browser().browse(req({ query: 'quillmoth', sort: 'rarity' }));
    expect(ids(result)[0]).toBe('so-1');
    expect(ids(result).slice(1).sort()).toEqual(['so-2', 'so-3']);
  });

  it('is a total order: equal keys fall back to rank, date, name and id', () => {
    const entry = (over: Partial<BrowseEntry>): BrowseEntry => ({
      id: 'a',
      name: 'Same',
      setName: 'Set',
      rarity: 'Common',
      types: [],
      finish: 'none',
      releaseDate: '2020-01-01',
      priceCents: 100,
      change7dPct: null,
      change30dPct: null,
      exactId: false,
      rank: 3,
      ...over,
    });
    const a = entry({ id: 'a' });
    const b = entry({ id: 'b' });
    expect(compareBrowseEntries(a, b, 'price-high')).toBeLessThan(0);
    expect(compareBrowseEntries(b, a, 'price-high')).toBeGreaterThan(0);
    expect(compareBrowseEntries(a, entry({ id: 'a' }), 'name-asc')).toBe(0);
    expect(
      compareBrowseEntries(entry({ priceCents: null }), entry({ priceCents: 1 }), 'price-low')
    ).toBeGreaterThan(0);
    expect(
      compareBrowseEntries(entry({ priceCents: null }), entry({ priceCents: 1 }), 'price-high')
    ).toBeGreaterThan(0);
  });
});

describe('prices and movement', () => {
  it('uses the catalog listing price when there is no price history', async () => {
    const result = await browser().browse(req({ query: 'glimmerpaw', sort: 'name-asc' }));
    const [listing, twin] = result.data as { id: string; marketPrice: number }[];
    expect(listing.id).toBe('li-1');
    expect(listing.marketPrice).toBe(42.5);
    // Two mappings: Normal is the default finish, so its price is the card's
    // price. The reverse holofoil is dearer (8) and does not decide.
    expect(twin.marketPrice).toBe(3);
    expect((twin as { preferredVariant?: string }).preferredVariant).toBe('normal');
    // With no mark the page claims no /api/quotes reference.
    expect((twin as { marketQuote?: unknown }).marketQuote).toBeUndefined();
    const band = await browser().browse(req({ query: 'glimmerpaw', filters: { price: '10-50' } }));
    expect(ids(band)).toEqual(['li-1']);
  });

  it('shows the /api/quotes mark and its trace reference when the price store answers', async () => {
    recordMarks.mockResolvedValueOnce(
      new Map([
        ['va-1', mark({ price: 3.33, variantKey: 'normal', traceRef: 'qt-va-1' })],
        // The resolver found no usable mark for this one.
        ['li-1', mark({ price: null, variantKey: 'holofoil', traceRef: 'qt-li-1' })],
      ])
    );
    const result = await browser().browse(req({ query: 'glimmerpaw', sort: 'name-asc' }));
    const [listing, twin] = result.data as {
      id: string;
      marketPrice?: number;
      preferredVariant?: string;
      marketQuote?: RecordMark;
    }[];
    // Only the page's cards are asked for, at the browser's own clock.
    expect(recordMarks).toHaveBeenCalledTimes(1);
    expect(recordMarks.mock.calls[0][0]).toEqual(['li-1', 'va-1']);
    expect(recordMarks.mock.calls[0][1]?.now().getTime()).toBe(NOW);
    // The mark, not the cached 3.00, with the reference the detail page shows.
    expect(twin).toMatchObject({
      id: 'va-1',
      marketPrice: 3.33,
      preferredVariant: 'normal',
      marketQuote: { traceRef: 'qt-va-1', price: 3.33 },
    });
    // Unknown stays unknown: not the listing's 42.50, and never 0.
    expect(listing.id).toBe('li-1');
    expect(listing.marketPrice).toBeUndefined();
    expect(listing.marketQuote).toMatchObject({ price: null, traceRef: 'qt-li-1' });
  });

  it('reuses a resolved page mark until an import reports changed prices', async () => {
    recordMarks.mockResolvedValue(
      new Map([['va-1', mark({ price: 3.33, variantKey: 'normal', traceRef: 'qt-va-1' })]])
    );
    const b = browser();
    await b.browse(req({ query: 'glimmerpaw', sort: 'name-asc' }));
    const again = await b.browse(req({ query: 'glimmerpaw', sort: 'name-asc' }));
    expect(recordMarks).toHaveBeenCalledTimes(1);
    expect((again.data as { marketQuote?: RecordMark }[])[1].marketQuote?.traceRef).toBe('qt-va-1');

    notifyMarketDataChanged();
    recordMarks.mockResolvedValue(
      new Map([['va-1', mark({ price: 3.5, variantKey: 'normal', traceRef: 'qt-va-1b' })]])
    );
    const fresh = await b.browse(req({ query: 'glimmerpaw', sort: 'name-asc' }));
    expect(recordMarks).toHaveBeenCalledTimes(2);
    expect((fresh.data as { marketPrice?: number }[])[1].marketPrice).toBe(3.5);
  });

  it('orders a card with no price history by the default-finish figure it shows', async () => {
    // The listing's reverse holo is dearer, but the record shows its normal finish.
    await insertCard({
      id: 'li-2',
      name: 'Glimmerpaw Listing',
      listing: { normal: { market: 2 }, reverseHolofoil: { market: 60 } },
    });
    try {
      const band = await browser().browse(
        req({ query: 'glimmerpaw listing', filters: { price: 'under-10' } })
      );
      expect(ids(band)).toEqual(['li-2']);
      expect((band.data[0] as { marketPrice?: number }).marketPrice).toBe(2);
    } finally {
      await run(`DELETE FROM catalog_cards WHERE cardId = 'li-2'`);
    }
  });

  it('falls back to the default-finish figure when the price store cannot be read', async () => {
    recordMarks.mockRejectedValueOnce(new Error('SQLITE_BUSY'));
    const result = await browser().browse(req({ query: 'glimmerpaw', sort: 'name-asc' }));
    const twin = (result.data as { id: string; marketPrice?: number; marketQuote?: unknown }[])[1];
    expect(twin).toMatchObject({ id: 'va-1', marketPrice: 3 });
    expect(twin.marketQuote).toBeUndefined();
  });

  it('prices only the page when the order does not depend on price', async () => {
    const result = await browser().browse(req({ sort: 'name-asc', limit: 2 }));
    expect(
      (result.data as { id: string; marketPrice: number }[]).map((c) => [c.id, c.marketPrice])
    ).toEqual([
      ['fx3-001', 1.01],
      ['fx3-002', 1.02],
    ]);
  });

  it('measures weekly and monthly movement against the same feed', async () => {
    const b = browser();
    const rising = await b.browse(req({ query: 'tidewing', filters: { quick: 'rising' } }));
    expect(ids(rising)).toEqual(['mv-1']);
    const falling = await b.browse(req({ query: 'tidewing', filters: { quick: 'falling' } }));
    expect(ids(falling)).toEqual(['mv-2']);
    const down = await b.browse(req({ query: 'tidewing', filters: { quick: 'below-avg' } }));
    expect(ids(down)).toEqual(['mv-2']);

    const all = await b.browse(req({ query: 'tidewing', sort: 'name-asc' }));
    const move = Object.fromEntries(
      (all.data as { id: string; browseMove: Record<string, unknown> }[]).map((c) => [
        c.id,
        c.browseMove,
      ])
    );
    expect(move['mv-1']).toEqual({
      change7dPct: 20,
      change30dPct: 20,
      asOf: LATEST,
      source: 'tcgcsv',
    });
    expect(move['mv-2']).toMatchObject({ change7dPct: -10, change30dPct: -40 });
    expect(move['mv-3']).toMatchObject({ change7dPct: 2, change30dPct: null });
    expect(move['mv-4']).toMatchObject({ change7dPct: null });
    expect(move['mv-5']).toMatchObject({ change7dPct: null, asOf: '2026-02-27' });
    expect(move['mv-6']).toMatchObject({ change7dPct: null });
  });

  it('re-reads prices once the cached quote expires', async () => {
    let clock = NOW;
    const b = createCatalogBrowser({ now: () => clock });
    const before = await b.browse(req({ query: 'fx2-901' }));
    expect((before.data[0] as { marketPrice: number }).marketPrice).toBe(90);

    await run(
      `INSERT INTO canonical_price_history (uniqueIdentifier, date, price, marketPrice, source)
       VALUES ('fx2-901:normal', '2026-03-20', 95, 95, 'tcgcsv')`
    );
    try {
      const cached = await b.browse(req({ query: 'fx2-901' }));
      expect((cached.data[0] as { marketPrice: number }).marketPrice).toBe(90);
      clock += 11 * 60 * 1000;
      const fresh = await b.browse(req({ query: 'fx2-901' }));
      expect((fresh.data[0] as { marketPrice: number }).marketPrice).toBe(95);
    } finally {
      await run(
        `DELETE FROM canonical_price_history
         WHERE uniqueIdentifier = 'fx2-901:normal' AND date = '2026-03-20'`
      );
    }
  });

  it('keeps cents exact at the band edges', () => {
    expect(inBrowsePriceBand(999, 'under-10')).toBe(true);
    expect(inBrowsePriceBand(1000, 'under-10')).toBe(false);
    expect(inBrowsePriceBand(1000, '10-50')).toBe(true);
    expect(inBrowsePriceBand(14999, '50-150')).toBe(true);
    expect(inBrowsePriceBand(15000, '150-plus')).toBe(true);
    expect(inBrowsePriceBand(null, 'under-10')).toBe(false);
    expect(inBrowsePriceBand(null, 'all')).toBe(true);
    expect(movementPct(1200, 1000)).toBe(20);
    expect(movementPct(1000, 49)).toBeNull();
    expect(movementPct(null, 1000)).toBeNull();
  });
});

describe('search universe', () => {
  it('matches the same cards as the legacy search for the queries it could answer', async () => {
    const b = browser();
    for (const query of ['voltkit', 'emberfox', 'fixture two', 'fx2-900']) {
      const legacy = (await getCatalogCardsForQuery(query, undefined, 1000, 'en')).map(
        (row) => row.cardId as string
      );
      const browsed = ids(await b.browse(req({ query, sort: 'name-asc', limit: 600 })));
      expect([...browsed].sort()).toEqual([...new Set(legacy)].sort());
    }
  });

  it('reads a trailing number as the printed number: that print leads, namesakes follow', async () => {
    // The legacy search answered "voltkit 128" with the one card whose name holds both
    // words. The catalog search reads 128 as the card number, so that print leads every
    // sort and the other Voltkits stay listed below it for a mistyped number.
    const b = browser();
    for (const sort of ['price-high', 'name-desc'] as const) {
      const result = await b.browse(req({ query: 'voltkit 128', sort, limit: 600 }));
      expect(ids(result)[0]).toBe('fx1-128');
      expect(result.universe).toBe(130);
    }
    const closest = await b.browse(req({ query: 'voltkit 128', sort: 'relevance', limit: 3 }));
    expect(closest.data[0]).toMatchObject({ id: 'fx1-128', searchMatch: { exact: true } });
    expect(closest.data[1]).toMatchObject({ searchMatch: { exact: false } });
    // An empty query has nothing to match, so results carry no match.
    const all = await b.browse(req({ query: '', sort: 'name-asc', limit: 1 }));
    expect((all.data[0] as { searchMatch?: unknown }).searchMatch).toBeUndefined();
  });

  it('lists the whole catalog for a language when there is no query', async () => {
    const result = await browser().browse(
      req({ query: '', filters: { set: 'Fixture Two' }, limit: 5 })
    );
    expect(result.universe).toBe(130 + EXTRA.filter((c) => c.lang !== 'ja').length);
    expect(result.total).toBe(50);
    expect(result.data).toHaveLength(5);
  });

  it('returns totals and facets alone for limit 0, without pricing the catalog', async () => {
    const result = await browser().browse(req({ query: '', limit: 0 }));
    expect(result.data).toEqual([]);
    expect(result.total).toBe(result.universe);
    expect(result.facets.sets.find((s) => s.value === 'Fixture Three')?.count).toBe(50);
    expect(result.facets.finishes.map((f) => f.value)).toContain('illustration');
    // A price filter still needs prices to count, even with no page requested.
    const counted = await browser().browse(
      req({ query: 'voltkit', limit: 0, filters: { price: '150-plus' } })
    );
    expect(counted.total).toBe(3);
  });

  it('matches Japanese script against the stored name without the live lookup', async () => {
    const result = await browser().browse(
      req({ query: 'ピカチュウ', language: 'ja', sort: 'name-asc' })
    );
    expect(ids(result)).toEqual(['ja-1', 'ja-2']);
    // The English name still finds the Japanese print.
    const english = await browser().browse(
      req({ query: 'raichu', language: 'ja', sort: 'name-asc' })
    );
    expect(ids(english)).toEqual(['ja-3']);
  });

  it('answers from the catalog when the live Japanese lookup fails', async () => {
    searchCardsByName.mockRejectedValue(new Error('offline'));
    const result = await browser().browse(
      req({ query: 'pikachu', language: 'ja', sort: 'name-asc' })
    );
    expect(ids(result)).toEqual(['ja-1', 'ja-2']);
  });

  it('adds live Japanese hits the catalog has not synced yet', async () => {
    searchCardsByName.mockResolvedValue([
      { cardId: 'ja-live-1', cardName: 'ピカチュウV', setId: 'jx', setName: '未同期', types: [] },
    ]);
    const result = await browser().browse(
      req({ query: 'pikachu', language: 'ja', sort: 'name-asc' })
    );
    expect(ids(result).sort()).toEqual(['ja-1', 'ja-2', 'ja-live-1']);
  });
});

describe('finish and rarity', () => {
  // The same cases are asserted against the tile's finishOf in the frontend suite.
  it.each([
    ['Special Illustration Rare', null, 'illustration'],
    ['Hyper Rare', null, 'rainbow'],
    ['Rare Holo Star', null, 'gold'],
    ['Rare Ultra', null, 'textured'],
    ['Double Rare', null, 'textured'],
    ['Rare Holo', null, 'holo'],
    ['Common', 'reverseHolofoil', 'reverse'],
    ['Common', 'holofoil', 'holo'],
    ['Common', 'normal', 'none'],
    [null, null, 'none'],
  ] as const)('reads %s / %s as %s', (rarity, variant, finish) => {
    expect(browseFinish(rarity, variant)).toBe(finish);
  });

  it('ranks rarity by scarcity and leaves non-rarities unranked', () => {
    const order = ['Common', 'Uncommon', 'Rare', 'Rare Holo', 'Double Rare', 'Illustration Rare'];
    const tiers = order.map((r) => rarityTier(r) as number);
    expect([...tiers].sort((a, b) => a - b)).toEqual(tiers);
    expect(new Set(tiers).size).toBe(tiers.length);
    expect(rarityTier('Special Illustration Rare')).toBeGreaterThan(
      rarityTier('Illustration Rare') as number
    );
    expect(rarityTier('Promo')).toBeNull();
    expect(rarityTier('')).toBeNull();
  });
});

describe('GET /api/cards/browse', () => {
  const app = express();
  app.use('/api/cards', catalogRoutes);

  it('returns one page with the universe total and facets', async () => {
    const res = await request(app)
      .get('/api/cards/browse')
      .query({ query: 'voltkit', price: '150-plus', limit: '2' });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.universe).toBe(130);
    expect(res.body.data.map((c: { id: string }) => c.id)).toEqual(['fx1-130', 'fx1-129']);
    expect(res.body.facets.rarities).toContainEqual({
      value: 'Special Illustration Rare',
      count: 3,
    });
    expect(res.body.source).toBe('catalog_database');
  });

  it('ignores unknown values instead of trusting them', () => {
    expect(
      parseBrowseRequest({
        query: '  voltkit  ',
        sort: 'DROP TABLE',
        price: 'free',
        quick: 'low-pop',
        finish: 'glitter',
        language: 'klingon',
        offset: '-5',
        limit: '100000',
      })
    ).toEqual({
      query: 'voltkit',
      language: 'en',
      filters: NO_BROWSE_FILTERS,
      sort: 'price-high',
      offset: 0,
      limit: 600,
    });
    expect(parseBrowseRequest({ finish: 'none', limit: 'x' }).filters.finish).toBe('none');
    expect(parseBrowseRequest({ limit: 'x' }).limit).toBe(60);
  });
});
