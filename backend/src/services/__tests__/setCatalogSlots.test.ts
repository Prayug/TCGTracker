import sqlite3 from 'sqlite3';

let db: sqlite3.Database;

jest.mock('../../db/database', () => ({ getDb: () => db }));
jest.mock('../setCodeService', () => ({
  setCodeService: { initialize: async () => undefined, resolveApiSet: () => undefined },
}));

import {
  collectSlotObservations,
  computeSetSummary,
  defineCardSlots,
  fetchSetCatalogRows,
  fetchSetScopeHistory,
  fetchSetValueHistory,
  growingMasterSeries,
  marketRowFinish,
  rowToSetCardDto,
} from '../setTrackerService';
import { MASTER_SCOPE, NUMBERED_SCOPE, customScope } from '../setScope';

const run = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

const json = (prices: Record<string, { market: number | null }>) => JSON.stringify(prices);

describe('defineCardSlots', () => {
  const slots = (
    rarity: string,
    prices: Record<string, { market: number | null }> | null,
    reverseMapped = false
  ) =>
    defineCardSlots(
      { cardId: 'c', rarity, tcgplayerPrices: prices ? json(prices) : null },
      reverseMapped
    ).map((s) => `${s.role}:${s.finish}`);

  it('a common with a reverse holo asks for two slots whether or not either is priced', () => {
    expect(slots('Common', { normal: { market: 0.1 }, reverseHolofoil: { market: 0.2 } })).toEqual([
      'primary:normal',
      'reverse:reverseholofoil',
    ]);
    expect(
      slots('Common', { reverseHolofoil: { market: null }, normal: { market: null } })
    ).toEqual(['primary:normal', 'reverse:reverseholofoil']);
  });

  it('a holo rare leads with its holo and keeps the reverse separate', () => {
    expect(slots('Rare Holo', { reverseHolofoil: { market: 1 }, holofoil: { market: 2 } })).toEqual(
      ['primary:holofoil', 'reverse:reverseholofoil']
    );
    expect(slots('Rare Holo V', { holofoil: { market: 2 } })).toEqual(['primary:holofoil']);
  });

  it('Unlimited is the numbered print and 1st Edition is another finish', () => {
    expect(slots('Common', { '1stEdition': { market: 9 }, unlimited: { market: 1 } })).toEqual([
      'primary:unlimited',
      'finish:1stedition',
    ]);
    expect(
      slots('Rare Holo', {
        '1stEditionHolofoil': { market: 900 },
        unlimitedHolofoil: { market: 90 },
      })
    ).toEqual(['primary:unlimitedholofoil', 'finish:1steditionholofoil']);
  });

  it('a card the catalog lists only as a reverse holo has one pocket', () => {
    expect(slots('Common', { reverseHolofoil: { market: 3 } })).toEqual([
      'primary:reverseholofoil',
    ]);
  });

  it('with no finish list, a mapped reverse print still earns its slot', () => {
    expect(slots('Common', null)).toEqual(['primary:null']);
    expect(slots('Common', null, true)).toEqual(['primary:null', 'reverse:reverseholofoil']);
  });
});

describe('marketRowFinish', () => {
  it('reads the finish from the price row first, then the mapping', () => {
    expect(marketRowFinish('Reverse Holofoil', 'normal')).toBe('reverseholofoil');
    expect(marketRowFinish('normal', 'reverseholofoil')).toBe('reverseholofoil');
    expect(marketRowFinish('1st Edition Holofoil', 'normal')).toBe('1steditionholofoil');
    expect(marketRowFinish('normal', 'holofoil')).toBe('holofoil');
    expect(marketRowFinish('normal', 'normal')).toBe('normal');
  });
});

/**
 * An invented six-card set in an in-memory database, exercising the real
 * SQL: latest quote per print, catalog-defined slots and scope history.
 */
describe('set catalog rows, summary and history against a database', () => {
  const SET = { id: 'tst1', name: 'Test Harbor', releaseDate: '2026/01/01', total: 6 };
  const NOW = new Date('2026-12-18T12:00:00Z');

  const addCard = (
    n: number,
    name: string,
    rarity: string,
    prices: Record<string, { market: number | null }> | null
  ) =>
    run(
      `INSERT INTO catalog_cards (cardId, cardName, setId, setName, setReleaseDate, cardNumber, rarity, tcgplayerPrices)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `tst1-${n}`,
        name,
        SET.id,
        SET.name,
        SET.releaseDate,
        String(n),
        rarity,
        prices ? json(prices) : null,
      ]
    );

  const addPrint = async (
    n: number,
    name: string,
    variantKey: string,
    quotes: [date: string, price: number][],
    subTypeName: string | null = null
  ) => {
    const uid = `${name}|${SET.id}|${n}|${variantKey}`;
    await run(
      `INSERT INTO card_mappings (cardId, cardName, setId, setName, cardNumber, uniqueIdentifier, variantKey)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [`tst1-${n}`, name, SET.id, SET.name, String(n), uid, variantKey]
    );
    for (const [date, price] of quotes) {
      await run(
        `INSERT INTO price_history (uniqueIdentifier, date, source, marketPrice, subTypeName)
         VALUES (?, ?, 'tcgcsv', ?, ?)`,
        [uid, date, price, subTypeName]
      );
    }
  };

  beforeAll(async () => {
    db = new sqlite3.Database(':memory:');
    await run(`CREATE TABLE catalog_cards (
      cardId TEXT PRIMARY KEY, cardName TEXT NOT NULL, setId TEXT NOT NULL, setName TEXT NOT NULL,
      setReleaseDate TEXT, cardNumber TEXT, rarity TEXT, imageSmall TEXT, imageLarge TEXT,
      tcgplayerProductId TEXT, tcgplayerPrices TEXT)`);
    await run(`CREATE TABLE card_mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, cardId TEXT NOT NULL, cardName TEXT NOT NULL,
      setId TEXT NOT NULL, setName TEXT NOT NULL, cardNumber TEXT, rarity TEXT,
      tcgplayerProductId TEXT, uniqueIdentifier TEXT NOT NULL UNIQUE, variantKey TEXT DEFAULT 'normal')`);
    await run(`CREATE TABLE price_history (
      uniqueIdentifier TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'tcgcsv',
      subTypeName TEXT, marketPrice REAL, PRIMARY KEY (uniqueIdentifier, date, source))`);

    // 1: common, both finishes priced, with an older quote that must not win.
    await addCard(1, 'Gull', 'Common', {
      normal: { market: 0.5 },
      reverseHolofoil: { market: 0.6 },
    });
    await addPrint(1, 'Gull', 'normal', [
      ['2026-12-01', 0.08],
      ['2026-12-10', 0.1],
    ]);
    await addPrint(1, 'Gull', 'reverseholofoil', [
      ['2026-12-01', 0.3],
      ['2026-12-10', 0.25],
    ]);
    // 2: holo rare; the reverse print is mapped but has never been priced.
    await addCard(2, 'Lighthouse', 'Rare Holo', {
      holofoil: { market: 2 },
      reverseHolofoil: { market: null },
    });
    await addPrint(2, 'Lighthouse', 'holofoil', [
      ['2026-12-01', 2.4],
      ['2026-12-10', 2.5],
    ]);
    await addPrint(2, 'Lighthouse', 'reverseholofoil', []);
    // 3: no finish list in the catalog; one mapped print with a price.
    await addCard(3, 'Buoy', 'Uncommon', null);
    await addPrint(3, 'Buoy', 'normal', [
      ['2026-12-01', 0.2],
      ['2026-12-10', 0.2],
    ]);
    // 4: ultra rare priced only by the catalog's own listing.
    await addCard(4, 'Captain', 'Rare Ultra', { holofoil: { market: 40 } });
    // 5: two standard finishes, each priced by its own rows.
    await addCard(5, 'Anchor', 'Common', { '1stEdition': { market: 8 }, unlimited: { market: 1 } });
    await addPrint(5, 'Anchor', 'unlimited', [
      ['2026-12-01', 1.1],
      ['2026-12-10', 1.2],
    ]);
    await addPrint(5, 'Anchor', '1stedition', [
      ['2026-12-01', 9],
      ['2026-12-10', 9.5],
    ]);
    // 6: only a reverse quote exists; it must not price the standard print.
    await addCard(6, 'Net', 'Common', {
      normal: { market: null },
      reverseHolofoil: { market: null },
    });
    await addPrint(6, 'Net', 'reverseholofoil', [
      ['2026-12-01', 0.4],
      ['2026-12-10', 0.45],
    ]);
  });

  afterAll(() => new Promise<void>((resolve) => db.close(() => resolve())));

  const cards = async () =>
    (await fetchSetCatalogRows(SET.id)).map((row) => rowToSetCardDto(row, SET));

  it('defines slots from the catalog and prices each with a quote for its own finish', async () => {
    const flat = (await cards()).flatMap((c) =>
      (c.finishes ?? []).map((f) => [f.slotId, f.price, f.priceSource])
    );
    expect(flat).toEqual([
      ['tst1-1::primary', 0.1, 'market_sync'],
      ['tst1-1::reverse', 0.25, 'market_sync'],
      ['tst1-2::primary', 2.5, 'market_sync'],
      ['tst1-2::reverse', null, null],
      ['tst1-3::primary', 0.2, 'market_sync'],
      ['tst1-4::primary', 40, 'tcgplayer_catalog'],
      ['tst1-5::primary', 1.2, 'market_sync'],
      ['tst1-5::1stedition', 9.5, 'market_sync'],
      ['tst1-6::primary', null, null],
      ['tst1-6::reverse', 0.45, 'market_sync'],
    ]);
  });

  it('keeps the legacy numeric fields, with null (never 0) standing for no price', async () => {
    const net = (await cards()).find((c) => c.id === 'tst1-6')!;
    expect(net.marketPrice).toBeNull();
    expect(net.hasPriceData).toBe(false);
    expect(net.reverseMarketPrice).toBe(0.45);
    expect(net.finishes?.[0].label).toBe('Normal');
    expect(net.finishes?.[1].label).toBe('Reverse holo');
  });

  it('summarises each scope on its own slots, unpriced slots counted and never zeroed', async () => {
    const all = await cards();
    const numbered = computeSetSummary(all, new Set(), new Set(), { scope: NUMBERED_SCOPE });
    expect(numbered.requiredCount).toBe(6);
    expect(numbered.pricedSlotCount).toBe(5);
    expect(numbered.missingUnpricedCount).toBe(1);
    expect(numbered.valueCents).toBe(10 + 250 + 20 + 4000 + 120);
    expect(numbered.missingCostCents).toBe(numbered.valueCents);

    const master = computeSetSummary(all, new Set(), new Set(), { scope: MASTER_SCOPE });
    expect(master.requiredCount).toBe(10);
    expect(master.pricedSlotCount).toBe(8);
    expect(master.valueCents).toBe(4400 + 25 + 45 + 950);
    expect(master.missingCostCents).toBe(master.valueCents);
    expect(master.byRole.reverse?.required).toBe(3);
    expect(master.byRole.finish?.required).toBe(1);

    const reverseOnly = computeSetSummary(all, new Set(), new Set(), {
      scope: customScope(['reverse'], null),
      ownedReverseIds: new Set(['tst1-6']),
    });
    expect(reverseOnly.requiredCount).toBe(3);
    expect(reverseOnly.ownedCount).toBe(1);
    expect(reverseOnly.ownedValueCents).toBe(45);
    expect(reverseOnly.missingCostCents).toBe(25);
    expect(reverseOnly.missingUnpricedCount).toBe(1);
  });

  it('follows a scope and a missing basket through history as stable baskets', async () => {
    const history = await fetchSetScopeHistory(
      SET.id,
      '90d',
      customScope(['primary', 'reverse'], ['Common']),
      ['tst1-1::reverse', 'tst1-6::reverse'],
      NOW
    );
    // Commons: Gull (2 slots), Anchor (primary), Net (2 slots). Net's standard print has no
    // history, so 4 of 5 slots are observed: under the 90% rule, no series is drawn.
    expect(history.requiredCount).toBe(5);
    expect(history.value.basketCount).toBe(5);
    expect(history.value.observedCount).toBe(4);
    expect(history.value.excludedNoHistory).toBe(1);
    expect(history.value.points).toEqual([]);
    expect(history.value.meetsCoverageRule).toBe(false);
    expect(history.completion?.points).toEqual([
      { date: '2026-12-01', valueCents: 70 },
      { date: '2026-12-10', valueCents: 70 },
    ]);
    expect(history.completion?.stableCount).toBe(2);
    expect(history.completion?.meetsCoverageRule).toBe(true);

    const rares = await fetchSetScopeHistory(
      SET.id,
      '90d',
      customScope(['primary'], ['Rare Holo', 'Uncommon']),
      null,
      NOW
    );
    expect(rares.completion).toBeNull();
    expect(rares.value.points).toEqual([
      { date: '2026-12-01', valueCents: 240 + 20 },
      { date: '2026-12-10', valueCents: 250 + 20 },
    ]);
    expect(rares.value.meetsCoverageRule).toBe(true);
  });

  it('leaves quotes older than the range out of the window', async () => {
    const week = await fetchSetScopeHistory(
      SET.id,
      '7d',
      customScope(['primary'], ['Rare Holo', 'Uncommon']),
      null,
      new Date('2026-12-12T00:00:00Z')
    );
    expect(week.value.points).toEqual([{ date: '2026-12-10', valueCents: 270 }]);
    // One point is not a history.
    expect(week.value.meetsCoverageRule).toBe(false);
  });

  it('still serves the legacy master series', async () => {
    const legacy = await fetchSetValueHistory(SET.id, '90d', NOW);
    expect(legacy).toEqual([
      { date: '2026-12-01', setValue: 4.48, cardsPriced: 4 },
      { date: '2026-12-10', setValue: 4.7, cardsPriced: 4 },
    ]);
  });
});

describe('collectSlotObservations and growingMasterSeries', () => {
  const card = {
    cardId: 'x-1',
    cardName: 'Kite',
    setName: 'Windy',
    cardNumber: '1',
    rarity: 'Rare Holo',
    tcgplayerProductId: null,
    slots: defineCardSlots(
      {
        cardId: 'x-1',
        rarity: 'Rare Holo',
        tcgplayerPrices: json({ holofoil: { market: 1 }, reverseHolofoil: { market: 1 } }),
      },
      false
    ),
  };
  const row = (date: string, marketPrice: number, subTypeName: string, variantKey = 'normal') => ({
    cardId: 'x-1',
    cardName: 'Kite',
    setName: 'Windy',
    cardNumber: '1',
    tcgplayerProductId: null,
    rarity: 'Rare Holo',
    date,
    marketPrice,
    subTypeName,
    variantKey,
  });

  it('routes each row to the slot of its finish and prefers the holo quote for a holo rare', () => {
    const observations = collectSlotObservations(
      [card],
      [
        row('2026-12-01', 3, 'Normal'),
        row('2026-12-01', 2, 'Holofoil'),
        row('2026-12-01', 5, 'Reverse Holofoil'),
        row('2026-12-02', 6, 'normal', 'reverseholofoil'),
      ]
    ).sort((a, b) => (a.slotId + a.date < b.slotId + b.date ? -1 : 1));
    expect(observations).toEqual([
      { slotId: 'x-1::primary', date: '2026-12-01', priceCents: 200 },
      { slotId: 'x-1::reverse', date: '2026-12-01', priceCents: 500 },
      { slotId: 'x-1::reverse', date: '2026-12-02', priceCents: 600 },
    ]);
  });

  it('carries each slot forward in the legacy series', () => {
    const slots = [
      {
        slotId: 'x-1::primary',
        cardId: 'x-1',
        pocket: 'x-1',
        role: 'primary' as const,
        finish: 'holofoil',
        rarity: null,
        priceCents: 200,
      },
      {
        slotId: 'x-1::reverse',
        cardId: 'x-1',
        pocket: 'x-1',
        role: 'reverse' as const,
        finish: 'reverseholofoil',
        rarity: null,
        priceCents: 600,
      },
    ];
    expect(
      growingMasterSeries(slots, [
        { slotId: 'x-1::primary', date: '2026-12-01', priceCents: 200 },
        { slotId: 'x-1::reverse', date: '2026-12-02', priceCents: 600 },
        { slotId: 'x-1::primary', date: '2026-12-03', priceCents: 150 },
      ])
    ).toEqual([
      { date: '2026-12-01', setValue: 2, cardsPriced: 1 },
      { date: '2026-12-02', setValue: 8, cardsPriced: 1 },
      { date: '2026-12-03', setValue: 7.5, cardsPriced: 1 },
    ]);
  });
});
