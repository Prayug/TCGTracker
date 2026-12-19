/**
 * Bounds for the shared eBay deal crawl.
 *
 * A crawl is started by one of three triggers, and each has a fixed budget of
 * Browse calls and pages per search. Opening the Deals page can therefore never
 * walk the whole marketplace, a Refresh joins a crawl that is already running,
 * and a quota or outage stops the crawl instead of retrying for hours.
 *
 * Everything here is pure or keyed bookkeeping with the clock passed in, so the
 * rules are testable without timers.
 */

export type CrawlTrigger = 'page_open' | 'user_refresh' | 'user_full';

export interface CrawlLimits {
  /** Browse calls one crawl may spend, across pauses and resumes. */
  maxBrowseCalls: number;
  /** Pages (200 listings each) read from a single search. */
  maxPagesPerQuery: number;
  /** Short throttles the crawl will sit out before it stops. */
  maxRateLimitWaits: number;
  /** A cooldown longer than this is a quota window: stop, do not wait in-process. */
  maxRateLimitWaitMs: number;
  maxUnavailableRetries: number;
  unavailableRetryWaitMs: number;
}

export const DEAL_CRAWL_LIMITS: Record<CrawlTrigger, CrawlLimits> = {
  page_open: {
    maxBrowseCalls: 80,
    maxPagesPerQuery: 2,
    maxRateLimitWaits: 3,
    maxRateLimitWaitMs: 30_000,
    maxUnavailableRetries: 3,
    unavailableRetryWaitMs: 8_000,
  },
  user_refresh: {
    maxBrowseCalls: 120,
    maxPagesPerQuery: 3,
    maxRateLimitWaits: 3,
    maxRateLimitWaitMs: 30_000,
    maxUnavailableRetries: 3,
    unavailableRetryWaitMs: 8_000,
  },
  user_full: {
    maxBrowseCalls: 400,
    maxPagesPerQuery: 10,
    maxRateLimitWaits: 4,
    maxRateLimitWaitMs: 45_000,
    maxUnavailableRetries: 3,
    unavailableRetryWaitMs: 8_000,
  },
};

export interface CrawlTimings {
  /** A finished crawl older than this is topped up when a reader opens the page. */
  autoRevalidateAfterMs: number;
  /** Refresh pressed sooner than this after a crawl finished is not a new crawl. */
  minRefreshIntervalMs: number;
  minFullRescanIntervalMs: number;
  /** After an outage stop, readers do not re-try the upstream before this. */
  unavailableResumeAfterMs: number;
  /** Browse calls per UTC day that page opens (not explicit refreshes) may spend. */
  pageOpenDailyCallBudget: number;
  /** The last successful crawl is called stale once it is older than this. */
  staleSnapshotAfterMs: number;
  /** A running crawl with no progress for this long is reported as stalled. */
  stalledAfterMs: number;
}

const DEFAULT_TIMINGS: CrawlTimings = {
  autoRevalidateAfterMs: 20 * 60_000,
  minRefreshIntervalMs: 60_000,
  minFullRescanIntervalMs: 15 * 60_000,
  unavailableResumeAfterMs: 60_000,
  pageOpenDailyCallBudget: 1_500,
  staleSnapshotAfterMs: 6 * 60 * 60_000,
  stalledAfterMs: 3 * 60_000,
};

let timings: CrawlTimings = { ...DEFAULT_TIMINGS };

export function dealCrawlTimings(): CrawlTimings {
  return timings;
}

/** Tests shorten the refresh floor; production never calls this. */
export function setDealCrawlTimingsForTests(overrides: Partial<CrawlTimings> | null): void {
  timings = overrides ? { ...DEFAULT_TIMINGS, ...overrides } : { ...DEFAULT_TIMINGS };
}

export type CrawlStopReason = 'quota' | 'unavailable';

export interface RefreshOutcome {
  requested: boolean;
  accepted: boolean;
  reason: 'already_running' | 'cooldown' | 'too_soon' | null;
  /** Epoch ms when a refresh will be accepted again, when known. */
  nextAllowedAt: number | null;
}

export const NO_REFRESH: RefreshOutcome = {
  requested: false,
  accepted: false,
  reason: null,
  nextAllowedAt: null,
};

export interface CrawlRunInfo {
  trigger: CrawlTrigger;
  /** The crawl hit a page or call cap, so deeper listings were not read. */
  truncated: boolean;
  stopped: CrawlStopReason | null;
  stoppedAt: number | null;
  startedAt: number;
}

const runs = new Map<string, CrawlRunInfo>();

export function beginCrawlRun(key: string, trigger: CrawlTrigger, now: number): CrawlRunInfo {
  const info: CrawlRunInfo = {
    trigger,
    truncated: false,
    stopped: null,
    stoppedAt: null,
    startedAt: now,
  };
  runs.set(key, info);
  return info;
}

export function crawlRun(key: string): CrawlRunInfo | null {
  return runs.get(key) ?? null;
}

export function crawlLimitsFor(key: string): CrawlLimits {
  return DEAL_CRAWL_LIMITS[runs.get(key)?.trigger ?? 'page_open'];
}

export function markCrawlTruncated(key: string): void {
  const info = runs.get(key);
  if (info) info.truncated = true;
}

export function markCrawlStopped(key: string, reason: CrawlStopReason, now: number): void {
  const info = runs.get(key);
  if (!info) return;
  info.stopped = reason;
  info.stoppedAt = now;
}

export function markCrawlResumed(key: string): void {
  const info = runs.get(key);
  if (!info) return;
  info.stopped = null;
  info.stoppedAt = null;
}

export type UpstreamDecision = { action: 'wait'; waitMs: number } | { action: 'stop' };

/**
 * A 429 with a short Retry-After is a burst throttle worth sitting out. A long
 * one is a quota window: the crawl stops and readers see when it reopens.
 */
export function rateLimitDecision(input: {
  cooldownMs: number;
  waitsSoFar: number;
  limits: CrawlLimits;
}): UpstreamDecision {
  const cooldown = Math.max(0, input.cooldownMs);
  if (cooldown > input.limits.maxRateLimitWaitMs) return { action: 'stop' };
  if (input.waitsSoFar >= input.limits.maxRateLimitWaits) return { action: 'stop' };
  return { action: 'wait', waitMs: Math.max(1_000, cooldown + 750) };
}

export function unavailableDecision(input: {
  failures: number;
  limits: CrawlLimits;
}): UpstreamDecision {
  if (input.failures > input.limits.maxUnavailableRetries) return { action: 'stop' };
  return { action: 'wait', waitMs: input.limits.unavailableRetryWaitMs };
}

/** May a reader's poll put a stopped crawl back to work? */
export function resumeAllowed(input: {
  error: string | null;
  stoppedAt: number;
  cooldownMs: number;
  now: number;
}): boolean {
  if (input.cooldownMs > 0) return false;
  if (input.error === 'unavailable') {
    return input.now - input.stoppedAt >= timings.unavailableResumeAfterMs;
  }
  return true;
}

export function refreshDecision(input: {
  /** A crawl for this feed is running, queued or waiting on a cooldown. */
  active: boolean;
  cooldownMs: number;
  /** When the last crawl for this feed finished, if one has. */
  lastFinishedAt: number | null;
  now: number;
  full: boolean;
}): RefreshOutcome {
  if (input.active) {
    return { requested: true, accepted: false, reason: 'already_running', nextAllowedAt: null };
  }
  if (input.cooldownMs > 0) {
    return {
      requested: true,
      accepted: false,
      reason: 'cooldown',
      nextAllowedAt: input.now + input.cooldownMs,
    };
  }
  const floor = input.full ? timings.minFullRescanIntervalMs : timings.minRefreshIntervalMs;
  if (input.lastFinishedAt != null && input.now - input.lastFinishedAt < floor) {
    return {
      requested: true,
      accepted: false,
      reason: 'too_soon',
      nextAllowedAt: input.lastFinishedAt + floor,
    };
  }
  return { requested: true, accepted: true, reason: null, nextAllowedAt: null };
}

const pageOpenSpend = new Map<string, number>();

const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Count a Browse call against the day's page-open allowance. */
export function noteBrowseCall(key: string, now: number): void {
  if ((runs.get(key)?.trigger ?? 'page_open') !== 'page_open') return;
  const day = utcDay(now);
  for (const known of pageOpenSpend.keys()) {
    if (known !== day) pageOpenSpend.delete(known);
  }
  pageOpenSpend.set(day, (pageOpenSpend.get(day) ?? 0) + 1);
}

export function pageOpenCallsLeft(now: number): number {
  return Math.max(0, timings.pageOpenDailyCallBudget - (pageOpenSpend.get(utcDay(now)) ?? 0));
}

/** May opening the page start a crawl of its own right now? */
export function pageOpenCrawlAllowed(input: { cooldownMs: number; now: number }): boolean {
  if (input.cooldownMs > 0) return false;
  return pageOpenCallsLeft(input.now) >= DEAL_CRAWL_LIMITS.page_open.maxBrowseCalls;
}

/** A finished crawl is topped up on page open once it is old enough. */
export function autoRevalidateDue(input: {
  finishedAt: number;
  cooldownMs: number;
  now: number;
}): boolean {
  if (input.now - input.finishedAt <= timings.autoRevalidateAfterMs) return false;
  return pageOpenCrawlAllowed({ cooldownMs: input.cooldownMs, now: input.now });
}

export function resetCrawlPolicyForTests(): void {
  runs.clear();
  pageOpenSpend.clear();
}
