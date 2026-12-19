import { env } from '../config/env';

/**
 * Mover lists (Home, catalog landing, slab panels) and the state of the data
 * behind them. A failed request is reported as a failure with the last good
 * copy and its date; it is never turned into an empty list.
 */

export type MoverGame = 'pokemon' | 'onepiece';
export type MoverBasis = 'raw' | 'psa10';

export interface TopMoverEntry {
  productName: string;
  currentPrice: number;
  previousPrice: number;
  changePercent: number;
  uniqueIdentifier?: string | null;
  subTypeName?: string | null;
  groupName?: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  cardId: string | null;
  setId: string | null;
  setName: string | null;
  cardNumber: string | null;
  rarity: string | null;
  tcgplayerProductId: string | null;
  tcgplayerPrices: string | null;
  productId: number;
  grader?: 'PSA' | string | null;
  grade?: string | null;
  /** Feed both quotes came from. */
  source?: string;
  asOfDate?: string;
  baselineDate?: string;
  /** Calendar days actually between the two quotes. */
  elapsedDays?: number;
  priceKind?: 'market' | 'sale';
  confirmedBy?: string | null;
}

export type MoverStatus =
  | 'healthy'
  | 'partial'
  | 'stale'
  | 'real_zero'
  | 'no_qualifying'
  | 'no_baseline'
  | 'no_data'
  | 'unsupported'
  | 'computing';

export type MoverSourceReason =
  | 'carried_forward'
  | 'incomplete'
  | 'basis_break'
  | 'lagging'
  | 'no_baseline'
  | 'no_snapshot';

export interface MoverSourceSnapshot {
  source: string;
  label: string;
  role: 'used' | 'excluded';
  reason: MoverSourceReason | null;
  asOfDate: string | null;
  baselineDate: string | null;
  elapsedDays: number | null;
  latestSeenDate: string | null;
  carriedForwardDays: number;
  incompleteDays: number;
  newestIncompleteCoverage: number | null;
  uncomparableDays: number;
  basisBreakDate: string | null;
  coverage: number | null;
  rowCount: number | null;
  nearestEarlierDate: string | null;
}

export interface MoverCounts {
  universe: number;
  denominator: number;
  unchanged: number;
  belowMoveFloor: number;
  qualified: number;
  gainers: number;
  losers: number;
  movedBeforeQuality: number;
  excluded: Record<string, number>;
}

export interface MoverMarketStatus {
  status: MoverStatus;
  outcome: string;
  freshness: {
    state: 'current' | 'stale' | 'unknown';
    asOfDate: string | null;
    ageDays: number | null;
    staleAfterDays: number | null;
    marketDay: string;
  };
  coverage: 'complete' | 'partial' | 'none';
  window: {
    requestedDays: number;
    minElapsedDays: number;
    maxElapsedDays: number;
    baselineDate: string | null;
    elapsedDays: number | null;
  };
  snapshots: MoverSourceSnapshot[];
  counts: MoverCounts | null;
  floor: {
    minPrice: number | null;
    minAbsDollar: number | null;
    belowPriceFloor: number | null;
    belowMoveFloor: number | null;
    requestedMinPrice: number | null;
    hiddenByRequestedFloor: number;
  };
  dataVersion: string | null;
  computedAt: string | null;
  computeMs: number | null;
  refresh: { inProgress: boolean; retryAfterMs: number | null };
}

export interface TopMoversResponse {
  date: string | null;
  days: number;
  gainers: TopMoverEntry[];
  losers: TopMoverEntry[];
  grader?: 'PSA' | string;
  grade?: string;
  game?: string;
  basis?: {
    cohort: 'raw' | 'graded';
    priceKind: 'market' | 'sale' | null;
    label: string;
    grader: string | null;
    grade: string | null;
  };
  /** Absent only on responses from a server older than this client. */
  market?: MoverMarketStatus;
}

export interface MoversQuery {
  game: MoverGame;
  basis: MoverBasis;
  days: number;
  limit: number;
  /** Display floor in dollars, applied by the server so it can say what it hid. */
  minPrice?: number;
}

export type MoversFailureKind = 'offline' | 'rate_limited' | 'timeout' | 'server';

export interface MoversFailure {
  kind: MoversFailureKind;
  /** HTTP status when the server answered. */
  status: number | null;
  /** When the server asked us to wait, how long. */
  retryAfterMs: number | null;
}

export interface MoversResult {
  /** The response to show: live, or the last good copy when the request failed. */
  data: TopMoversResponse | null;
  origin: 'live' | 'cache' | 'none';
  /** When `data` was received from the server (ms). */
  fetchedAt: number | null;
  failure: MoversFailure | null;
  /** The server has no complete summary yet and is building one. */
  computing: boolean;
  retryAfterMs: number | null;
}

interface CacheEntry {
  fetchedAt: number;
  dataVersion: string | null;
  data: TopMoversResponse;
}

const REQUEST_TIMEOUT_MS = 15_000;
const STORAGE_PREFIX = 'tcgtracker:movers:v5:';
const GAME_STORAGE_KEY = 'tcgtracker_game';

const memory = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<MoversResult>>();

/** Every dimension that changes the answer is part of the key. */
export function moversCacheKey(query: MoversQuery): string {
  return [query.game, query.basis, query.days, query.limit, query.minPrice ?? 0].join(':');
}

function readStorage(key: string): CacheEntry | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry;
    if (!parsed?.data || typeof parsed.fetchedAt !== 'number') return null;
    if (!Array.isArray(parsed.data.gainers) || !Array.isArray(parsed.data.losers)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(key: string, entry: CacheEntry): void {
  memory.set(key, entry);
  try {
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(entry));
  } catch {
    // Quota or private mode: the in-memory copy still serves this session.
  }
}

function cached(key: string): CacheEntry | null {
  const hit = memory.get(key);
  if (hit) return hit;
  const stored = readStorage(key);
  if (stored) memory.set(key, stored);
  return stored;
}

/** The last good copy for exactly this query, whatever its age. */
export function peekMovers(query: MoversQuery): MoversResult | null {
  const entry = cached(moversCacheKey(query));
  if (!entry) return null;
  return {
    data: entry.data,
    origin: 'cache',
    fetchedAt: entry.fetchedAt,
    failure: null,
    computing: false,
    retryAfterMs: null,
  };
}

export function clearMoversCacheForTests(): void {
  memory.clear();
  inflight.clear();
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  return null;
}

function failureFor(status: number, retryAfterMs: number | null): MoversFailure {
  if (status === 429) return { kind: 'rate_limited', status, retryAfterMs };
  // Gateway and tunnel errors mean the price service itself was not reached.
  if (status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530)) {
    return { kind: 'offline', status, retryAfterMs };
  }
  return { kind: 'server', status, retryAfterMs };
}

export interface FetchMoversOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

function moversUrl(query: MoversQuery): string {
  const path = query.basis === 'psa10' ? 'top-slab-movers' : 'top-movers';
  const params = new URLSearchParams({
    days: String(query.days),
    limit: String(query.limit),
    game: query.game,
  });
  if (query.minPrice && query.minPrice > 0) params.set('minPrice', String(query.minPrice));
  return `${env.apiUrl}/api/prices/${path}?${params.toString()}`;
}

async function requestMovers(
  query: MoversQuery,
  options: FetchMoversOptions
): Promise<MoversResult> {
  const key = moversCacheKey(query);
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const previous = cached(key);
  const fallback = (failure: MoversFailure): MoversResult => ({
    data: previous?.data ?? null,
    origin: previous ? 'cache' : 'none',
    fetchedAt: previous?.fetchedAt ?? null,
    failure,
    computing: false,
    retryAfterMs: failure.retryAfterMs,
  });

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);

  try {
    const response = await fetchImpl(moversUrl(query), { signal: controller.signal });
    const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'));
    if (response.status === 202) {
      const body = (await response.json().catch(() => null)) as TopMoversResponse | null;
      return {
        data: previous?.data ?? null,
        origin: previous ? 'cache' : 'none',
        fetchedAt: previous?.fetchedAt ?? null,
        failure: null,
        computing: true,
        retryAfterMs: retryAfterMs ?? body?.market?.refresh.retryAfterMs ?? 3000,
      };
    }
    if (!response.ok) return fallback(failureFor(response.status, retryAfterMs));

    const data = (await response.json()) as TopMoversResponse;
    if (!Array.isArray(data?.gainers) || !Array.isArray(data?.losers)) {
      return fallback({ kind: 'server', status: response.status, retryAfterMs: null });
    }
    const entry: CacheEntry = {
      fetchedAt: now(),
      dataVersion: data.market?.dataVersion ?? null,
      data,
    };
    writeCache(key, entry);
    return {
      data,
      origin: 'live',
      fetchedAt: entry.fetchedAt,
      failure: null,
      computing: false,
      retryAfterMs: null,
    };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return fallback({ kind: timedOut ? 'timeout' : 'offline', status: null, retryAfterMs: null });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Ask the server for movers. Rejects only when the caller's signal aborted;
 * every other failure resolves with `failure` set and the last good copy.
 */
export function fetchMovers(
  query: MoversQuery,
  options: FetchMoversOptions = {}
): Promise<MoversResult> {
  // A caller with its own signal owns its request; shared callers ride one.
  if (options.signal) return requestMovers(query, options);
  const key = moversCacheKey(query);
  const running = inflight.get(key);
  if (running) return running;
  const request = requestMovers(query, options).finally(() => inflight.delete(key));
  inflight.set(key, request);
  return request;
}

/** The game chosen in the header, for callers that are not inside the game context. */
export function storedGame(): MoverGame {
  try {
    return localStorage.getItem(GAME_STORAGE_KEY) === 'onepiece' ? 'onepiece' : 'pokemon';
  } catch {
    return 'pokemon';
  }
}

/** How long the older call shape waits for a ranking that is still being built. */
const LEGACY_COMPUTING_LIMIT_MS = 60_000;

/** Why the older call shape has no ranking to hand back. */
export type MoversUnavailableReason =
  | MoversFailureKind
  | 'computing'
  | 'no_data'
  | 'no_baseline'
  | 'unsupported';

/** There is no ranking to show, which is not the same as a market where nothing moved. */
export class MoversUnavailableError extends Error {
  readonly reason: MoversUnavailableReason;
  readonly failure: MoversFailure | null;

  constructor(reason: MoversUnavailableReason, failure: MoversFailure | null = null) {
    super(`Movers unavailable: ${reason}`);
    this.name = 'MoversUnavailableError';
    this.reason = reason;
    this.failure = failure;
  }
}

/** States in which empty lists mean "nothing was compared", not "nothing moved". */
function notComparedReason(data: TopMoversResponse): MoversUnavailableReason | null {
  const status = data.market?.status;
  return status === 'no_data' ||
    status === 'no_baseline' ||
    status === 'unsupported' ||
    status === 'computing'
    ? status
    : null;
}

export interface LegacyMoversOptions {
  /** Injected in tests. */
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * Older call shape (`days, limit`) kept for surfaces that have not moved to
 * `useMarketMovers`. It follows the game stored by the header switch.
 *
 * Resolves with a ranking the server actually produced (live, or the last good
 * copy, each carrying its own `date`). Rejects with `MoversUnavailableError`
 * when there is none: the request failed with nothing saved, the ranking is
 * still being built, or no prices were compared. It never invents empty lists.
 */
export async function getMoversLegacy(
  basis: MoverBasis,
  days: number,
  limit: number,
  options: LegacyMoversOptions = {}
): Promise<TopMoversResponse> {
  const now = options.now ?? Date.now;
  const wait =
    options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const query: MoversQuery = { game: storedGame(), basis, days, limit };
  const startedAt = now();
  for (;;) {
    const result = await fetchMovers(query);
    if (result.computing && !result.data) {
      if (now() - startedAt >= LEGACY_COMPUTING_LIMIT_MS) {
        throw new MoversUnavailableError('computing');
      }
      await wait(Math.min(Math.max(result.retryAfterMs ?? 3000, 1000), 15_000));
      continue;
    }
    if (!result.data) {
      throw new MoversUnavailableError(result.failure?.kind ?? 'server', result.failure);
    }
    const notCompared = notComparedReason(result.data);
    if (notCompared) throw new MoversUnavailableError(notCompared, result.failure);
    return result.data;
  }
}

export function peekMoversLegacy(
  basis: MoverBasis,
  days: number,
  limit: number
): TopMoversResponse | null {
  const hit = peekMovers({ game: storedGame(), basis, days, limit });
  if (!hit?.data) return null;
  return hit.data.gainers.length > 0 || hit.data.losers.length > 0 ? hit.data : null;
}
