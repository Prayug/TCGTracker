/**
 * Keeps the Deals page in step with the shared crawl without ever hammering
 * the server.
 *
 * One request at a time. The next one is scheduled from what the last answer
 * said: every few seconds while a crawl runs, at the moment eBay's cooldown
 * ends when the crawl is waiting on eBay, rarely when nothing is happening. A
 * failed request backs off and honours Retry-After. A hidden tab and an
 * offline device schedule nothing at all. The last good result always stays.
 *
 * Timers, the clock and visibility are passed in, so every rule is testable.
 */
import type { ConnectionState } from './feedView';
import type { DealsMeta, DealsResult } from './types';

export const POLL_WHILE_SCANNING_MS = 5_000;
export const POLL_WHEN_IDLE_MS = 5 * 60_000;
export const POLL_AFTER_OUTAGE_MS = 60_000;
/** Never ask sooner than this while eBay has asked us to wait. */
export const POLL_COOLDOWN_FLOOR_MS = 15_000;
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const RETRY_AFTER_MAX_MS = 10 * 60_000;

export type RefreshKind = false | true | 'full';

export interface LoadError {
  /** HTTP status, when the server answered. */
  status: number | null;
  /** Retry-After from the response, in ms. */
  retryAfterMs: number | null;
}

/** When to ask again after a good answer. */
export function nextPollDelay(meta: DealsMeta, now: number): number {
  if (meta.state === 'upstream_quota' || (!meta.state && meta.error === 'rate_limited')) {
    const retryAt = meta.stateDetail?.retryAt ? Date.parse(meta.stateDetail.retryAt) : NaN;
    const untilRetry = Number.isFinite(retryAt)
      ? retryAt - now
      : (meta.retryInMs ?? POLL_AFTER_OUTAGE_MS);
    // One second past the window, so the server's own clock has passed it too.
    return Math.max(POLL_COOLDOWN_FLOOR_MS, untilRetry + 1_000);
  }
  if (meta.scanning) return POLL_WHILE_SCANNING_MS;
  if (meta.state === 'upstream_unavailable') return POLL_AFTER_OUTAGE_MS;
  return POLL_WHEN_IDLE_MS;
}

/** When to ask again after a failed request. */
export function retryDelay(failures: number, retryAfterMs: number | null): number {
  if (retryAfterMs != null && retryAfterMs > 0) {
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(1_000, retryAfterMs));
  }
  const exponent = Math.min(10, Math.max(0, failures - 1));
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** exponent);
}

/** Retry-After as seconds or an HTTP date, in ms from `now`. */
export function parseRetryAfter(value: unknown, now: number): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!text) return null;
  const seconds = Number(text);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1_000 : null;
  const when = Date.parse(text);
  return Number.isFinite(when) ? Math.max(0, when - now) : null;
}

export interface PollerState {
  result: DealsResult | null;
  /** When `result` was received. */
  receivedAt: number | null;
  connection: ConnectionState;
  /** A request the reader is waiting on (first load or a pressed button). */
  loading: boolean;
  /** When the next request is scheduled, if one is. */
  nextAttemptAt: number | null;
  failures: number;
  /**
   * HTTP status of the last failed request, null when it got no answer at all
   * (or the last request succeeded). Tells a server fault from a lost connection.
   */
  lastErrorStatus: number | null;
  /**
   * TCGTracker answered 429 with a Retry-After: nothing is asked before this
   * time, a pressed Refresh included. Null when no such wait is running.
   */
  holdUntil: number | null;
  /** Polling is on hold because the tab is hidden. */
  pausedHidden: boolean;
}

export interface PollerDeps {
  load: (refresh: RefreshKind, signal: AbortSignal) => Promise<DealsResult>;
  /** Normalise a thrown error. Return null for an aborted request. */
  describeError: (error: unknown) => LoadError | null;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  isHidden: () => boolean;
  isOnline: () => boolean;
  onChange: (state: PollerState) => void;
  /** A result restored from this device to show before the first answer. */
  initial?: { result: DealsResult; receivedAt: number } | null;
}

export interface DealPoller {
  start: () => void;
  stop: () => void;
  refresh: (kind: Exclude<RefreshKind, false>) => void;
  /** Read the feed again without asking for a crawl (a setting that changes the figures changed). */
  reload: () => void;
  visibilityChanged: () => void;
  onlineChanged: () => void;
  getState: () => PollerState;
}

export function createDealPoller(deps: PollerDeps): DealPoller {
  let state: PollerState = {
    result: deps.initial?.result ?? null,
    receivedAt: deps.initial?.receivedAt ?? null,
    connection: 'connecting',
    loading: true,
    nextAttemptAt: null,
    failures: 0,
    lastErrorStatus: null,
    holdUntil: null,
    pausedHidden: false,
  };
  let timer: unknown = null;
  let controller: AbortController | null = null;
  let running = false;
  let generation = 0;
  /** A poll was due while the tab was hidden or the device was offline. */
  let owed = false;
  /**
   * When the owed poll falls due. Showing the tab again waits for it, so a
   * backoff, a Retry-After or an eBay cooldown is never cut short by switching tabs.
   */
  let owedAt: number | null = null;

  const set = (patch: Partial<PollerState>) => {
    state = { ...state, ...patch };
    deps.onChange(state);
  };

  /** TCGTracker's own Retry-After is still running. */
  const held = () => state.holdUntil != null && state.holdUntil > deps.now();

  const clear = () => {
    if (timer != null) deps.clearTimer(timer);
    timer = null;
  };

  const schedule = (delayMs: number) => {
    clear();
    if (!running) return;
    const at = deps.now() + delayMs;
    if (!deps.isOnline()) {
      owed = true;
      owedAt = at;
      set({ connection: 'offline', nextAttemptAt: null });
      return;
    }
    if (deps.isHidden()) {
      // Nothing is scheduled while nobody is looking. The poll happens when the tab is shown.
      owed = true;
      owedAt = at;
      set({ nextAttemptAt: null, pausedHidden: true });
      return;
    }
    owed = false;
    owedAt = null;
    set({ nextAttemptAt: at, pausedHidden: false });
    timer = deps.setTimer(() => {
      timer = null;
      void request(false, false);
    }, delayMs);
  };

  const request = async (refresh: RefreshKind, visible: boolean): Promise<void> => {
    if (!running) return;
    if (controller) {
      // A pressed Refresh replaces a background poll; a background poll never interrupts.
      if (!visible) return;
      controller.abort();
    }
    clear();
    const mine = (generation += 1);
    const abort = new AbortController();
    controller = abort;
    owed = false;
    owedAt = null;
    set({ loading: visible || state.result == null, nextAttemptAt: null, pausedHidden: false });
    try {
      const result = await deps.load(refresh, abort.signal);
      if (!running || generation !== mine) return;
      controller = null;
      set({
        result,
        receivedAt: deps.now(),
        connection: 'online',
        loading: false,
        failures: 0,
        lastErrorStatus: null,
        holdUntil: null,
      });
      schedule(nextPollDelay(result.meta, deps.now()));
    } catch (error) {
      if (!running || generation !== mine) return;
      controller = null;
      const described = deps.describeError(error);
      if (!described) {
        set({ loading: false });
        return;
      }
      const failures = state.failures + 1;
      const delay = retryDelay(failures, described.retryAfterMs);
      const asked = described.status === 429 && (described.retryAfterMs ?? 0) > 0;
      set({
        connection: deps.isOnline() ? 'reconnecting' : 'offline',
        loading: false,
        failures,
        lastErrorStatus: described.status,
        holdUntil: asked ? deps.now() + delay : null,
      });
      schedule(delay);
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      if (!deps.isOnline()) {
        owed = true;
        set({ connection: 'offline', loading: false });
        return;
      }
      void request(false, state.result == null);
    },
    stop() {
      running = false;
      clear();
      controller?.abort();
      controller = null;
    },
    refresh(kind) {
      if (!running || held()) return;
      if (!deps.isOnline()) {
        owed = true;
        set({ connection: 'offline' });
        return;
      }
      void request(kind, true);
    },
    reload() {
      // During a hold the scheduled request reads the new setting when it runs.
      if (!running || !deps.isOnline() || held()) return;
      void request(false, true);
    },
    visibilityChanged() {
      if (!running) return;
      if (deps.isHidden()) {
        if (timer != null) {
          owedAt = state.nextAttemptAt;
          clear();
          owed = true;
          set({ nextAttemptAt: null, pausedHidden: true });
        }
        return;
      }
      if (owed && !controller && deps.isOnline()) {
        // A poll that fell due while hidden runs now; one that is not due yet keeps its time.
        const wait = owedAt != null ? owedAt - deps.now() : 0;
        if (wait > 0) schedule(wait);
        else void request(false, false);
      } else if (state.pausedHidden) set({ pausedHidden: false });
    },
    onlineChanged() {
      if (!running) return;
      if (!deps.isOnline()) {
        if (timer != null) owedAt = state.nextAttemptAt;
        clear();
        owed = true;
        set({ connection: 'offline', nextAttemptAt: null });
        return;
      }
      // Whatever is on screen is from before the connection dropped: it is not
      // current until the server answers, and a failing server is still failing.
      if (state.connection === 'offline') {
        set({ connection: state.failures > 0 ? 'reconnecting' : 'connecting' });
      }
      if (owed && !controller && !deps.isHidden()) {
        const wait = state.failures > 0 && owedAt != null ? owedAt - deps.now() : 0;
        if (wait > 0) schedule(wait);
        else void request(false, state.result == null);
      }
    },
    getState: () => state,
  };
}
