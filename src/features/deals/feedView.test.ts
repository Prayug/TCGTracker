import { describe, expect, it } from 'vitest';
import { deriveEmptyView, deriveFeedView, formatAge, formatWait } from './feedView';
import type { EmptyViewInput, FeedViewInput } from './feedView';
import { changedFilterNames } from './hooks/useDeals';
import { DEFAULT_DEAL_FILTERS } from './types';
import type { DealsMeta, FeedCounts } from './types';

const NOW = Date.parse('2026-03-01T12:00:00Z');

function meta(patch: Partial<DealsMeta> = {}): DealsMeta {
  return {
    ebayConfigured: true,
    cached: false,
    fetchedAt: new Date(NOW).toISOString(),
    cacheExpiresAt: null,
    error: null,
    candidateStrategy: 'marketplace',
    listingsScanned: 1200,
    listingsFetched: 1200,
    ebayTotal: null,
    scanning: false,
    state: 'fresh',
    ...patch,
  } as DealsMeta;
}

function view(patch: Partial<FeedViewInput> = {}) {
  return deriveFeedView({
    meta: meta(),
    connection: 'online',
    receivedAt: NOW,
    fromDevice: false,
    nextAttemptAt: null,
    now: NOW,
    ...patch,
  });
}

describe('feed status', () => {
  it('says loading before the first answer, never reconnecting or zero listings', () => {
    const first = view({ meta: null, connection: 'connecting', receivedAt: null });
    expect(first.state).toBe('connecting');
    expect(first.title).toBe('Loading deals');
    expect(first.tone).toBe('neutral');
  });

  it('names reconnecting with the time of the next try and keeps the last deals, with their age', () => {
    const v = view({
      connection: 'reconnecting',
      receivedAt: NOW - 3 * 60_000,
      nextAttemptAt: NOW + 20_000,
    });
    expect(v.state).toBe('reconnecting');
    expect(v.detail).toBe('Trying again in 20s. Showing deals from 3 min ago.');
    expect(v.showingAsOf).toBe(NOW - 3 * 60_000);
  });

  it('a copy restored from this device is never shown as a live scan while the page connects', () => {
    const v = view({
      meta: meta({ state: 'first_scan', scanning: true, listingsScanned: 400 }),
      connection: 'connecting',
      receivedAt: NOW - 3 * 3_600_000,
      fromDevice: true,
    });
    expect(v.state).toBe('connecting');
    expect(v.scanning).toBe(false);
    expect(v.title).toBe('Loading deals');
    expect(v.detail).toBe('Showing deals saved on this device from 3 hours ago.');
    expect(v.showingAsOf).toBe(NOW - 3 * 3_600_000);

    const quota = view({
      meta: meta({
        state: 'upstream_quota',
        stateDetail: {
          retryAt: new Date(NOW - 60_000).toISOString(),
          stalledForMs: null,
          staleReason: null,
        },
      }),
      connection: 'connecting',
      receivedAt: NOW - 3_600_000,
      fromDevice: true,
    });
    expect(quota.state).toBe('connecting');
    expect(quota.title).not.toContain('eBay');
  });

  it('older deals kept while reconnecting after offline are not presented as the current scan', () => {
    const v = view({
      meta: meta({ state: 'revalidating', scanning: true }),
      connection: 'connecting',
      receivedAt: NOW - 20 * 60_000,
      fromDevice: false,
    });
    expect(v).toMatchObject({ state: 'connecting', scanning: false, title: 'Loading deals' });
    expect(v.detail).toBe('Showing deals from 20 min ago.');
  });

  it('tells a server fault and a server asking us to wait apart from an unreachable server', () => {
    const at = { connection: 'reconnecting' as const, nextAttemptAt: NOW + 20_000 };
    const unreachable = view({ ...at, lastErrorStatus: null });
    expect(unreachable).toMatchObject({ state: 'reconnecting', title: 'Cannot reach TCGTracker' });
    // A gateway or tunnel answering for a server it cannot reach is the same as no answer.
    for (const status of [502, 503, 504, 530]) {
      expect(view({ ...at, lastErrorStatus: status }).state).toBe('reconnecting');
    }
    const fault = view({ ...at, lastErrorStatus: 500 });
    expect(fault).toMatchObject({
      state: 'server_error',
      title: 'TCGTracker could not load deals',
    });
    expect(fault.detail).toBe('Trying again in 20s. Showing deals from just now.');
    const busy = view({ ...at, lastErrorStatus: 429 });
    expect(busy).toMatchObject({ state: 'server_error', title: 'TCGTracker asked us to wait' });
    expect(new Set([unreachable.title, fault.title, busy.title]).size).toBe(3);
  });

  it('names offline apart from reconnecting', () => {
    const v = view({ connection: 'offline', receivedAt: NOW - 2 * 3_600_000, fromDevice: true });
    expect(v.state).toBe('offline');
    expect(v.title).toBe('You are offline');
    expect(v.detail).toContain('Showing deals from 2 hours ago.');
  });

  it('reports an eBay quota window with when scanning can resume', () => {
    const v = view({
      meta: meta({
        state: 'upstream_quota',
        cooldownReason: 'quota',
        stateDetail: {
          retryAt: new Date(NOW + 42 * 60_000).toISOString(),
          stalledForMs: null,
          staleReason: null,
        },
      }),
    });
    expect(v.state).toBe('upstream_quota');
    expect(v.title).toBe('eBay search limit reached');
    expect(v.detail).toContain('in 42 min');
    // Counts are written in the device's locale, as everywhere in the app.
    expect(v.detail).toContain(`${(1200).toLocaleString()} listings read so far stay below`);
  });

  it('words a short throttle differently from a spent quota', () => {
    const v = view({
      meta: meta({
        state: 'upstream_quota',
        cooldownReason: 'throttle',
        stateDetail: {
          retryAt: new Date(NOW + 30_000).toISOString(),
          stalledForMs: null,
          staleReason: null,
        },
      }),
    });
    expect(v.title).toBe('eBay asked us to slow down');
  });

  it('shows the last snapshot with its age while a new crawl runs', () => {
    const v = view({
      meta: meta({
        state: 'revalidating',
        scanning: true,
        snapshot: {
          completedAt: new Date(NOW - 5 * 3_600_000).toISOString(),
          ageMs: 5 * 3_600_000,
          servedDeals: 4,
        },
      }),
    });
    expect(v.state).toBe('revalidating');
    expect(v.scanning).toBe(true);
    expect(v.detail).toBe('Showing the last scan, finished 5 hours ago, while this one runs.');
    expect(v.showingAsOf).toBe(NOW - 5 * 3_600_000);
  });

  it('tells the three kinds of stale crawl apart', () => {
    const stale = (staleReason: 'old_snapshot' | 'stalled_crawl' | 'crawl_incomplete') =>
      view({
        meta: meta({
          state: 'stale_crawl',
          stateDetail: { retryAt: null, stalledForMs: 7 * 60_000, staleReason },
          snapshot: {
            completedAt: new Date(NOW - 30 * 3_600_000).toISOString(),
            ageMs: 30 * 3_600_000,
            servedDeals: 0,
          },
        }),
      });
    expect(stale('old_snapshot').title).toBe('Last scan finished 30 hours ago');
    expect(stale('old_snapshot').detail).toContain('may have sold or ended');
    expect(stale('stalled_crawl').detail).toContain('No update for 7 min');
    expect(stale('crawl_incomplete').title).toBe('The last scan did not finish');
  });

  it('reads an answer from an older build that names no state', () => {
    const legacy = (patch: Partial<DealsMeta>) =>
      view({ meta: meta({ state: undefined, ...patch }) }).state;
    expect(legacy({ error: 'rate_limited' })).toBe('upstream_quota');
    expect(legacy({ ebayConfigured: false })).toBe('not_configured');
    expect(legacy({ scanning: true })).toBe('first_scan');
    expect(legacy({})).toBe('fresh');
  });

  it('formats ages and waits in plain words', () => {
    expect(formatAge(20_000)).toBe('just now');
    expect(formatAge(3_600_000)).toBe('1 hour ago');
    expect(formatAge(72 * 3_600_000)).toBe('3 days ago');
    expect(formatWait(500)).toBe('now');
    expect(formatWait(3 * 3_600_000)).toBe('in about 3 hours');
  });
});

const counts = (patch: Partial<FeedCounts>): FeedCounts =>
  ({
    fetched: 500,
    scanned: 500,
    unmatched: 0,
    noMarket: 0,
    rejected: {
      wrong_language: 0,
      proxy_custom: 3,
      lot: 2,
      sealed: 0,
      accessory: 1,
      non_usd_currency: 0,
      wrong_print: 0,
      wrong_set: 0,
      unpriced_grade: 0,
      grade_unclear: 0,
    },
    rejectedTotal: 6,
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
  }) as FeedCounts;

function empty(patch: Partial<EmptyViewInput> = {}) {
  return deriveEmptyView({
    meta: meta(),
    tab: 'best',
    serverDeals: 0,
    tabDeals: 0,
    changedFilters: [],
    defaultBar: { minDiscount: 12, minSavings: 5 },
    ...patch,
  });
}

describe('why the feed is empty', () => {
  it('zero matches: listings were read and none is a tracked card, with no filters active', () => {
    const v = empty({ meta: meta({ emptyReason: 'zero_matches', counts: counts({}) }) });
    expect(v.kind).toBe('zero_matches');
    expect(v.message).toBe(
      'Read 500 listings; none matched a card TCGTracker has a price for. No filters are active.'
    );
    expect(v.action).toBeNull();
  });

  it('all rejected: lists what was ruled out, largest first, and offers Review when it has matches', () => {
    const v = empty({
      meta: meta({ emptyReason: 'all_rejected', counts: counts({ poolReview: 2 }) }),
    });
    expect(v.kind).toBe('all_rejected');
    expect(v.message).toContain(
      'Ruled out: 3 proxies or custom cards, 2 lots or multi-card listings, 1 accessory or empty case.'
    );
    expect(v.message).toContain('2 matches are waiting in Review.');
    expect(v.action).toBe('open_review');
  });

  it('expired listings: says the earlier deals ended and offers a refresh', () => {
    const v = empty({
      meta: meta({ emptyReason: 'all_expired', counts: counts({ expired: 1 }) }),
    });
    expect(v.kind).toBe('all_expired');
    expect(v.message).toBe(
      '1 listing has ended since the last scan. Refresh to look for new ones.'
    );
    expect(v.action).toBe('refresh');
  });

  it('filters the reader changed hide deals: names them and offers a reset', () => {
    const filters = { ...DEFAULT_DEAL_FILTERS, freeShipping: true, set: 'Base' };
    const v = empty({ tabDeals: 4, changedFilters: changedFilterNames(filters, 'best') });
    expect(v.kind).toBe('filters_hide_all');
    expect(v.title).toBe('Your filters hide all 4 listings under market');
    expect(v.message).toBe('Changed: set, free shipping only.');
    expect(v.action).toBe('reset_filters');
  });

  it('no active filters: says so, and that the default deal bar is what hides the listings', () => {
    expect(changedFilterNames(DEFAULT_DEAL_FILTERS, 'best')).toEqual([]);
    expect(changedFilterNames({ ...DEFAULT_DEAL_FILTERS, sort: 'price' }, 'best')).toEqual([]);
    const v = empty({ tabDeals: 1 });
    expect(v.kind).toBe('below_deal_bar');
    expect(v.message).toBe(
      '1 matched listing is priced under market, but by less than 12% or $5. No filters are active.'
    );
    expect(v.action).toBe('show_smaller_discounts');
  });

  it('the deal bar does not count as a changed filter in Review', () => {
    const filters = { ...DEFAULT_DEAL_FILTERS, minDiscount: 0, grade: '10' };
    expect(changedFilterNames(filters, 'best')).toEqual(['minimum discount', 'grade']);
    expect(changedFilterNames(filters, 'review')).toEqual(['grade']);
  });

  it('auction and graded tabs explain their own rule', () => {
    expect(empty({ tab: 'auctions', serverDeals: 3 }).message).toContain(
      'A current bid is not a purchase price.'
    );
    expect(empty({ tab: 'graded', serverDeals: 3 }).message).toContain(
      'A PSA 9 is never priced as a PSA 10.'
    );
    expect(empty({ tab: 'review' }).title).toBe('Nothing to review');
  });

  it('nothing read yet: waits for a running scan, otherwise points at the status', () => {
    const none = meta({ listingsScanned: 0, emptyReason: 'not_scanned_yet' });
    expect(empty({ meta: { ...none, scanning: true } }).kind).toBe('waiting_for_scan');
    expect(empty({ meta: none }).kind).toBe('not_scanned_yet');
    expect(empty({ meta: null }).kind).toBe('no_data');
  });
});

describe('not configured', () => {
  it('does not repeat the status line, and says what still works', () => {
    const view = deriveEmptyView({
      meta: { ebayConfigured: false } as Parameters<typeof deriveEmptyView>[0]['meta'],
      tab: 'best',
      serverDeals: 0,
      tabDeals: 0,
      changedFilters: [],
      defaultBar: { minDiscount: 12, minSavings: 5 },
    });
    expect(view.kind).toBe('not_configured');
    expect(view.title).not.toBe('eBay is not connected');
    expect(view.message).toMatch(/Saved/);
  });
});
