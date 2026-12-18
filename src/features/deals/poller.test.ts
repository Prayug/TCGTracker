import { describe, expect, it } from 'vitest';
import {
  POLL_AFTER_OUTAGE_MS,
  POLL_COOLDOWN_FLOOR_MS,
  POLL_WHEN_IDLE_MS,
  POLL_WHILE_SCANNING_MS,
  createDealPoller,
  nextPollDelay,
  parseRetryAfter,
  retryDelay,
} from './poller';
import type { LoadError, PollerState, RefreshKind } from './poller';
import { describeLoadError } from './hooks/useDeals';
import {
  loadDeviceSnapshot,
  saveDeviceSnapshot,
  DEVICE_SNAPSHOT_MAX_AGE_MS,
} from './snapshotCache';
import type { Deal, DealsMeta, DealsResult } from './types';

const START = Date.parse('2026-03-01T12:00:00Z');

function result(meta: Partial<DealsMeta> = {}, deals: Deal[] = []): DealsResult {
  return {
    deals,
    review: [],
    summary: {
      bestDeal: null,
      dealsFound: deals.length,
      medianDiscount: null,
      potentialSavings: 0,
    },
    meta: {
      ebayConfigured: true,
      cached: false,
      fetchedAt: new Date(START).toISOString(),
      cacheExpiresAt: null,
      error: null,
      candidateStrategy: 'marketplace',
      listingsScanned: 10,
      listingsFetched: 10,
      ebayTotal: null,
      scanning: false,
      state: 'fresh',
      ...meta,
    } as DealsMeta,
  };
}

class Failure extends Error {
  constructor(
    public status: number | null,
    public retryAfterMs: number | null = null
  ) {
    super('failed');
  }
}

/** A poller on a fake clock. Each call to the server is answered by hand. */
function harness(options: { initial?: { result: DealsResult; receivedAt: number } } = {}) {
  let now = START;
  let hidden = false;
  let online = true;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const calls: Array<{
    refresh: RefreshKind;
    signal: AbortSignal;
    resolve: (r: DealsResult) => void;
    reject: (e: unknown) => void;
  }> = [];
  const states: PollerState[] = [];

  const poller = createDealPoller({
    load: (refresh, signal) =>
      new Promise<DealsResult>((resolve, reject) => {
        calls.push({ refresh, signal, resolve, reject });
      }),
    describeError: (error): LoadError | null =>
      error instanceof Failure ? { status: error.status, retryAfterMs: error.retryAfterMs } : null,
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    isHidden: () => hidden,
    isOnline: () => online,
    onChange: (state) => states.push(state),
    initial: options.initial ?? null,
  });

  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  };

  return {
    poller,
    calls,
    states,
    timers,
    flush,
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at;
        timers.delete(due[0]);
        due[1].fn();
        await flush();
      }
      now = end;
    },
    async answer(index: number, value: DealsResult | Failure) {
      if (value instanceof Failure) calls[index].reject(value);
      else calls[index].resolve(value);
      await flush();
    },
    setHidden(value: boolean) {
      hidden = value;
      poller.visibilityChanged();
    },
    setOnline(value: boolean) {
      online = value;
      poller.onlineChanged();
    },
    now: () => now,
  };
}

describe('poll timing rules', () => {
  it('polls quickly only while a crawl runs', () => {
    expect(nextPollDelay(result({ scanning: true, state: 'first_scan' }).meta, START)).toBe(
      POLL_WHILE_SCANNING_MS
    );
    expect(nextPollDelay(result().meta, START)).toBe(POLL_WHEN_IDLE_MS);
    expect(nextPollDelay(result({ state: 'upstream_unavailable' }).meta, START)).toBe(
      POLL_AFTER_OUTAGE_MS
    );
  });

  it('waits out an eBay cooldown instead of polling through it', () => {
    const quota = result({
      state: 'upstream_quota',
      scanning: true,
      stateDetail: {
        retryAt: new Date(START + 40 * 60_000).toISOString(),
        stalledForMs: null,
        staleReason: null,
      },
    }).meta;
    expect(nextPollDelay(quota, START)).toBe(40 * 60_000 + 1_000);
    // A window that is about to end still leaves a floor between requests.
    expect(nextPollDelay(quota, START + 40 * 60_000)).toBe(POLL_COOLDOWN_FLOOR_MS);
  });

  it('backs off after failures and honours Retry-After, within limits', () => {
    expect([1, 2, 3, 4].map((n) => retryDelay(n, null))).toEqual([2_000, 4_000, 8_000, 16_000]);
    expect(retryDelay(30, null)).toBe(60_000);
    expect(retryDelay(1, 45_000)).toBe(45_000);
    expect(retryDelay(1, 3 * 3_600_000)).toBe(10 * 60_000);
  });

  it('reads Retry-After as seconds or a date', () => {
    expect(parseRetryAfter('120', START)).toBe(120_000);
    expect(parseRetryAfter(30, START)).toBe(30_000);
    expect(parseRetryAfter('Sun, 01 Mar 2026 12:05:00 GMT', START)).toBe(5 * 60_000);
    expect(parseRetryAfter('soon', START)).toBeNull();
    expect(parseRetryAfter(undefined, START)).toBeNull();
    expect(parseRetryAfter('-5', START)).toBeNull();
  });

  it('describes an HTTP failure with its Retry-After and ignores a cancelled request', () => {
    expect(
      describeLoadError({ response: { status: 429, headers: { 'retry-after': '90' } } }, START)
    ).toEqual({ status: 429, retryAfterMs: 90_000 });
    expect(describeLoadError(new Error('Network Error'), START)).toEqual({
      status: null,
      retryAfterMs: null,
    });
    expect(describeLoadError({ code: 'ERR_CANCELED' }, START)).toBeNull();
  });
});

describe('deal poller', () => {
  it('opening the page asks once, without asking for a crawl', async () => {
    const h = harness();
    h.poller.start();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].refresh).toBe(false);
    expect(h.poller.getState().connection).toBe('connecting');
    await h.answer(0, result());
    expect(h.poller.getState()).toMatchObject({ connection: 'online', loading: false });
    // A settled feed is left alone for minutes, not seconds.
    await h.advance(POLL_WHEN_IDLE_MS - 1);
    expect(h.calls).toHaveLength(1);
    await h.advance(1);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].refresh).toBe(false);
  });

  it('never has two requests in flight: a due poll does not stack on a slow one', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    await h.advance(POLL_WHILE_SCANNING_MS);
    expect(h.calls).toHaveLength(2);
    // The second request hangs; time passing starts nothing new.
    await h.advance(10 * 60_000);
    expect(h.calls).toHaveLength(2);
  });

  it('a failed request reads as reconnecting, keeps the last deals and retries with backoff', async () => {
    const h = harness();
    h.poller.start();
    const good = result({ scanning: true, state: 'first_scan' });
    await h.answer(0, good);
    await h.advance(POLL_WHILE_SCANNING_MS);
    await h.answer(1, new Failure(502));
    expect(h.poller.getState()).toMatchObject({
      connection: 'reconnecting',
      failures: 1,
      nextAttemptAt: h.now() + 2_000,
    });
    expect(h.poller.getState().result).toBe(good);
    await h.advance(2_000);
    await h.answer(2, new Failure(null));
    expect(h.poller.getState().nextAttemptAt).toBe(h.now() + 4_000);
    await h.advance(4_000);
    await h.answer(3, result());
    expect(h.poller.getState()).toMatchObject({ connection: 'online', failures: 0 });
  });

  it('respects Retry-After from our own server before trying again', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, new Failure(429, 90_000));
    expect(h.poller.getState().connection).toBe('reconnecting');
    await h.advance(89_999);
    expect(h.calls).toHaveLength(1);
    await h.advance(1);
    expect(h.calls).toHaveLength(2);
  });

  it('a hidden tab schedules nothing, and one poll runs when it is shown again', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    h.setHidden(true);
    expect(h.timers.size).toBe(0);
    expect(h.poller.getState().pausedHidden).toBe(true);
    await h.advance(60 * 60_000);
    expect(h.calls).toHaveLength(1);
    h.setHidden(false);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].refresh).toBe(false);
    expect(h.poller.getState().pausedHidden).toBe(false);
  });

  it('an answer that arrives while hidden does not schedule the next poll', async () => {
    const h = harness();
    h.poller.start();
    h.setHidden(true);
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    expect(h.timers.size).toBe(0);
    await h.advance(10 * 60_000);
    expect(h.calls).toHaveLength(1);
  });

  it('offline is its own state: nothing is requested until the connection returns', async () => {
    const h = harness();
    h.poller.start();
    const good = result();
    await h.answer(0, good);
    h.setOnline(false);
    expect(h.poller.getState()).toMatchObject({ connection: 'offline', nextAttemptAt: null });
    expect(h.timers.size).toBe(0);
    h.poller.refresh(true);
    await h.advance(60 * 60_000);
    expect(h.calls).toHaveLength(1);
    expect(h.poller.getState().result).toBe(good);
    h.setOnline(true);
    expect(h.calls).toHaveLength(2);
  });

  it('starting offline shows the copy saved on this device and asks nothing', () => {
    const saved = { result: result(), receivedAt: START - 3_600_000 };
    const h = harness({ initial: saved });
    h.setOnline(false);
    h.poller.start();
    expect(h.calls).toHaveLength(0);
    expect(h.poller.getState()).toMatchObject({
      connection: 'offline',
      loading: false,
      receivedAt: START - 3_600_000,
    });
  });

  it('a pressed Refresh replaces a background poll and is the only thing that asks for a crawl', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    await h.advance(POLL_WHILE_SCANNING_MS);
    h.poller.refresh('full');
    expect(h.calls[1].signal.aborted).toBe(true);
    expect(h.calls.map((c) => c.refresh)).toEqual([false, false, 'full']);
    expect(h.poller.getState().loading).toBe(true);
    // The replaced request's late answer is ignored.
    await h.answer(1, result({ listingsScanned: 999 }));
    expect(h.poller.getState().result?.meta.listingsScanned).toBe(10);
  });

  it('stops for good: no timers and no requests after the page closes', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    h.poller.stop();
    expect(h.timers.size).toBe(0);
    await h.advance(60 * 60_000);
    h.poller.refresh(true);
    expect(h.calls).toHaveLength(1);
  });
});

describe('no reconnect storm', () => {
  it('a pressed Refresh waits out a Retry-After from our own server', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, new Failure(429, 120_000));
    expect(h.poller.getState().holdUntil).toBe(START + 120_000);
    h.poller.refresh(true);
    h.poller.refresh('full');
    h.poller.reload();
    expect(h.calls).toHaveLength(1);
    await h.advance(120_000);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].refresh).toBe(false);
    await h.answer(1, result());
    expect(h.poller.getState().holdUntil).toBeNull();
    h.poller.refresh(true);
    expect(h.calls).toHaveLength(3);
  });

  it('a server fault without Retry-After lets a pressed Refresh try at once', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, new Failure(500));
    expect(h.poller.getState().holdUntil).toBeNull();
    h.poller.refresh(true);
    expect(h.calls).toHaveLength(2);
  });

  it('switching tabs does not jump a Retry-After from our own server', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, new Failure(429, 120_000));
    await h.advance(5_000);
    h.setHidden(true);
    h.setHidden(false);
    expect(h.calls).toHaveLength(1);
    expect(h.poller.getState().nextAttemptAt).toBe(START + 120_000);
    await h.advance(114_999);
    expect(h.calls).toHaveLength(1);
    await h.advance(1);
    expect(h.calls).toHaveLength(2);
  });

  it('twenty quick tab switches during an outage add no request before the backoff ends', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result());
    await h.advance(POLL_WHEN_IDLE_MS);
    await h.answer(1, new Failure(null));
    // Backing off: the next try is 2 s away.
    for (let i = 0; i < 20; i += 1) {
      h.setHidden(true);
      h.setHidden(false);
    }
    expect(h.calls).toHaveLength(2);
    await h.advance(2_000);
    expect(h.calls).toHaveLength(3);
  });

  it('an eBay quota window is not polled through by showing the tab again', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(
      0,
      result({
        state: 'upstream_quota',
        cooldownReason: 'quota',
        stateDetail: {
          retryAt: new Date(START + 2 * 3_600_000).toISOString(),
          stalledForMs: null,
          staleReason: null,
        },
      })
    );
    await h.advance(10 * 60_000);
    h.setHidden(true);
    await h.advance(10 * 60_000);
    h.setHidden(false);
    expect(h.calls).toHaveLength(1);
    await h.advance(2 * 3_600_000);
    expect(h.calls).toHaveLength(2);
  });

  it('a poll that came due while the tab was hidden still runs as soon as it is shown', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    h.setHidden(true);
    await h.advance(POLL_WHILE_SCANNING_MS + 1);
    h.setHidden(false);
    expect(h.calls).toHaveLength(2);
  });

  it('coming back online with older deals on screen reads as connecting until the server answers', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, result({ scanning: true, state: 'first_scan' }));
    h.setOnline(false);
    h.setOnline(true);
    expect(h.calls).toHaveLength(2);
    expect(h.poller.getState().connection).toBe('connecting');
    await h.answer(1, result());
    expect(h.poller.getState().connection).toBe('online');
  });

  it('remembers whether the server answered with an error or could not be reached', async () => {
    const h = harness();
    h.poller.start();
    await h.answer(0, new Failure(500));
    expect(h.poller.getState()).toMatchObject({ connection: 'reconnecting', lastErrorStatus: 500 });
    await h.advance(2_000);
    await h.answer(1, new Failure(null));
    expect(h.poller.getState().lastErrorStatus).toBeNull();
    await h.advance(4_000);
    await h.answer(2, result());
    expect(h.poller.getState()).toMatchObject({ connection: 'online', lastErrorStatus: null });
  });
});

describe('snapshot kept on this device', () => {
  function store() {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      map,
    };
  }
  const deal = { listingId: 'v1|1|0', listingTitle: 'Charizard 4/102' } as Deal;

  it('restores the last feed with the time it was received, per game and card watch', () => {
    const s = store();
    saveDeviceSnapshot('pokemon', undefined, result({}, [deal]), START, s);
    expect(loadDeviceSnapshot('pokemon', undefined, START + 60_000, s)).toMatchObject({
      receivedAt: START,
      result: { deals: [{ listingId: 'v1|1|0' }] },
    });
    expect(loadDeviceSnapshot('onepiece', undefined, START, s)).toBeNull();
    expect(loadDeviceSnapshot('pokemon', 'base1-4', START, s)).toBeNull();
  });

  it('does not keep an empty feed, an old one, or a damaged one', () => {
    const s = store();
    saveDeviceSnapshot('pokemon', undefined, result(), START, s);
    expect(s.map.size).toBe(0);
    saveDeviceSnapshot('pokemon', undefined, result({}, [deal]), START, s);
    expect(
      loadDeviceSnapshot('pokemon', undefined, START + DEVICE_SNAPSHOT_MAX_AGE_MS + 1, s)
    ).toBeNull();
    expect(s.map.size).toBe(0);
    s.map.set('tcg.deals.last.v1:pokemon:*', '{not json');
    expect(loadDeviceSnapshot('pokemon', undefined, START, s)).toBeNull();
  });
});
