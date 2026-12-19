import sqlite3 from 'sqlite3';

let db: sqlite3.Database;

jest.mock('../../db/database', () => ({ getDb: () => db }));
jest.mock('../setCodeService', () => ({
  setCodeService: { initialize: async () => undefined, resolveApiSet: () => undefined },
}));

import { pricingMigrations } from '../../db/migrationModules/pricing';
import { getCardQuotes, summarize } from '../../pricing/quoteService';
import {
  computeSetSummary,
  defineCardSlots,
  fetchSetCatalogRows,
  rowToSetCardDto,
} from '../setTrackerService';
import { MASTER_SCOPE, NUMBERED_SCOPE } from '../setScope';

/**
 * The set checklist reads its prices through the shared quote resolver, so a
 * row, the set value and the cost to complete carry the cents and the trace
 * reference `/api/quotes` gives for the same print. The shapes copy the
 * synthetic seed's Evolving Skies edge cases (one observation; mapped with no
 * price at all); names and figures are invented.
 */

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

const SET = { id: 'tq7', name: 'Quote Skies', releaseDate: '2021/08/27', total: 4 };
const NOW = new Date('2026-12-18T15:00:00Z');
const clock = { now: () => NOW };

const SCHEMA = [
  `CREATE TABLE catalog_cards (cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL,
     setName TEXT NOT NULL, setReleaseDate TEXT, cardNumber TEXT, rarity TEXT, imageSmall TEXT,
     imageLarge TEXT, tcgplayerProductId TEXT, tcgplayerPrices TEXT, syncedAt TEXT,
     language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE card_mappings (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL, cardNumber TEXT, rarity TEXT,
     tcgplayerProductId TEXT, uniqueIdentifier TEXT NOT NULL UNIQUE, variantKey TEXT DEFAULT 'normal',
     language TEXT NOT NULL DEFAULT 'en')`,
  `CREATE TABLE price_history (uniqueIdentifier TEXT NOT NULL, date TEXT NOT NULL,
     source TEXT NOT NULL, productId INTEGER, price REAL, subTypeName TEXT, lowPrice REAL,
     highPrice REAL, marketPrice REAL, PRIMARY KEY (uniqueIdentifier, date, source))`,
  `CREATE TABLE graded_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL,
     variantKey TEXT NOT NULL DEFAULT 'normal', grader TEXT NOT NULL, grade TEXT NOT NULL,
     price REAL, soldListings INTEGER, fetchedAt TEXT, productId TEXT, verified INTEGER DEFAULT 0,
     sourceUrl TEXT, lastSoldDate TEXT, lastSoldPrice REAL, listedLow REAL, listedAvg REAL,
     listedCount INTEGER, listedFetchedAt TEXT)`,
  `CREATE TABLE sync_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, runType TEXT NOT NULL,
     runDate TEXT, status TEXT NOT NULL, completedAt TEXT)`,
];

const addCard = (
  n: number,
  name: string,
  rarity: string,
  prices: Record<string, { market: number | null; low?: number }> | null
) =>
  run(
    `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber, rarity,
       tcgplayerPrices, syncedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-12-18 09:00:00')`,
    [
      `tq7-${n}`,
      name,
      SET.id,
      SET.name,
      SET.releaseDate,
      String(n),
      rarity,
      prices ? JSON.stringify(prices) : null,
    ]
  );

const addPrint = async (
  n: number,
  name: string,
  variantKey: string,
  rows: [date: string, market: number][]
) => {
  const uid = `${SET.id}|${n}|${name.toLowerCase()}|${variantKey.toLowerCase()}`;
  await run(
    `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [`tq7-${n}`, name, SET.id, SET.name, String(n), uid, variantKey]
  );
  for (const [date, market] of rows) {
    await run(
      `INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice, lowPrice, subTypeName)
       VALUES (?, ?, 'tcgcsv', ?, ?, ?)`,
      [uid, date, market, market * 0.9, variantKey === 'normal' ? 'Normal' : null]
    );
  }
};

const days = (from: string, count: number, price: (i: number) => number) =>
  Array.from({ length: count }, (_, i): [string, number] => {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return [d.toISOString().slice(0, 10), price(i)];
  });

beforeAll(async () => {
  db = new sqlite3.Database(':memory:');
  for (const sql of SCHEMA) await run(sql);
  for (const migration of pricingMigrations) await migration.up(db);

  // 151: one observation, on the latest day only (the seed's swsh7-151).
  await addCard(151, 'Guard', 'Uncommon', {
    normal: { market: 0.14, low: 0.12 },
    reverseHolofoil: { market: 0.35, low: 0.31 },
  });
  await addPrint(151, 'Guard', 'normal', [['2026-12-18', 0.14]]);
  await addPrint(151, 'Guard', 'reverseHolofoil', [['2026-12-18', 0.35]]);
  // 152: mapped in both finishes, no price anywhere (the seed's swsh7-152).
  await addCard(152, 'Coach', 'Uncommon', null);
  await addPrint(152, 'Coach', 'normal', []);
  await addPrint(152, 'Coach', 'reverseHolofoil', []);
  // 215: a holo with a daily series; the card record still carries an older, higher figure.
  await addCard(215, 'Moonfox VMAX', 'Rare Secret', { holofoil: { market: 1600, low: 1400 } });
  await addPrint(
    215,
    'Moonfox VMAX',
    'holofoil',
    days('2026-11-20', 29, (i) => 1400 + i * 3)
  );
  // 9: priced only by the card record's own listing.
  await addCard(9, 'Lamp', 'Rare Holo', { holofoil: { market: 2.5, low: 2 } });
});

afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

const loadCards = async () =>
  (await fetchSetCatalogRows(SET.id, { clock })).map((row) => rowToSetCardDto(row, SET));

describe('set checklist prices from the shared quote resolver', () => {
  it('prices every slot exactly as /api/quotes does for that card and finish', async () => {
    const cards = await loadCards();
    const slots = cards.flatMap((card) =>
      (card.finishes ?? []).map((finish) => ({ card, finish }))
    );
    expect(slots.map((s) => s.finish.slotId)).toEqual([
      'tq7-9::primary',
      'tq7-151::primary',
      'tq7-151::reverse',
      'tq7-152::primary',
      'tq7-152::reverse',
      'tq7-215::primary',
    ]);
    const direct = await getCardQuotes(
      slots.map(({ card, finish }) => ({
        game: 'pokemon' as const,
        cardId: card.id,
        purpose: 'market_mark' as const,
        finish: finish.catalogKey ?? finish.finish,
      })),
      clock
    );
    slots.forEach(({ finish }, i) => {
      const summary = summarize(direct[i]!);
      expect(finish.price).toBe(summary.price);
      expect(finish.quote?.traceRef).toBe(summary.traceRef);
      expect(finish.quote?.line).toBe(summary.line.text);
    });
  });

  it('shows the default finish of each row with the cents search and card research show', async () => {
    const cards = await loadCards();
    const defaults = await getCardQuotes(
      cards.map((card) => ({
        game: 'pokemon' as const,
        cardId: card.id,
        purpose: 'market_mark' as const,
      })),
      clock
    );
    cards.forEach((card, i) => {
      const summary = summarize(defaults[i]!);
      expect(card.marketPrice).toBe(summary.price);
      expect(card.finishes?.[0].quote?.traceRef).toBe(summary.traceRef);
    });
    const moonfox = cards.find((c) => c.id === 'tq7-215')!;
    // The newest real read, not the card record's older and higher figure.
    expect(moonfox.marketPrice).toBe(1484);
    expect(moonfox.priceDate).toBe('2026-12-18');
  });

  it('reads a single observation as a dated price (seed swsh7-151)', async () => {
    const guard = (await loadCards()).find((c) => c.id === 'tq7-151')!;
    expect(guard.marketPrice).toBe(0.14);
    expect(guard.reverseMarketPrice).toBe(0.35);
    expect(guard.finishes?.map((f) => [f.price, f.priceDate, f.quote?.feed])).toEqual([
      [0.14, '2026-12-18', 'tcgcsv'],
      [0.35, '2026-12-18', 'tcgcsv'],
    ]);
  });

  it('keeps a card with no price unknown and counts it, never 0 (seed swsh7-152)', async () => {
    const cards = await loadCards();
    const coach = cards.find((c) => c.id === 'tq7-152')!;
    expect(coach.marketPrice).toBeNull();
    expect(coach.reverseMarketPrice).toBeNull();
    expect(coach.hasPriceData).toBe(false);
    // The catalog lists no finish for it; the quote names the default finish it looked for.
    expect(coach.finishes?.[0].quote?.finishLabel).toBe('Normal');
    expect(coach.finishes?.map((f) => [f.price, f.quote?.status])).toEqual([
      [null, 'unknown'],
      [null, 'unknown'],
    ]);

    const numbered = computeSetSummary(cards, new Set(), new Set(), { scope: NUMBERED_SCOPE });
    expect(numbered.requiredCount).toBe(4);
    expect(numbered.pricedSlotCount).toBe(3);
    expect(numbered.unpricedSlotCount).toBe(1);
    expect(numbered.costIsComplete).toBe(false);
    // 2.50 + 0.14 + 1484.00: the unknown adds nothing and is reported beside the sum.
    expect(numbered.valueCents).toBe(148664);
    expect(numbered.missingCostCents).toBe(numbered.valueCents);

    const master = computeSetSummary(cards, new Set(), new Set(), { scope: MASTER_SCOPE });
    expect(master.requiredCount).toBe(6);
    expect(master.unpricedSlotCount).toBe(2);
    expect(master.valueCents).toBe(148699);
  });

  it('prices a card the market rows do not cover from its own record, as the resolver does', async () => {
    const lamp = (await loadCards()).find((c) => c.id === 'tq7-9')!;
    expect(lamp.marketPrice).toBe(2.5);
    expect(lamp.priceSource).toBe('tcgplayer_catalog');
    expect(lamp.finishes?.[0].quote?.feed).toBe('catalog_json');
  });
});

describe('one print, one slot', () => {
  it('reads "holofoil" and "unlimitedHolofoil" as one print, as the quote resolver does', () => {
    const slots = defineCardSlots(
      {
        cardId: 'old-4',
        rarity: 'Rare Holo',
        tcgplayerPrices: JSON.stringify({
          unlimitedHolofoil: { market: 480 },
          holofoil: { market: 486 },
          '1stEditionHolofoil': { market: 6804 },
        }),
      },
      false
    );
    expect(slots.map((s) => `${s.role}:${s.finish}:${s.catalogKey}`)).toEqual([
      'primary:holofoil:holofoil',
      'finish:1steditionholofoil:1stEditionHolofoil',
    ]);
  });
});
