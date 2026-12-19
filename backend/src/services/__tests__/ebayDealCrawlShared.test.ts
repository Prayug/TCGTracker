/**
 * One bounded crawl is shared by every reader of the Deals page. These tests
 * pin the behaviours that used to make the page alternate between connecting,
 * reconnecting and zero listings: readers pausing each other's crawl, Refresh
 * restarting a crawl that was already running, and retry loops with no end.
 */
const searchEbayListings = jest.fn();
const cooldownRemaining = jest.fn(async () => 0);

jest.mock('../../db/database', () => ({ getDb: jest.fn() }));
jest.mock('../../db/promisified', () => ({
  dbAll: jest.fn(async () => []),
  dbGet: jest.fn(async () => undefined),
  dbRun: jest.fn(async () => ({ changes: 0, lastID: 0 })),
}));
jest.mock('../canonicalPriceService', () => ({
  getLatestCanonicalPrice: jest.fn(async () => null),
}));
jest.mock('../ebayBrowseClient', () => ({
  CCG_INDIVIDUAL_CARDS_CATEGORY: '183454',
  EBAY_BROWSE_MAX_OFFSET: 10_000,
  EBAY_BROWSE_PAGE_SIZE: 200,
  getEbayCooldownRemainingMs: () => cooldownRemaining(),
  getEbayCooldownInfo: async () => ({
    remainingMs: await cooldownRemaining(),
    reason: (await cooldownRemaining()) > 0 ? 'daily_quota' : null,
  }),
  isEbayBrowseConfigured: jest.fn(() => true),
  searchEbayListings: (...args: unknown[]) => searchEbayListings(...args),
}));

import { getDeals, __resetDealCrawlsForTests } from '../ebayDealService';
import { DEAL_CRAWL_LIMITS } from '../deals/crawlPolicy';

type SearchOptions = {
  query: string;
  offset: number;
  sort: string;
  buyingOptions: string;
  priceMin?: number;
  priceMax?: number;
};

let nextId = 0;

function listings(count: number) {
  const now = Date.now();
  return Array.from({ length: count }, () => {
    nextId += 1;
    return {
      listingId: `v1|${nextId}|0`,
      title: 'Trading card with no number',
      url: 'https://www.ebay.com/itm/1',
      imageUrl: null,
      listingPrice: 20,
      shipping: 0,
      shippingKnown: true,
      currency: 'USD',
      listingType: 'bin',
      buyingOptions: ['FIXED_PRICE'],
      endDate: new Date(now + 72 * 3_600_000).toISOString(),
      createdDate: new Date(now - 10 * 3_600_000).toISOString(),
      condition: null,
      conditionId: null,
      conditionDescription: null,
      conditionDescriptors: [],
      sellerUsername: null,
      sellerFeedbackPct: null,
      sellerFeedbackScore: null,
      shortDescription: null,
      itemCountry: 'US',
    };
  });
}

const tick = (ms = 2) => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls for the first search of a game's plan: its opening page. */
function firstSearchCalls(word: string): number {
  return searchEbayListings.mock.calls.filter(([options]) => {
    const o = options as SearchOptions;
    return (
      o.query === word &&
      o.offset === 0 &&
      o.buyingOptions === 'FIXED_PRICE' &&
      o.priceMin === 10 &&
      o.priceMax === 25
    );
  }).length;
}

async function pollUntilIdle(queries: Array<Parameters<typeof getDeals>[0]>, maxPolls = 800) {
  for (let i = 0; i < maxPolls; i += 1) {
    const results = [];
    for (const query of queries) results.push(await getDeals(query));
    if (results.every((r) => !r.meta.scanning)) return results;
    await tick();
  }
  throw new Error('crawls did not finish');
}

jest.setTimeout(60_000);

beforeEach(() => {
  jest.useRealTimers();
  searchEbayListings.mockReset();
  cooldownRemaining.mockReset();
  cooldownRemaining.mockResolvedValue(0);
  __resetDealCrawlsForTests();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('shared bounded deal crawl', () => {
  it('lets readers of different games crawl side by side without restarting each other', async () => {
    searchEbayListings.mockImplementation(async () => {
      await tick(1);
      return { listings: listings(3), total: 3 };
    });
    const [pokemon, onepiece] = await pollUntilIdle([{ game: 'pokemon' }, { game: 'onepiece' }]);
    expect(pokemon.meta.queriesDone).toBe(pokemon.meta.queriesTotal);
    expect(onepiece.meta.queriesDone).toBe(onepiece.meta.queriesTotal);
    // Each search ran once. A paused-and-restarted crawl would ask again from the top.
    expect(firstSearchCalls('Pokemon')).toBe(1);
    expect(firstSearchCalls('One Piece')).toBe(1);
    expect(searchEbayListings.mock.calls.length).toBe(
      pokemon.meta.queriesTotal + onepiece.meta.queriesTotal
    );
  });

  it('shares one crawl between many readers who open the page at the same moment', async () => {
    searchEbayListings.mockImplementation(async () => {
      await tick(1);
      return { listings: listings(2), total: 2 };
    });
    const first = await Promise.all(
      Array.from({ length: 20 }, () => getDeals({ game: 'pokemon' }))
    );
    expect(first.every((r) => r.meta.scanning)).toBe(true);
    const [done] = await pollUntilIdle([{ game: 'pokemon' }]);
    expect(firstSearchCalls('Pokemon')).toBe(1);
    expect(searchEbayListings.mock.calls.length).toBe(done.meta.queriesTotal);
  });

  it('uses the same crawl whatever listing type a reader filters by', async () => {
    searchEbayListings.mockImplementation(async () => {
      await tick(1);
      return { listings: listings(2), total: 2 };
    });
    await getDeals({ game: 'pokemon', listingType: 'auction' });
    await getDeals({ game: 'pokemon', listingType: 'bin' });
    const [done] = await pollUntilIdle([
      { game: 'pokemon', listingType: 'auction' },
      { game: 'pokemon', listingType: 'bin' },
      { game: 'pokemon' },
    ]);
    expect(firstSearchCalls('Pokemon')).toBe(1);
    expect(searchEbayListings.mock.calls.length).toBe(done.meta.queriesTotal);
  });

  it('joins a running crawl when Refresh is pressed instead of starting over', async () => {
    searchEbayListings.mockImplementation(async () => {
      await tick(1);
      return { listings: listings(2), total: 2 };
    });
    await getDeals({ game: 'pokemon' });
    for (let i = 0; i < 5; i += 1) {
      const joined = await getDeals({ game: 'pokemon', refresh: true, fullRescan: i % 2 === 0 });
      expect(joined.meta.refresh).toEqual(
        expect.objectContaining({ requested: true, accepted: false, reason: 'already_running' })
      );
      await tick();
    }
    const [done] = await pollUntilIdle([{ game: 'pokemon' }]);
    expect(firstSearchCalls('Pokemon')).toBe(1);
    expect(searchEbayListings.mock.calls.length).toBe(done.meta.queriesTotal);
  });

  it('caps what opening the page can spend, however many listings eBay has', async () => {
    searchEbayListings.mockImplementation(async () => ({
      listings: listings(200),
      total: 1_000_000,
    }));
    const [done] = await pollUntilIdle([{ game: 'pokemon' }], 4000);
    const limits = DEAL_CRAWL_LIMITS.page_open;
    expect(searchEbayListings.mock.calls.length).toBeLessThanOrEqual(limits.maxBrowseCalls);
    const deepest = Math.max(
      ...searchEbayListings.mock.calls.map(([options]) => (options as SearchOptions).offset)
    );
    expect(deepest).toBeLessThan(limits.maxPagesPerQuery * 200);
    expect(done.meta.crawl).toEqual(
      expect.objectContaining({ trigger: 'page_open', bounded: true, truncated: true })
    );
    expect(done.meta.crawl?.browseCalls).toBeLessThanOrEqual(limits.maxBrowseCalls);
  });

  it('lets an explicit full rescan go deeper, still inside its own budget', async () => {
    searchEbayListings.mockImplementation(async () => ({
      listings: listings(200),
      total: 1_000_000,
    }));
    const started = await getDeals({ game: 'onepiece', refresh: true, fullRescan: true });
    expect(started.meta.refresh).toEqual(expect.objectContaining({ accepted: true }));
    await pollUntilIdle([{ game: 'onepiece' }], 8000);
    const limits = DEAL_CRAWL_LIMITS.user_full;
    expect(searchEbayListings.mock.calls.length).toBeLessThanOrEqual(limits.maxBrowseCalls);
    expect(searchEbayListings.mock.calls.length).toBeGreaterThan(
      DEAL_CRAWL_LIMITS.page_open.maxBrowseCalls
    );
  });

  it('stops on a quota cooldown and reports when eBay can be asked again', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-01T12:00:00Z'));
    let cooldownUntil = 0;
    cooldownRemaining.mockImplementation(async () => Math.max(0, cooldownUntil - Date.now()));
    searchEbayListings.mockImplementation(async (options: SearchOptions) => {
      if (Date.now() < cooldownUntil) return { listings: [], total: null, error: 'rate_limited' };
      // The third search hits the daily quota: eBay says to come back in an hour.
      if (options.priceMin === 50 && options.buyingOptions === 'FIXED_PRICE') {
        cooldownUntil = Date.now() + 3_600_000;
        return { listings: [], total: null, error: 'rate_limited' };
      }
      return { listings: listings(2), total: 2 };
    });

    await getDeals({ game: 'pokemon' });
    await jest.advanceTimersByTimeAsync(60_000);
    const callsAtStop = searchEbayListings.mock.calls.length;
    const stopped = await getDeals({ game: 'pokemon' });
    expect(stopped.meta.scanning).toBe(false);
    expect(stopped.meta.state).toBe('upstream_quota');
    expect(stopped.meta.error).toBe('rate_limited');
    expect(stopped.meta.retryInMs).toBeGreaterThan(3_500_000);
    expect(stopped.meta.stateDetail?.retryAt).toBe('2026-03-01T13:00:00.000Z');
    expect(stopped.meta.queriesDone).toBe(2);

    // Readers polling during the cooldown never spend another Browse call.
    for (let i = 0; i < 30; i += 1) {
      await jest.advanceTimersByTimeAsync(60_000);
      await getDeals({ game: 'pokemon' });
      await getDeals({ game: 'pokemon', refresh: true });
    }
    expect(searchEbayListings.mock.calls.length).toBe(callsAtStop);

    // Once the window has passed, the next reader resumes where the crawl stopped.
    await jest.advanceTimersByTimeAsync(31 * 60_000);
    searchEbayListings.mockClear();
    searchEbayListings.mockImplementation(async () => ({ listings: listings(2), total: 2 }));
    const resumed = await getDeals({ game: 'pokemon' });
    expect(resumed.meta.scanning).toBe(true);
    await jest.advanceTimersByTimeAsync(30_000);
    const done = await getDeals({ game: 'pokemon' });
    expect(done.meta.scanning).toBe(false);
    expect(done.meta.state).toBe('fresh');
    expect(firstSearchCalls('Pokemon')).toBe(0);
    expect(searchEbayListings.mock.calls.length).toBe(done.meta.queriesTotal - 2);
  });

  it('gives up on an unreachable eBay after a few tries and keeps readers from re-trying it', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-01T12:00:00Z'));
    searchEbayListings.mockImplementation(async () => ({
      listings: [],
      total: null,
      error: 'unavailable',
    }));
    await getDeals({ game: 'pokemon' });
    // Three retries eight seconds apart, then the crawl gives up.
    await jest.advanceTimersByTimeAsync(40_000);
    const stopped = await getDeals({ game: 'pokemon' });
    expect(stopped.meta.scanning).toBe(false);
    expect(stopped.meta.state).toBe('upstream_unavailable');
    expect(stopped.meta.crawl?.stopped).toBe('unavailable');
    const calls = searchEbayListings.mock.calls.length;
    expect(calls).toBe(DEAL_CRAWL_LIMITS.page_open.maxUnavailableRetries + 1);
    // Polling straight after does not hammer the upstream.
    for (let i = 0; i < 5; i += 1) {
      await jest.advanceTimersByTimeAsync(5_000);
      await getDeals({ game: 'pokemon' });
    }
    expect(searchEbayListings.mock.calls.length).toBe(calls);

    // A minute after it gave up, the next reader may try eBay again, once.
    await jest.advanceTimersByTimeAsync(60_000);
    searchEbayListings.mockImplementation(async () => ({ listings: listings(2), total: 2 }));
    const retried = await getDeals({ game: 'pokemon' });
    expect(retried.meta.scanning).toBe(true);
    await jest.advanceTimersByTimeAsync(30_000);
    const done = await getDeals({ game: 'pokemon' });
    expect(done.meta.state).toBe('fresh');
  });
});
