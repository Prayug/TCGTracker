/**
 * The deal feed end to end, against a real in-memory database and a mocked
 * eBay: raw, graded, fixed price, auction, saved and review queues, why a feed
 * is empty, what a deal costs delivered, and the last finished crawl staying
 * browsable while a new one runs.
 *
 * Every listing here is synthetic and no seller is real.
 */
import sqlite3 from 'sqlite3';

let mockDb: sqlite3.Database;
const searchEbayListings = jest.fn();
/** Runs once, inside the next getDeals, right after it has read the snapshot. */
const mockAfterSnapshotRead: { hook: (() => Promise<void>) | null } = { hook: null };

jest.mock('../../db/database', () => ({ getDb: () => mockDb }));
jest.mock('../canonicalPriceService', () => ({
  getLatestCanonicalPrice: jest.fn(async () => null),
}));
jest.mock('../deals/snapshotStore', () => {
  const actual = jest.requireActual('../deals/snapshotStore');
  return {
    ...actual,
    loadFeedSnapshot: async (key: string) => {
      const snapshot = await actual.loadFeedSnapshot(key);
      const hook = mockAfterSnapshotRead.hook;
      mockAfterSnapshotRead.hook = null;
      if (hook) await hook();
      return snapshot;
    },
  };
});
jest.mock('../ebayBrowseClient', () => ({
  CCG_INDIVIDUAL_CARDS_CATEGORY: '183454',
  EBAY_BROWSE_MAX_OFFSET: 10_000,
  EBAY_BROWSE_PAGE_SIZE: 200,
  getEbayCooldownRemainingMs: jest.fn(async () => 0),
  getEbayCooldownInfo: jest.fn(async () => ({ remainingMs: 0, until: null, reason: null })),
  isEbayBrowseConfigured: jest.fn(() => true),
  searchEbayListings: (...args: unknown[]) => searchEbayListings(...args),
}));

import { dealsMigrations } from '../../db/migrationModules/deals';
import { dbAll, dbRun } from '../../db/promisified';
import {
  __resetDealCrawlsForTests,
  __settleDealCrawlsForTests,
  getDeals,
  listSavedDeals,
  saveDeal,
  type DealCardPayload,
  type DealsResult,
} from '../ebayDealService';
import { setDealCrawlTimingsForTests } from '../deals/crawlPolicy';
import { matchPrecisionReport, recordMatchFeedback } from '../deals/matchFeedback';

jest.setTimeout(60_000);

const HOUR = 3_600_000;
const USER = 7;

type Listing = Record<string, unknown> & { listingId: string; title: string };

function listing(id: string, title: string, overrides: Record<string, unknown> = {}): Listing {
  const now = Date.now();
  return {
    listingId: `v1|${id}|0`,
    title,
    url: `https://www.ebay.com/itm/${id}`,
    imageUrl: `https://i.ebayimg.com/images/g/img${id}/s-l500.jpg`,
    listingPrice: 30,
    shipping: 0,
    shippingKnown: true,
    currency: 'USD',
    listingType: 'bin',
    buyingOptions: ['FIXED_PRICE'],
    endDate: new Date(now + 72 * HOUR).toISOString(),
    createdDate: new Date(now - 5 * HOUR).toISOString(),
    condition: 'Ungraded',
    conditionId: '4000',
    conditionDescription: null,
    conditionDescriptors: ['Card Condition: Near mint or better'],
    sellerUsername: `shop_${id}`,
    sellerFeedbackPct: 99.5,
    sellerFeedbackScore: 800,
    shortDescription: null,
    itemCountry: 'US',
    ...overrides,
  };
}

const SHANKS = 'Shanks OP01-120 SEC Romance Dawn English';
const ZORO = 'Roronoa Zoro OP01-025 SR Romance Dawn English';
const SIGNED_PARALLEL = 'Shanks OP01-120 Parallel Alt Art SEC Romance Dawn signed';
const LUFFY = 'Monkey D Luffy OP05-119 SEC Awakening of the New Era English';

/** What the mocked eBay holds. Returned once, by the first search of the plan. */
function marketplace(): Listing[] {
  const now = Date.now();
  return [
    listing('1001', SHANKS, { listingPrice: 40, shipping: 4, sellerUsername: 'reef_cards' }),
    // The same listing again as a second variation.
    { ...listing('1001', SHANKS, { listingPrice: 40, shipping: 4 }), listingId: 'v1|1001|1' },
    listing('1002', `PSA 10 ${SHANKS}`, { listingPrice: 150, condition: 'Graded' }),
    listing('1003', ZORO, {
      listingPrice: 5,
      listingType: 'auction',
      buyingOptions: ['AUCTION'],
      endDate: new Date(now + 30 * HOUR).toISOString(),
    }),
    listing('1004', SIGNED_PARALLEL, { listingPrice: 250 }),
    listing('1005', LUFFY, { listingPrice: 18, shipping: 0, shippingKnown: false }),
    listing('2001', `${SHANKS} proxy`),
    listing('2002', 'Shanks OP01-120 SEC Romance Dawn Japanese'),
    listing('2003', `2x ${SHANKS}`),
    listing('2004', SHANKS, { currency: 'GBP' }),
    listing('2005', 'Nami OP01-016 Romance Dawn'),
    listing('2006', `PSA 9 ${SHANKS}`, { listingPrice: 60, condition: 'Graded' }),
    listing('2007', 'Shanks OP01-120 Manga Rare Romance Dawn'),
  ];
}

const run = (sql: string) => dbRun(sql);

async function pollUntilIdle(query: Parameters<typeof getDeals>[0], userId?: number) {
  for (let i = 0; i < 600; i += 1) {
    const result = await getDeals(query, userId);
    if (!result.meta.scanning) return result;
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  throw new Error('crawl did not finish');
}

/** A restart long enough ago that the working pool is gone. The snapshot stays unless asked. */
async function startOver(options: { forgetSnapshot?: boolean } = {}): Promise<void> {
  // A crawl reports done before its last writes land; wait for them before clearing.
  await __settleDealCrawlsForTests();
  __resetDealCrawlsForTests();
  await run('DELETE FROM ebay_deal_scan_cache');
  if (options.forgetSnapshot) await run('DELETE FROM deal_feed_snapshots');
}

const byId = (rows: DealCardPayload[], id: string) =>
  rows.find((row) => row.listingId.startsWith(`v1|${id}|`));

beforeAll(async () => {
  mockDb = new sqlite3.Database(':memory:');
  // Twice: every migration has to be safe to run again.
  for (let pass = 0; pass < 2; pass += 1) {
    for (const migration of dealsMigrations) await migration.up(mockDb);
  }
  await run(`CREATE TABLE onepiece_catalog (
    catalogId TEXT PRIMARY KEY, cardName TEXT, setId TEXT, setName TEXT, cardSetId TEXT,
    rarity TEXT, imageUrl TEXT, marketPrice REAL)`);
  await run(`CREATE TABLE onepiece_price_history (
    catalogId TEXT, marketPrice REAL, date TEXT, source TEXT)`);
  await run(`CREATE TABLE graded_prices (
    cardId TEXT, variantKey TEXT, grader TEXT, grade TEXT, price REAL, soldListings INTEGER,
    fetchedAt TEXT, verified INTEGER, matchScore REAL, lastSoldDate TEXT, lastSoldPrice REAL,
    listedLow REAL, listedAvg REAL, listedCount INTEGER)`);

  const today = new Date().toISOString().slice(0, 10);
  const catalog: Array<[string, string, string, string, string, number]> = [
    ['OP-01::OP01-120::Shanks', 'Shanks', 'OP-01', 'Romance Dawn', 'OP01-120', 60],
    [
      'OP-01::OP01-120_p1::Shanks (Parallel)',
      'Shanks (Parallel)',
      'OP-01',
      'Romance Dawn',
      'OP01-120',
      400,
    ],
    [
      'OP-05::OP05-119::Monkey.D.Luffy',
      'Monkey.D.Luffy',
      'OP-05',
      'Awakening of the New Era',
      'OP05-119',
      30,
    ],
    ['OP-01::OP01-025::Roronoa Zoro', 'Roronoa Zoro', 'OP-01', 'Romance Dawn', 'OP01-025', 20],
  ];
  for (const [catalogId, cardName, setId, setName, cardSetId, price] of catalog) {
    await dbRun(
      `INSERT INTO onepiece_catalog (catalogId, cardName, setId, setName, cardSetId, rarity, imageUrl, marketPrice)
       VALUES (?, ?, ?, ?, ?, 'SEC', NULL, ?)`,
      [catalogId, cardName, setId, setName, cardSetId, price]
    );
    await dbRun(
      `INSERT INTO onepiece_price_history (catalogId, marketPrice, date, source) VALUES (?, ?, ?, 'optcg')`,
      [catalogId, price, today]
    );
  }
  await dbRun(
    `INSERT INTO graded_prices (cardId, variantKey, grader, grade, price, soldListings, fetchedAt, verified, matchScore)
     VALUES ('OP-01::OP01-120::Shanks', 'normal', 'psa', '10', 200, 12, ?, 1, 0.9)`,
    [new Date().toISOString()]
  );
});

afterAll(async () => {
  __resetDealCrawlsForTests();
  await new Promise<void>((resolve) => mockDb.close(() => resolve()));
});

describe('deal feed', () => {
  let feed: DealsResult;

  beforeAll(async () => {
    __resetDealCrawlsForTests();
    searchEbayListings.mockImplementation(async (options: { priceMin?: number; offset: number }) =>
      options.priceMin === 10 && options.offset === 0
        ? { listings: marketplace(), total: 13 }
        : { listings: [], total: 0 }
    );
    await getDeals({ game: 'onepiece' });
    feed = await pollUntilIdle({ game: 'onepiece' });
  });

  it('reports one explicit state once the crawl has finished', () => {
    expect(feed.meta.state).toBe('fresh');
    expect(feed.meta.scanning).toBe(false);
    expect(feed.meta.emptyReason).toBeNull();
    expect(feed.meta.activeFilters).toEqual([]);
    expect(feed.meta.crawl).toEqual(
      expect.objectContaining({ trigger: 'page_open', bounded: true, truncated: false })
    );
    expect(feed.meta.snapshot?.ageMs).toBeLessThan(60_000);
  });

  it('accounts for every listing it read, by what happened to it', () => {
    const { counts } = feed.meta;
    expect(counts.scanned).toBe(13);
    expect(counts.unmatched).toBe(1);
    expect(counts.rejected).toEqual(
      expect.objectContaining({
        proxy_custom: 1,
        wrong_language: 1,
        lot: 1,
        non_usd_currency: 1,
        unpriced_grade: 1,
        wrong_print: 1,
      })
    );
    expect(counts.rejectedTotal).toBe(6);
    // One listing came back twice, as two variations of the same item.
    expect(counts.duplicates).toBe(1);
  });

  it('prices a raw fixed-price listing against the raw market, delivered', () => {
    const raw = byId(feed.deals, '1001')!;
    expect(raw).toBeDefined();
    expect(raw.dealCondition).toBe('raw');
    expect(raw.listingType).toBe('bin');
    expect(raw.cardId).toBe('OP-01::OP01-120::Shanks');
    expect(raw.marketValue).toBe(60);
    expect(raw.allInCost).toBe(44);
    expect(raw.reviewReasons).toEqual([]);
    expect(raw.money).toEqual(
      expect.objectContaining({
        priceCents: 4000,
        shippingCents: 400,
        deliveredCents: 4400,
        deliveredLowCents: 4400,
        deliveredHighCents: 4400,
        priceIsFinal: true,
        taxCents: null,
      })
    );
    expect(raw.money?.uncertainty).toEqual(['tax_not_included']);
    // Selling at market is not free: fees and postage come off the $60.
    expect(raw.money?.exit?.saleCents).toBe(6000);
    expect(raw.money?.exit?.proceedsCents).toBeLessThan(6000);
    expect(raw.money?.netAfterResaleCents).toBe(raw.money!.exit!.proceedsCents - 4400);
  });

  it('prices a slab against the same company and grade, never another grade', () => {
    const slab = byId(feed.deals, '1002')!;
    expect(slab).toBeDefined();
    expect(slab.dealCondition).toBe('graded');
    expect(slab.grader).toBe('psa');
    expect(slab.grade).toBe('10');
    expect(slab.marketValue).toBe(200);
    expect(slab.matchChecks).toEqual(
      expect.arrayContaining([{ field: 'grade', status: 'confirmed' }])
    );
    // The PSA 9 has no PSA 9 price on file, so it is not compared with the PSA 10's.
    const everything = [...feed.deals, ...feed.review];
    expect(byId(everything, '2006')).toBeUndefined();
  });

  it("shows a running auction's bid as a bid, not a purchase price", () => {
    const auction = byId(feed.deals, '1003') ?? byId(feed.review, '1003');
    expect(auction).toBeDefined();
    expect(auction!.listingType).toBe('auction');
    expect(auction!.liveAuction).toBe(true);
    expect(auction!.maxBid).not.toBeNull();
    expect(auction!.money?.priceIsFinal).toBe(false);
    expect(auction!.money?.uncertainty).toContain('auction_not_final');
    expect(auction!.money?.netAfterResaleCents).toBeNull();
    // A live auction never counts toward savings.
    expect(feed.summary.potentialSavings).toBe(
      Math.round(
        feed.deals
          .filter((d) => !d.liveAuction)
          .reduce((sum, d) => sum + Math.max(0, d.discountAmount), 0) * 100
      ) / 100
    );
  });

  it('never treats unstated shipping as free', async () => {
    const unknown = byId(feed.deals, '1005')!;
    expect(unknown).toBeDefined();
    expect(unknown.shippingKnown).toBe(false);
    expect(unknown.allInCost).toBeGreaterThan(unknown.listingPrice);
    expect(unknown.money?.shippingCents).toBeNull();
    expect(unknown.money?.deliveredCents).toBeNull();
    expect(unknown.money?.deliveredLowCents).toBe(1800);
    expect(unknown.money?.deliveredHighCents).toBe(1800 + unknown.money!.shippingAllowanceCents);
    expect(unknown.money?.uncertainty).toContain('shipping_unknown');
    const free = await getDeals({ game: 'onepiece', freeShipping: true });
    expect(byId(free.deals, '1005')).toBeUndefined();
  });

  it('sends a match made on assumptions to the review queue with its reasons', () => {
    const vague = byId(feed.review, '1004')!;
    expect(vague).toBeDefined();
    expect(byId(feed.deals, '1004')).toBeUndefined();
    expect(vague.feed).toBe('review');
    expect(vague.cardId).toBe('OP-01::OP01-120_p1::Shanks (Parallel)');
    // A signed copy is not priced by the unsigned card.
    expect(vague.reviewReasons).toEqual(['altered_or_error']);
    expect(vague.matchChecks).toEqual(
      expect.arrayContaining([
        { field: 'print', status: 'confirmed' },
        { field: 'set', status: 'confirmed' },
      ])
    );
  });

  it('adds an optional tax rate to the delivered total', async () => {
    const taxed = await getDeals({ game: 'onepiece', taxRatePpm: 82_500 });
    const raw = byId(taxed.deals, '1001')!;
    // 8.25% of $44.00 is $3.63.
    expect(raw.money?.taxCents).toBe(363);
    expect(raw.money?.deliveredCents).toBe(4763);
    expect(raw.money?.uncertainty).not.toContain('tax_not_included');
  });

  it('applies the listing-type filter when the feed is read', async () => {
    const calls = searchEbayListings.mock.calls.length;
    const bin = await getDeals({ game: 'onepiece', listingType: 'bin' });
    const auctions = await getDeals({ game: 'onepiece', listingType: 'auction' });
    expect(bin.deals.every((d) => d.listingType === 'bin')).toBe(true);
    expect([...auctions.deals, ...auctions.review].every((d) => d.listingType === 'auction')).toBe(
      true
    );
    expect(bin.meta.activeFilters).toEqual(['listingType']);
    // Filtering reads the shared crawl; it does not start another.
    expect(searchEbayListings.mock.calls.length).toBe(calls);
  });

  it('tells filters that hide every deal apart from there being none', async () => {
    const hidden = await getDeals({ game: 'onepiece', minDiscount: 99 });
    expect(hidden.deals).toEqual([]);
    expect(hidden.meta.emptyReason).toBe('filters_hide_all');
    expect(hidden.meta.activeFilters).toEqual(['minDiscount']);
    expect(hidden.meta.counts.hiddenByFilters).toBeGreaterThan(0);
  });

  it('keeps saved deals, marks them in the feed and says when one has ended', async () => {
    const raw = byId(feed.deals, '1001')!;
    await saveDeal(USER, raw.listingId, {
      game: 'onepiece',
      cardId: raw.cardId,
      uniqueIdentifier: raw.uniqueIdentifier,
      listingUrl: raw.listingUrl,
      listingPrice: raw.listingPrice,
      shippingPrice: raw.shipping,
      marketPriceSnapshot: raw.marketValue,
      discountPercentSnapshot: raw.discountPercent,
      matchConfidence: raw.matchConfidence,
      listingEndTime: raw.endDate,
    });
    await saveDeal(USER, 'v1|999|0', {
      game: 'onepiece',
      cardId: raw.cardId,
      uniqueIdentifier: raw.uniqueIdentifier,
      listingUrl: 'https://www.ebay.com/itm/999',
      listingPrice: 20,
      shippingPrice: 0,
      marketPriceSnapshot: 60,
      discountPercentSnapshot: 66,
      matchConfidence: 0.9,
      listingEndTime: new Date(Date.now() - HOUR).toISOString(),
    });
    const mine = await getDeals({ game: 'onepiece' }, USER);
    expect(byId(mine.deals, '1001')?.saved).toBe(true);
    expect(byId(mine.deals, '1002')?.saved).toBe(false);
    const saved = await listSavedDeals(USER, 'onepiece');
    expect(saved.find((d) => d.ebayListingId === raw.listingId)?.status).toBe('active');
    expect(saved.find((d) => d.ebayListingId === 'v1|999|0')?.status).toBe('ended');
    expect(saved.find((d) => d.ebayListingId === raw.listingId)?.currentMarketValue).toBe(60);
  });

  it('stores a one-tap rejection, hides the match from that reader and feeds the benchmark', async () => {
    const vague = byId(feed.review, '1004')!;
    await recordMatchFeedback({
      userId: USER,
      game: 'onepiece',
      listingId: vague.listingId,
      verdict: 'incorrect',
      reason: 'wrong_print',
      listingTitle: vague.listingTitle,
      itemCountry: vague.itemCountry,
      card: {
        cardId: vague.cardId,
        cardName: vague.cardName,
        setId: vague.setId,
        setName: vague.setName,
        cardNumber: vague.cardNumber,
        variantKey: vague.variantKey,
        uniqueIdentifier: vague.uniqueIdentifier,
      },
      grade: 'raw',
      matchConfidence: vague.matchConfidence,
      feed: 'review',
    });
    const raw = byId(feed.deals, '1001')!;
    await recordMatchFeedback({
      userId: USER,
      game: 'onepiece',
      listingId: raw.listingId,
      verdict: 'correct',
      listingTitle: raw.listingTitle,
      itemCountry: raw.itemCountry,
      card: {
        cardId: raw.cardId,
        cardName: raw.cardName,
        setId: raw.setId,
        setName: raw.setName,
        cardNumber: raw.cardNumber,
        variantKey: raw.variantKey,
        uniqueIdentifier: raw.uniqueIdentifier,
      },
      grade: 'raw',
    });
    const stored = await dbAll<{ verdict: string; reason: string | null }>(
      'SELECT verdict, reason FROM deal_match_feedback WHERE user_id = ? ORDER BY id',
      [USER]
    );
    expect(stored).toEqual([
      { verdict: 'incorrect', reason: 'wrong_print' },
      { verdict: 'correct', reason: null },
    ]);

    const mine = await getDeals({ game: 'onepiece' }, USER);
    expect(byId(mine.deals, '1001')?.yourVerdict).toBe('correct');
    expect(byId(mine.review, '1004')?.yourVerdict).toBe('incorrect');

    const report = await matchPrecisionReport();
    expect(report.synthetic.acceptPrecision).toBe(1);
    expect(report.reviewed?.cases).toBe(2);
    // The rejected match is one the matcher itself only sent to review: not a wrong accept.
    expect(report.reviewed?.wrongAccepts).toEqual([]);
    expect(report.reviewed?.classes.find((c) => c.class === 'exact')?.recall).toBe(1);

    await expect(
      recordMatchFeedback({
        userId: USER,
        game: 'onepiece',
        listingId: 'v1|5|0',
        verdict: 'incorrect',
        listingTitle: 'x',
        card: {
          cardId: 'a',
          cardName: 'a',
          setId: 'a',
          setName: 'a',
          uniqueIdentifier: 'a',
        },
        grade: 'raw',
      })
    ).rejects.toThrow('needs a reason');
  });

  it('remembers a relist under a new listing id', async () => {
    const rows = await dbAll<{ listing_id: string; relist_count: number }>(
      `SELECT listing_id, relist_count FROM deal_listing_sightings WHERE fingerprint LIKE 'reef_cards|%'`
    );
    expect(rows).toEqual([{ listing_id: 'v1|1001|0', relist_count: 0 }]);
  });
});

describe('deal feed over time', () => {
  it('keeps the last finished crawl browsable, with its age, while a new crawl runs', async () => {
    await startOver();
    const gate: { release: (() => void) | null } = { release: null };
    searchEbayListings.mockReset();
    searchEbayListings.mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.release = () => resolve({ listings: [], total: 0 });
        })
    );
    const during = await getDeals({ game: 'onepiece' });
    expect(during.meta.scanning).toBe(true);
    expect(during.meta.state).toBe('revalidating');
    expect(during.meta.snapshot).toEqual(
      expect.objectContaining({ servedDeals: during.deals.length + during.review.length })
    );
    expect(during.meta.snapshot!.ageMs).toBeGreaterThanOrEqual(0);
    expect(during.deals.length).toBeGreaterThan(0);
    expect(during.deals.every((d) => d.fromSnapshot === true)).toBe(true);
    expect(during.deals.every((d) => typeof d.lastSeenAt === 'string')).toBe(true);

    searchEbayListings.mockImplementation(async () => ({ listings: [], total: 0 }));
    gate.release?.();
    const after = await pollUntilIdle({ game: 'onepiece' });
    // The new crawl found nothing: the feed is empty and says the crawl matched nothing.
    expect(after.meta.state).toBe('fresh');
    expect(after.deals).toEqual([]);
    expect(after.meta.emptyReason).toBe('not_scanned_yet');
  });

  it('says when every listing it matched was rejected', async () => {
    await startOver({ forgetSnapshot: true });
    searchEbayListings.mockReset();
    searchEbayListings.mockImplementation(async (options: { priceMin?: number; offset: number }) =>
      options.priceMin === 10 && options.offset === 0
        ? {
            listings: [
              listing('3001', `${SHANKS} proxy`),
              listing('3002', `2x ${SHANKS}`),
              listing('3003', 'Shanks OP01-120 SEC Romance Dawn Japanese'),
            ],
            total: 3,
          }
        : { listings: [], total: 0 }
    );
    await getDeals({ game: 'onepiece' });
    const rejected = await pollUntilIdle({ game: 'onepiece' });
    expect(rejected.deals).toEqual([]);
    expect(rejected.meta.emptyReason).toBe('all_rejected');
    expect(rejected.meta.counts.rejectedTotal).toBe(3);
  });

  it('says when listings were read and none matched a tracked card', async () => {
    await startOver({ forgetSnapshot: true });
    searchEbayListings.mockReset();
    searchEbayListings.mockImplementation(async (options: { priceMin?: number; offset: number }) =>
      options.priceMin === 10 && options.offset === 0
        ? { listings: [listing('4001', 'Nami OP01-016 Romance Dawn')], total: 1 }
        : { listings: [], total: 0 }
    );
    await getDeals({ game: 'onepiece' });
    const none = await pollUntilIdle({ game: 'onepiece' });
    expect(none.meta.emptyReason).toBe('zero_matches');
    expect(none.meta.counts.unmatched).toBe(1);
  });

  it('says when cards matched but none is priced under its market', async () => {
    await startOver({ forgetSnapshot: true });
    searchEbayListings.mockReset();
    searchEbayListings.mockImplementation(async (options: { priceMin?: number; offset: number }) =>
      options.priceMin === 10 && options.offset === 0
        ? { listings: [listing('5001', SHANKS, { listingPrice: 75 })], total: 1 }
        : { listings: [], total: 0 }
    );
    await getDeals({ game: 'onepiece' });
    const overpriced = await pollUntilIdle({ game: 'onepiece' });
    expect(overpriced.deals).toEqual([]);
    expect(overpriced.meta.emptyReason).toBe('none_under_market');
    expect(overpriced.meta.activeFilters).toEqual([]);
  });

  it('drops an auction once it has ended and says the deals expired', async () => {
    await startOver({ forgetSnapshot: true });
    setDealCrawlTimingsForTests({ autoRevalidateAfterMs: 365 * 24 * HOUR });
    searchEbayListings.mockReset();
    const endsAt = Date.now() + HOUR;
    searchEbayListings.mockImplementation(async (options: { priceMin?: number; offset: number }) =>
      options.priceMin === 10 && options.offset === 0
        ? {
            listings: [
              listing('6001', SHANKS, {
                listingPrice: 30,
                listingType: 'auction',
                buyingOptions: ['AUCTION'],
                endDate: new Date(endsAt).toISOString(),
              }),
            ],
            total: 1,
          }
        : { listings: [], total: 0 }
    );
    await getDeals({ game: 'onepiece' });
    const live = await pollUntilIdle({ game: 'onepiece' });
    expect(byId(live.deals, '6001')).toBeDefined();

    const realNow = Date.now;
    const spy = jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 2 * HOUR);
    try {
      const later = await getDeals({ game: 'onepiece' });
      expect(later.deals).toEqual([]);
      expect(later.meta.counts.expired).toBe(1);
      expect(later.meta.emptyReason).toBe('all_expired');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('feed state while a crawl finishes', () => {
  it('never reports a finished crawl beside a snapshot read before it finished', async () => {
    await startOver({ forgetSnapshot: true });
    searchEbayListings.mockReset();
    let releaseCrawl!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseCrawl = resolve;
    });
    searchEbayListings.mockImplementation(
      async (options: { priceMin?: number; offset: number }) => {
        await held;
        return options.priceMin === 10 && options.offset === 0
          ? { listings: marketplace(), total: 13 }
          : { listings: [], total: 0 };
      }
    );
    // The first crawl finishes after this request has read the snapshot (there is
    // none yet) and before the request has finished.
    mockAfterSnapshotRead.hook = async () => {
      releaseCrawl();
      await pollUntilIdle({ game: 'onepiece' });
    };
    const during = await getDeals({ game: 'onepiece' });
    expect(mockAfterSnapshotRead.hook).toBeNull();
    // Still scanning (the reader asks again) or done with its snapshot; never "stale".
    expect(during.meta.state).not.toBe('stale_crawl');
    if (!during.meta.scanning) expect(during.meta.snapshot).not.toBeNull();

    const settled = await pollUntilIdle({ game: 'onepiece' });
    expect(settled.meta.state).toBe('fresh');
    expect(settled.meta.snapshot).not.toBeNull();
    await __settleDealCrawlsForTests();
  });
});
