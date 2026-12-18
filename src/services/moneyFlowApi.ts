import { env } from '../config/env';
import type {
  MoneyFlowEra,
  MoneyFlowFinish,
  MoneyFlowResponse,
  MoneyFlowSpecial,
  MoneyFlowWindowDays,
} from '@tcgtracker/shared';
import type { MoverMarketStatus, MoverStatus, MoversFailure } from './moversApi';

export type {
  MoneyFlowResponse,
  MoneyFlowCohort,
  MoneyFlowExemplar,
  MoneyFlowWindowDays,
} from '@tcgtracker/shared';

/** One tracked print and its move in integer cents (backend moneyFlowAggregate.ts). */
export interface MoneyFlowMember {
  key: string;
  cardId: string | null;
  name: string;
  setId: string | null;
  setName: string | null;
  finish: MoneyFlowFinish;
  /**
   * The raw finish the row prices, as the feed names it ("1st Edition Holofoil").
   * Null for PSA 10 rows; absent from servers before it was added.
   */
  variant?: string | null;
  era: MoneyFlowEra;
  specials: MoneyFlowSpecial[];
  previousCents: number;
  currentCents: number;
  moveCents: number;
  changePercent: number;
}

/** Compared series the overview itself did not count, by reason (backend moneyFlowService.ts). */
export interface MoneyFlowOverviewExclusions {
  belowFloor: { raw: number; psa10: number };
  slabFinishesMerged: number;
  duplicates: number;
}

/**
 * The overview as served. `members` lists the tracked prints the figures were
 * computed from; servers before it was added omit both fields.
 */
export type MoneyFlowPayload = MoneyFlowResponse & {
  members?: MoneyFlowMember[];
  membersTotal?: number;
  /** Another game's series found on a Pokémon feed and left out of the read. */
  otherGameExcluded?: number;
  overviewExcluded?: MoneyFlowOverviewExclusions;
};

/** State of the data behind the overview, as the server reports it. */
export interface MoneyFlowMarket {
  status: MoverStatus;
  bases: { raw: MoverMarketStatus | null; psa10: MoverMarketStatus | null };
  dataVersion: string | null;
  computedAt: string | null;
  computeMs: number | null;
  refresh: { inProgress: boolean; retryAfterMs: number | null };
}

export interface MoneyFlowQuery {
  days: MoneyFlowWindowDays;
  game: string;
}

export interface MoneyFlowResult {
  /** The overview, or null when there is nothing complete to show. */
  data: MoneyFlowPayload | null;
  /** Null when the server predates market states or was not reached. */
  market: MoneyFlowMarket | null;
  /** The server is still building its first overview for this window. */
  computing: boolean;
  /** The overview does not cover this game. */
  unsupported: boolean;
  failure: MoversFailure | null;
  retryAfterMs: number | null;
}

export interface FetchMoneyFlowOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The last good overview for a query, kept on this device and shown dated while a new one loads. */
export interface SavedMoneyFlow {
  data: MoneyFlowPayload;
  market: MoneyFlowMarket | null;
  /** When this device received it (ISO). */
  savedAt: string;
}

export interface MoneyFlowCache {
  read(key: string): SavedMoneyFlow | null;
  write(key: string, value: SavedMoneyFlow): void;
}

const SAVED_PREFIX = 'tcg_money_flow_v1:';

/**
 * The saved copy keeps this many of the largest moves. A full read can list
 * thousands of prints (about 250 bytes each) and three windows of that would
 * crowd the device storage other features need. The read's own totals stay, so
 * the page knows the saved list is partial and takes breadth from the summary.
 */
export const SAVED_MEMBER_LIMIT = 500;

/** The saved copy also keeps this many of the largest percent rises and falls, as the server does past its cap. */
export const SAVED_PERCENT_LEADERS = 50;

const byDollars = (a: MoneyFlowMember, b: MoneyFlowMember) =>
  Math.abs(b.moveCents) - Math.abs(a.moveCents) || a.key.localeCompare(b.key);
const byPercent = (a: MoneyFlowMember, b: MoneyFlowMember) =>
  Math.abs(b.changePercent) - Math.abs(a.changePercent) || a.key.localeCompare(b.key);

function savedMembers(members: MoneyFlowMember[]): MoneyFlowMember[] {
  const all = [...members].sort(byDollars);
  if (all.length <= SAVED_MEMBER_LIMIT) return all;
  const kept = new Set(all.slice(0, SAVED_MEMBER_LIMIT));
  for (const rising of [true, false]) {
    all
      .filter((m) => (rising ? m.moveCents > 0 : m.moveCents < 0))
      .sort(byPercent)
      .slice(0, SAVED_PERCENT_LEADERS)
      .forEach((m) => kept.add(m));
  }
  return [...kept].sort(byDollars);
}

/** Inline images are dropped from the saved copy; the rows fall back to drawn plates. */
function withoutInlineImages(data: MoneyFlowPayload): MoneyFlowPayload {
  const keep = (src: string | null) => (src && src.startsWith('data:') ? null : src);
  const exemplars = <
    T extends { exemplars: Array<{ imageSmall: string | null; imageLarge: string | null }> },
  >(
    c: T
  ): T => ({
    ...c,
    exemplars: c.exemplars.map((e) => ({
      ...e,
      imageSmall: keep(e.imageSmall),
      imageLarge: keep(e.imageLarge),
    })),
  });
  const rows = <T extends { imageSmall: string | null; imageLarge: string | null }>(r: T): T => ({
    ...r,
    imageSmall: keep(r.imageSmall),
    imageLarge: keep(r.imageLarge),
  });
  const members = Array.isArray(data.members)
    ? {
        // The biggest contributors and each side's percent leaders, in the server's fixed order.
        members: savedMembers(data.members),
        membersTotal: data.membersTotal ?? data.members.length,
      }
    : {};
  return {
    ...data,
    ...members,
    eras: data.eras.map(exemplars),
    finishes: data.finishes.map(exemplars),
    eraFinishes: data.eraFinishes.map(exemplars),
    specials: data.specials.map(exemplars),
    rotationInto: data.rotationInto.map(exemplars),
    rotationOut: data.rotationOut.map(exemplars),
    mostActive: data.mostActive.map(exemplars),
    topGainers: data.topGainers.map(rows),
    topLosers: data.topLosers.map(rows),
  };
}

export const deviceMoneyFlowCache: MoneyFlowCache = {
  read(key) {
    try {
      const raw = globalThis.localStorage?.getItem(SAVED_PREFIX + key);
      if (!raw) return null;
      const saved = JSON.parse(raw) as SavedMoneyFlow;
      return saved && saved.data && typeof saved.savedAt === 'string' ? saved : null;
    } catch {
      return null;
    }
  },
  write(key, value) {
    try {
      globalThis.localStorage?.setItem(
        SAVED_PREFIX + key,
        JSON.stringify({ ...value, data: withoutInlineImages(value.data) })
      );
    } catch {
      // A full or blocked storage only costs the offline copy.
    }
  },
};

/** The server answers from a stored summary, so a slow answer is a failed one. */
const REQUEST_TIMEOUT_MS = 15_000;

export function moneyFlowKey(query: MoneyFlowQuery): string {
  return `${query.game}:${query.days}`;
}

function failureFor(status: number, retryAfterMs: number | null): MoversFailure {
  if (status === 429) return { kind: 'rate_limited', status, retryAfterMs };
  // Gateway and tunnel errors mean the price service itself was not reached.
  if (status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530)) {
    return { kind: 'offline', status, retryAfterMs };
  }
  return { kind: 'server', status, retryAfterMs };
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
}

const failed = (failure: MoversFailure): MoneyFlowResult => ({
  data: null,
  market: null,
  computing: false,
  unsupported: false,
  failure,
  retryAfterMs: failure.retryAfterMs,
});

/**
 * Ask for the market overview of one game and window. Rejects only when the
 * caller's signal aborted; every other outcome is a result that says what happened.
 */
export async function fetchMoneyFlow(
  query: MoneyFlowQuery,
  options: FetchMoneyFlowOptions = {}
): Promise<MoneyFlowResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const params = new URLSearchParams({ days: String(query.days), game: query.game });
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener('abort', onAbort);
  if (options.signal?.aborted) controller.abort();

  try {
    const response = await fetchImpl(`${env.apiUrl}/api/prices/money-flow?${params.toString()}`, {
      signal: controller.signal,
    });
    const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'));
    if (response.status !== 202 && !response.ok) {
      return failed(failureFor(response.status, retryAfterMs));
    }
    const body = (await response.json().catch(() => null)) as
      | (Partial<MoneyFlowResponse> & { market?: MoneyFlowMarket })
      | null;
    if (!body || typeof body !== 'object') {
      return failed({ kind: 'server', status: response.status, retryAfterMs: null });
    }
    const market = body.market ?? null;
    const hasOverview = Boolean(body.headline && body.summary);
    if (response.status === 202 || (!hasOverview && market?.status === 'computing')) {
      return {
        data: null,
        market,
        computing: true,
        unsupported: false,
        failure: null,
        retryAfterMs: retryAfterMs ?? market?.refresh.retryAfterMs ?? 3000,
      };
    }
    if (!hasOverview) {
      if (market?.status === 'unsupported') {
        return {
          data: null,
          market,
          computing: false,
          unsupported: true,
          failure: null,
          retryAfterMs: null,
        };
      }
      return failed({ kind: 'server', status: response.status, retryAfterMs: null });
    }
    return {
      data: body as MoneyFlowPayload,
      market,
      computing: false,
      unsupported: false,
      failure: null,
      retryAfterMs: null,
    };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return failed({ kind: timedOut ? 'timeout' : 'offline', status: null, retryAfterMs: null });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
