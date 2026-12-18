/**
 * A fault on this server is not eBay being down. The feed used to turn any
 * internal error into an empty "eBay is not responding" answer, which replaced
 * the deals a reader had on screen with zero listings and blamed eBay. The
 * fault now reaches the route (a generic 500), and the page keeps its deals
 * and says it could not load. No eBay call is possible here: the client is
 * mocked and the database refuses every statement.
 */
jest.mock('../../db/database', () => {
  const refuse = (...args: unknown[]) => {
    const callback = args[args.length - 1];
    if (typeof callback === 'function') callback(new Error('SQLITE_IOERR: disk I/O error'));
  };
  return { getDb: () => ({ run: refuse, get: refuse, all: refuse, exec: refuse }) };
});
jest.mock('../ebayBrowseClient', () => ({
  CCG_INDIVIDUAL_CARDS_CATEGORY: '183454',
  EBAY_BROWSE_MAX_OFFSET: 10_000,
  EBAY_BROWSE_PAGE_SIZE: 200,
  getEbayCooldownRemainingMs: jest.fn(async () => 0),
  getEbayCooldownInfo: jest.fn(async () => ({ remainingMs: 0, until: null, reason: null })),
  isEbayBrowseConfigured: jest.fn(() => true),
  searchEbayListings: jest.fn(async () => {
    throw new Error('no eBay call is allowed in this test');
  }),
}));

import { getDeals } from '../ebayDealService';
import { searchEbayListings } from '../ebayBrowseClient';

describe('a fault on this server', () => {
  it('is raised to the route, not served as an empty answer that blames eBay', async () => {
    await expect(getDeals({ game: 'pokemon' })).rejects.toThrow(/SQLITE_IOERR/);
    expect(searchEbayListings).not.toHaveBeenCalled();
  });
});
