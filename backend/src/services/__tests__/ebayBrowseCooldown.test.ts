/**
 * Retry-After and cooldown handling in the eBay Browse client, with a fake
 * clock and a mocked `fetch`. No request leaves the process.
 */
const dbRun = jest.fn(async (_sql?: string, _params?: unknown[]) => ({ changes: 0, lastID: 0 }));
const dbGet = jest.fn(async (): Promise<unknown> => undefined);

jest.mock('../../db/promisified', () => ({
  dbRun: (sql: string, params?: unknown[]) => dbRun(sql, params),
  dbGet: () => dbGet(),
  dbAll: jest.fn(async () => []),
}));
jest.mock('../../config/env', () => {
  const actual = jest.requireActual('../../config/env');
  return {
    ...actual,
    env: {
      ...actual.env,
      ebay: {
        ...actual.env.ebay,
        clientId: 'synthetic-id',
        clientSecret: 'synthetic-secret',
        sandbox: true,
      },
    },
  };
});

import {
  __resetEbayBrowseClientForTests,
  getEbayCooldownInfo,
  getEbayCooldownRemainingMs,
  searchEbayListings,
  toListingSummary,
} from '../ebayBrowseClient';

const START = new Date('2026-03-01T12:00:00Z').getTime();
const fetchMock = jest.fn();
const realFetch = global.fetch;

const token = () =>
  new Response(JSON.stringify({ access_token: 'synthetic-token', expires_in: 7200 }), {
    status: 200,
  });
const tooMany = (headers: Record<string, string> = {}, body = '') =>
  new Response(body, { status: 429, headers });
const page = () =>
  new Response(
    JSON.stringify({
      total: 1,
      itemSummaries: [
        {
          itemId: 'v1|1|0',
          title: 'Synthetic listing 1/100',
          itemWebUrl: 'https://www.ebay.com/itm/1',
          price: { value: '12.50', currency: 'USD' },
          shippingOptions: [
            { shippingCostType: 'FIXED', shippingCost: { value: '4.50', currency: 'USD' } },
          ],
          buyingOptions: ['FIXED_PRICE'],
        },
      ],
    }),
    { status: 200 }
  );

const searchCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes('/item_summary/search')).length;

async function search() {
  const pending = searchEbayListings({ query: 'Pokemon' });
  // The client spaces its own calls a second apart.
  await jest.advanceTimersByTimeAsync(1_500);
  return pending;
}

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  __resetEbayBrowseClientForTests();
  fetchMock.mockReset();
  dbRun.mockClear();
  dbGet.mockReset();
  dbGet.mockResolvedValue(undefined);
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  jest.useRealTimers();
  global.fetch = realFetch;
});

describe('eBay Browse cooldown', () => {
  it('waits out Retry-After seconds without spending another call', async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(tooMany({ 'retry-after': '120' }));
    expect((await search()).error).toBe('rate_limited');
    expect(searchCalls()).toBe(1);

    const info = await getEbayCooldownInfo();
    // Retry-After plus the 15 second margin the client adds.
    expect(info.remainingMs).toBeGreaterThanOrEqual(120_000);
    expect(info.remainingMs).toBeLessThanOrEqual(137_000);
    expect(info.reason).toBe('throttle');
    expect(info.until).toBe(Date.now() + info.remainingMs);

    // Inside the window every search is refused locally.
    for (let i = 0; i < 5; i += 1) {
      await jest.advanceTimersByTimeAsync(20_000);
      expect((await search()).error).toBe('rate_limited');
    }
    expect(searchCalls()).toBe(1);

    // Past it, the next search goes out.
    await jest.advanceTimersByTimeAsync(60_000);
    fetchMock.mockResolvedValueOnce(page());
    const result = await search();
    expect(result.error).toBeUndefined();
    expect(result.listings).toHaveLength(1);
    expect(searchCalls()).toBe(2);
  });

  it('does not report the spacing between its own calls as a cooldown', async () => {
    fetchMock.mockResolvedValueOnce(token()).mockResolvedValueOnce(page());
    const pending = searchEbayListings({ query: 'Pokemon' });
    await jest.advanceTimersByTimeAsync(10);
    await pending;
    expect(await getEbayCooldownRemainingMs()).toBeGreaterThan(0);
    expect(await getEbayCooldownInfo()).toEqual({ remainingMs: 0, until: null, reason: null });
  });

  it('treats the daily quota error as a quota window', async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(
        tooMany({}, JSON.stringify({ errors: [{ errorId: 2001, message: 'Too many requests' }] }))
      );
    await search();
    const info = await getEbayCooldownInfo();
    expect(info.reason).toBe('quota');
    expect(info.remainingMs).toBeGreaterThan(59 * 60_000);
    expect(info.remainingMs).toBeLessThanOrEqual(60 * 60_000);
  });

  it('honours a Retry-After of several hours instead of retrying after one', async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(tooMany({ 'retry-after': String(6 * 3600) }));
    await search();
    const info = await getEbayCooldownInfo();
    expect(info.reason).toBe('quota');
    expect(info.remainingMs).toBeGreaterThanOrEqual(6 * 3_600_000);
    await jest.advanceTimersByTimeAsync(2 * 3_600_000);
    expect((await search()).error).toBe('rate_limited');
    expect(searchCalls()).toBe(1);
  });

  it('reads Retry-After given as a date', async () => {
    const when = new Date(START + 5 * 60_000).toUTCString();
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(tooMany({ 'retry-after': when }));
    await search();
    const info = await getEbayCooldownInfo();
    expect(info.remainingMs).toBeGreaterThan(4 * 60_000);
    expect(info.remainingMs).toBeLessThan(6 * 60_000);
  });

  it('stores the cooldown and still honours it after a restart', async () => {
    fetchMock
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(tooMany({ 'retry-after': '1800' }));
    await search();
    const write = dbRun.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO ebay_api_cooldown')
    );
    expect(write).toBeDefined();
    const until = (write![1] as number[])[0];
    expect(until).toBeGreaterThan(Date.now() + 29 * 60_000);

    // A new process: nothing in memory, the stored row is all there is.
    __resetEbayBrowseClientForTests();
    fetchMock.mockReset();
    dbGet.mockResolvedValue({ cooldown_until: until });
    expect((await search()).error).toBe('rate_limited');
    expect(fetchMock).not.toHaveBeenCalled();
    const info = await getEbayCooldownInfo();
    expect(info.until).toBe(until);
    expect(info.reason).toBe('quota');
  });
});

describe('listing summary shipping', () => {
  const base = {
    itemId: 'v1|9|0',
    title: 'Synthetic card 9/100',
    price: { value: '20.00', currency: 'USD' },
    buyingOptions: ['FIXED_PRICE'],
  };

  it('knows free and priced shipping', () => {
    const free = toListingSummary({ ...base, shippingOptions: [{ shippingCostType: 'FREE' }] })!;
    expect([free.shipping, free.shippingKnown]).toEqual([0, true]);
    const priced = toListingSummary({
      ...base,
      shippingOptions: [
        { shippingCostType: 'FIXED', shippingCost: { value: '4.99', currency: 'USD' } },
      ],
    })!;
    expect([priced.shipping, priced.shippingKnown]).toEqual([4.99, true]);
  });

  it('marks shipping unknown when eBay does not state a cost', () => {
    const none = toListingSummary(base)!;
    expect([none.shipping, none.shippingKnown]).toEqual([0, false]);
    const calculated = toListingSummary({
      ...base,
      shippingOptions: [{ shippingCostType: 'CALCULATED' }],
    })!;
    expect(calculated.shippingKnown).toBe(false);
  });

  it('does not add a shipping cost quoted in another currency', () => {
    const mixed = toListingSummary({
      ...base,
      shippingOptions: [
        { shippingCostType: 'FIXED', shippingCost: { value: '3.00', currency: 'GBP' } },
      ],
    })!;
    expect([mixed.shipping, mixed.shippingKnown]).toEqual([0, false]);
  });

  it('keeps the listing currency so a non-dollar price is never read as dollars', () => {
    const pounds = toListingSummary({ ...base, price: { value: '20.00', currency: 'GBP' } })!;
    expect(pounds.currency).toBe('GBP');
  });
});
