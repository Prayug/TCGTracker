import {
  DEAL_CRAWL_LIMITS,
  autoRevalidateDue,
  beginCrawlRun,
  noteBrowseCall,
  pageOpenCallsLeft,
  pageOpenCrawlAllowed,
  rateLimitDecision,
  refreshDecision,
  resetCrawlPolicyForTests,
  resumeAllowed,
  setDealCrawlTimingsForTests,
  unavailableDecision,
} from '../deals/crawlPolicy';
import { emptyTally } from '../deals/crawlTally';
import {
  activeServerFilters,
  countsFromTally,
  deriveEmptyReason,
  deriveFeedState,
  type FeedCounts,
  type FeedStateInput,
} from '../deals/feedState';
import {
  applySighting,
  dedupeListings,
  legacyItemId,
  type IdentityFields,
} from '../deals/listingIdentity';
import { classifyListingKind } from '../deals/listingKind';

const NOW = Date.parse('2026-03-01T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;

beforeEach(() => {
  resetCrawlPolicyForTests();
  setDealCrawlTimingsForTests(null);
});

describe('crawl policy', () => {
  const limits = DEAL_CRAWL_LIMITS.page_open;

  it('gives every trigger a finite budget, smallest for opening the page', () => {
    for (const trigger of ['page_open', 'user_refresh', 'user_full'] as const) {
      const l = DEAL_CRAWL_LIMITS[trigger];
      expect(Number.isFinite(l.maxBrowseCalls) && l.maxBrowseCalls > 0).toBe(true);
      expect(Number.isFinite(l.maxPagesPerQuery) && l.maxPagesPerQuery > 0).toBe(true);
    }
    expect(limits.maxBrowseCalls).toBeLessThan(DEAL_CRAWL_LIMITS.user_refresh.maxBrowseCalls);
    expect(DEAL_CRAWL_LIMITS.user_refresh.maxBrowseCalls).toBeLessThan(
      DEAL_CRAWL_LIMITS.user_full.maxBrowseCalls
    );
  });

  it('sits out a short throttle and stops on a quota window', () => {
    expect(rateLimitDecision({ cooldownMs: 20_000, waitsSoFar: 0, limits })).toEqual({
      action: 'wait',
      waitMs: 20_750,
    });
    expect(rateLimitDecision({ cooldownMs: 0, waitsSoFar: 0, limits })).toEqual({
      action: 'wait',
      waitMs: 1_000,
    });
    expect(rateLimitDecision({ cooldownMs: HOUR, waitsSoFar: 0, limits })).toEqual({
      action: 'stop',
    });
    expect(
      rateLimitDecision({ cooldownMs: 5_000, waitsSoFar: limits.maxRateLimitWaits, limits })
    ).toEqual({ action: 'stop' });
  });

  it('retries an outage a few times, then stops', () => {
    expect(unavailableDecision({ failures: 1, limits }).action).toBe('wait');
    expect(unavailableDecision({ failures: limits.maxUnavailableRetries, limits }).action).toBe(
      'wait'
    );
    expect(unavailableDecision({ failures: limits.maxUnavailableRetries + 1, limits })).toEqual({
      action: 'stop',
    });
  });

  it('never resumes inside a cooldown, and waits a minute after an outage', () => {
    expect(
      resumeAllowed({ error: 'rate_limited', stoppedAt: NOW, cooldownMs: 10, now: NOW + HOUR })
    ).toBe(false);
    expect(
      resumeAllowed({ error: 'rate_limited', stoppedAt: NOW, cooldownMs: 0, now: NOW + 1 })
    ).toBe(true);
    expect(
      resumeAllowed({ error: 'unavailable', stoppedAt: NOW, cooldownMs: 0, now: NOW + 59_000 })
    ).toBe(false);
    expect(
      resumeAllowed({ error: 'unavailable', stoppedAt: NOW, cooldownMs: 0, now: NOW + 60_000 })
    ).toBe(true);
  });

  it('joins a running crawl, refuses during a cooldown and so soon after a crawl', () => {
    const base = { active: false, cooldownMs: 0, lastFinishedAt: null, now: NOW, full: false };
    expect(refreshDecision(base)).toEqual({
      requested: true,
      accepted: true,
      reason: null,
      nextAllowedAt: null,
    });
    expect(refreshDecision({ ...base, active: true }).reason).toBe('already_running');
    expect(refreshDecision({ ...base, cooldownMs: 90_000 })).toEqual({
      requested: true,
      accepted: false,
      reason: 'cooldown',
      nextAllowedAt: NOW + 90_000,
    });
    expect(refreshDecision({ ...base, lastFinishedAt: NOW - 30_000 })).toEqual({
      requested: true,
      accepted: false,
      reason: 'too_soon',
      nextAllowedAt: NOW + 30_000,
    });
    expect(refreshDecision({ ...base, lastFinishedAt: NOW - 61_000 }).accepted).toBe(true);
    // A full rescan has a longer floor than a quick refresh.
    expect(refreshDecision({ ...base, full: true, lastFinishedAt: NOW - 5 * MIN }).reason).toBe(
      'too_soon'
    );
  });

  it('caps what page opens can spend in a day, and resets the next day', () => {
    setDealCrawlTimingsForTests({ pageOpenDailyCallBudget: 100 });
    beginCrawlRun('pokemon|*|all', 'page_open', NOW);
    expect(pageOpenCrawlAllowed({ cooldownMs: 0, now: NOW })).toBe(true);
    for (let i = 0; i < 30; i += 1) noteBrowseCall('pokemon|*|all', NOW);
    expect(pageOpenCallsLeft(NOW)).toBe(70);
    // Fewer calls left than one page-open crawl may need: none is started.
    expect(pageOpenCrawlAllowed({ cooldownMs: 0, now: NOW })).toBe(false);
    expect(pageOpenCrawlAllowed({ cooldownMs: 0, now: NOW + 24 * HOUR })).toBe(true);
    expect(pageOpenCrawlAllowed({ cooldownMs: 1, now: NOW + 24 * HOUR })).toBe(false);
  });

  it('does not count an explicit refresh against the page-open allowance', () => {
    beginCrawlRun('pokemon|*|all', 'user_full', NOW);
    const before = pageOpenCallsLeft(NOW);
    for (let i = 0; i < 50; i += 1) noteBrowseCall('pokemon|*|all', NOW);
    expect(pageOpenCallsLeft(NOW)).toBe(before);
  });

  it('tops up a finished crawl only once it is old enough', () => {
    expect(autoRevalidateDue({ finishedAt: NOW - 19 * MIN, cooldownMs: 0, now: NOW })).toBe(false);
    expect(autoRevalidateDue({ finishedAt: NOW - 21 * MIN, cooldownMs: 0, now: NOW })).toBe(true);
    expect(autoRevalidateDue({ finishedAt: NOW - 21 * MIN, cooldownMs: 5_000, now: NOW })).toBe(
      false
    );
  });
});

describe('feed state', () => {
  const base: FeedStateInput = {
    configured: true,
    scanning: false,
    crawlDone: true,
    error: null,
    cooldownMs: 0,
    updatedAt: NOW - MIN,
    lastSuccessAt: NOW - MIN,
    hasEarlierResults: false,
    stopped: null,
    now: NOW,
  };
  const state = (patch: Partial<FeedStateInput>) => deriveFeedState({ ...base, ...patch });

  it('names each state a reader can be in', () => {
    expect(state({ configured: false }).state).toBe('not_configured');
    expect(state({}).state).toBe('fresh');
    expect(state({ scanning: true, crawlDone: false, updatedAt: NOW }).state).toBe('first_scan');
    expect(
      state({ scanning: true, crawlDone: false, updatedAt: NOW, hasEarlierResults: true }).state
    ).toBe('revalidating');
    expect(state({ crawlDone: false, error: 'unavailable', stopped: 'unavailable' }).state).toBe(
      'upstream_unavailable'
    );
  });

  it('reports a quota window with the time eBay can be asked again', () => {
    const quota = state({ crawlDone: false, error: 'rate_limited', cooldownMs: 42 * MIN });
    expect(quota.state).toBe('upstream_quota');
    expect(quota.detail.retryAt).toBe(new Date(NOW + 42 * MIN).toISOString());
    // A finished, recent crawl is still fresh even if eBay is cooling down for the next one.
    expect(state({ cooldownMs: 42 * MIN }).state).toBe('fresh');
  });

  it('calls a crawl stale when it is old, stalled or unfinished', () => {
    const old = state({ lastSuccessAt: NOW - 7 * HOUR });
    expect([old.state, old.detail.staleReason]).toEqual(['stale_crawl', 'old_snapshot']);
    const stalled = state({ scanning: true, crawlDone: false, updatedAt: NOW - 4 * MIN });
    expect([stalled.state, stalled.detail.staleReason]).toEqual(['stale_crawl', 'stalled_crawl']);
    expect(stalled.detail.stalledForMs).toBe(4 * MIN);
    const unfinished = state({ crawlDone: false });
    expect([unfinished.state, unfinished.detail.staleReason]).toEqual([
      'stale_crawl',
      'crawl_incomplete',
    ]);
    expect(state({ lastSuccessAt: null }).state).toBe('stale_crawl');
  });

  const counts = (patch: Partial<FeedCounts>): FeedCounts => ({
    fetched: 0,
    scanned: 0,
    ...countsFromTally(emptyTally()),
    poolDeals: 0,
    poolReview: 0,
    eligible: 0,
    deals: 0,
    review: 0,
    duplicates: 0,
    expired: 0,
    hiddenByFilters: 0,
    dismissed: 0,
    ...patch,
  });

  it('says why a feed is empty', () => {
    const why = (patch: Partial<FeedCounts>) => deriveEmptyReason({ counts: counts(patch) });
    expect(why({ deals: 3 })).toBeNull();
    expect(why({})).toBe('not_scanned_yet');
    expect(why({ scanned: 500, unmatched: 500 })).toBe('zero_matches');
    expect(why({ scanned: 500, rejectedTotal: 12 })).toBe('all_rejected');
    expect(why({ scanned: 500, poolReview: 2 })).toBe('all_rejected');
    expect(why({ scanned: 500, noMarket: 4 })).toBe('all_rejected');
    expect(why({ scanned: 500, poolDeals: 9 })).toBe('none_under_market');
    expect(why({ scanned: 500, poolDeals: 9, eligible: 4, hiddenByFilters: 4 })).toBe(
      'filters_hide_all'
    );
    expect(why({ scanned: 500, poolDeals: 9, eligible: 4, dismissed: 4 })).toBe('all_dismissed');
    expect(why({ scanned: 500, expired: 3 })).toBe('all_expired');
    expect(why({ expired: 3 })).toBe('all_expired');
  });

  it('lists only the filters a reader set', () => {
    expect(activeServerFilters({})).toEqual([]);
    expect(
      activeServerFilters({
        condition: 'all',
        listingType: 'all',
        minDiscount: 0,
        minSavings: 0,
        minMarketValue: 0,
        freeShipping: false,
      })
    ).toEqual([]);
    expect(
      activeServerFilters({
        condition: 'graded',
        minDiscount: 30,
        set: 'Evolving Skies',
        maxPrice: 50,
      })
    ).toEqual(['condition', 'minDiscount', 'set', 'maxPrice']);
  });
});

describe('listing identity', () => {
  const row = (patch: Partial<IdentityFields>): IdentityFields => ({
    listingId: 'v1|100|0',
    sellerUsername: 'reef_cards',
    listingTitle: 'Umbreon VMAX 215/203 Evolving Skies',
    listingImage: 'https://i.ebayimg.com/images/g/abc/s-l500.jpg',
    listingPrice: 400,
    cardId: 'umbreon-es',
    gradeLabel: 'Raw',
    listingCreatedAt: new Date(NOW - 5 * HOUR).toISOString(),
    endDate: new Date(NOW + 24 * HOUR).toISOString(),
    dealScore: 50,
    ...patch,
  });

  it('reads the item id out of an eBay listing id', () => {
    expect(legacyItemId('v1|1234567890|0')).toBe('1234567890');
    expect(legacyItemId('v1|1234567890|555')).toBe('1234567890');
    expect(legacyItemId('plain-id')).toBe('plain-id');
  });

  it('keeps one row for a listing returned once per variation', () => {
    const { kept, dropped } = dedupeListings(
      [row({ listingId: 'v1|100|0' }), row({ listingId: 'v1|100|7', dealScore: 60 })],
      NOW
    );
    expect(kept).toHaveLength(1);
    expect(dropped).toEqual([
      expect.objectContaining({ reason: 'same_listing', keptListingId: kept[0].listingId }),
    ]);
  });

  it("folds a seller's second live listing of the same item into one", () => {
    const { kept, dropped } = dedupeListings(
      [
        row({ listingId: 'v1|100|0' }),
        row({ listingId: 'v1|200|0', listingCreatedAt: new Date(NOW - 5 * HOUR).toISOString() }),
      ],
      NOW
    );
    expect(kept).toHaveLength(1);
    expect(dropped[0].reason).toBe('same_item');
    expect(kept[0].relist).toBeUndefined();
  });

  it('recognises a relist: same seller, title and photo under a newer listing id', () => {
    const { kept, dropped } = dedupeListings(
      [
        row({ listingId: 'v1|100|0', endDate: new Date(NOW - HOUR).toISOString() }),
        row({ listingId: 'v1|300|0', listingCreatedAt: new Date(NOW - 30 * MIN).toISOString() }),
      ],
      NOW
    );
    expect(kept.map((r) => r.listingId)).toEqual(['v1|300|0']);
    expect(dropped).toEqual([
      { listingId: 'v1|100|0', keptListingId: 'v1|300|0', reason: 'relist' },
    ]);
    expect(kept[0].relist).toEqual({
      previousListingIds: ['v1|100|0'],
      basis: 'same_seller_title_image',
    });
  });

  it('does not merge different sellers, grades or anonymous listings', () => {
    const rows = [
      row({ listingId: 'v1|1|0' }),
      row({ listingId: 'v1|2|0', sellerUsername: 'harbor_tcg' }),
      row({ listingId: 'v1|3|0', gradeLabel: 'PSA 10' }),
      row({ listingId: 'v1|4|0', sellerUsername: null }),
      row({ listingId: 'v1|5|0', sellerUsername: null }),
    ];
    expect(dedupeListings(rows, NOW).kept).toHaveLength(5);
  });

  it('counts a relist when a known item comes back under a new listing id', () => {
    const first = applySighting(null, { fingerprint: 'f', listingId: 'v1|100|0', seenAt: NOW });
    expect(first.relistCount).toBe(0);
    const again = applySighting(first, {
      fingerprint: 'f',
      listingId: 'v1|100|3',
      seenAt: NOW + 1,
    });
    expect(again.relistCount).toBe(0);
    const relisted = applySighting(again, {
      fingerprint: 'f',
      listingId: 'v1|900|0',
      seenAt: NOW + 2,
    });
    expect(relisted).toEqual(
      expect.objectContaining({ relistCount: 1, firstListingId: 'v1|100|0', listingId: 'v1|900|0' })
    );
  });
});

describe('listing kind', () => {
  const kind = (title: string, description = '') => classifyListingKind(title, description);

  it('excludes proxies, lots, sealed product and accessories by title', () => {
    expect(kind('Umbreon VMAX 215/203 proxy card').exclusion).toBe('proxy_custom');
    expect(kind('Custom Charizard 4/102 holo').exclusion).toBe('proxy_custom');
    expect(kind('Pokemon card lot 50 cards holo rares').exclusion).toBe('lot');
    expect(kind('x4 Pikachu 58/102 Base Set').exclusion).toBe('lot');
    expect(kind('Evolving Skies booster box factory sealed').exclusion).toBe('sealed');
    expect(kind('Umbreon VMAX playmat 215/203').exclusion).toBe('accessory');
    expect(kind('PSA 10 Umbreon VMAX label only no card').exclusion).toBe('accessory');
  });

  it('keeps real singles whose titles use words that look like exclusions', () => {
    for (const title of [
      'Umbreon VMAX 215/203 Evolving Skies Full Art Card NM',
      'Charizard ex 199/165 Scarlet & Violet 151 Card',
      'Gol D Roger OP09-118 SP Wanted Poster Carrying On His Will',
      'Umbreon VMAX 215/203 Evolving Skies NM ships in toploader',
      'Mewtwo X 12/108 Evolutions holo',
      'PSA Authentic Altered Charizard 4/102 Base Set',
    ]) {
      expect({ title, exclusion: kind(title).exclusion }).toEqual({ title, exclusion: null });
    }
  });

  it('flags a description that mentions a lot or a proxy without excluding on it', () => {
    const flagged = kind(
      'Charizard 4/102 Base Set',
      'One of several cards, see my other lot listings. Not a proxy.'
    );
    expect(flagged.exclusion).toBeNull();
    expect(flagged.descriptionFlags.length).toBeGreaterThan(0);
  });

  it('reports a single copy as quantity one', () => {
    expect(kind('Charizard 4/102 Base Set').quantity).toBe(1);
  });
});
