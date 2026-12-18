import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearMoversCacheForTests,
  fetchMovers,
  getMoversLegacy,
  moversCacheKey,
  peekMovers,
  peekMoversLegacy,
  type MoversQuery,
  type TopMoversResponse,
} from '../moversApi';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const entry = (name: string, changePercent = 20) => ({
  productName: name,
  currentPrice: 12,
  previousPrice: 10,
  changePercent,
  imageSmall: null,
  imageLarge: null,
  cardId: name,
  setId: null,
  setName: null,
  cardNumber: '1',
  rarity: null,
  tcgplayerProductId: null,
  tcgplayerPrices: null,
  productId: 0,
});

const body = (status: string, names: string[] = [], date: string | null = '2026-03-20') =>
  ({
    date,
    days: 7,
    gainers: names.map((name) => entry(name)),
    losers: [],
    game: 'pokemon',
    market: {
      status,
      outcome: status,
      freshness: {
        state: 'current',
        asOfDate: date,
        ageDays: 0,
        staleAfterDays: 2,
        marketDay: '2026-03-20',
      },
      coverage: 'complete',
      window: {
        requestedDays: 7,
        minElapsedDays: 5,
        maxElapsedDays: 10,
        baselineDate: '2026-03-13',
        elapsedDays: 7,
      },
      snapshots: [],
      counts: null,
      floor: {
        minPrice: 1,
        minAbsDollar: 1,
        belowPriceFloor: 0,
        belowMoveFloor: 0,
        requestedMinPrice: null,
        hiddenByRequestedFloor: 0,
      },
      dataVersion: 'v1',
      computedAt: null,
      computeMs: null,
      refresh: { inProgress: false, retryAfterMs: null },
    },
  }) as unknown as TopMoversResponse;

const pokemon: MoversQuery = { game: 'pokemon', basis: 'raw', days: 7, limit: 50 };
const onePiece: MoversQuery = { ...pokemon, game: 'onepiece' };

const answering = (...responses: Array<Response | Error>) => {
  let call = 0;
  return vi.fn(async () => {
    const next = responses[Math.min(call, responses.length - 1)];
    call += 1;
    if (next instanceof Error) throw next;
    return next.clone();
  });
};

beforeEach(() => {
  clearMoversCacheForTests();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchMovers', () => {
  it('sends the game, window and basis, and keys the cache on each of them', async () => {
    const fetchImpl = answering(json(200, body('healthy', ['Pikachu'])));
    await fetchMovers(onePiece, { fetchImpl: fetchImpl as never });
    const url = String(fetchImpl.mock.calls[0][0]);
    expect(url).toContain('/api/prices/top-movers?');
    expect(url).toContain('game=onepiece');
    expect(url).toContain('days=7');

    await fetchMovers({ ...pokemon, basis: 'psa10' }, { fetchImpl: fetchImpl as never });
    expect(String(fetchImpl.mock.calls[1][0])).toContain('/api/prices/top-slab-movers?');

    const keys = new Set([
      moversCacheKey(pokemon),
      moversCacheKey(onePiece),
      moversCacheKey({ ...pokemon, days: 30 }),
      moversCacheKey({ ...pokemon, basis: 'psa10' }),
      moversCacheKey({ ...pokemon, minPrice: 2 }),
    ]);
    expect(keys.size).toBe(5);
  });

  it('never stands one game in for the other when a request fails', async () => {
    await fetchMovers(pokemon, {
      fetchImpl: answering(json(200, body('healthy', ['Pikachu']))) as never,
      now: () => 1000,
    });
    const failedOther = await fetchMovers(onePiece, {
      fetchImpl: answering(json(530, null)) as never,
    });
    expect(failedOther.data).toBeNull();
    expect(failedOther.origin).toBe('none');
    expect(failedOther.failure?.kind).toBe('offline');
    expect(peekMovers(onePiece)).toBeNull();
  });

  it('keeps the last good copy, with when it was saved, behind every kind of failure', async () => {
    await fetchMovers(pokemon, {
      fetchImpl: answering(json(200, body('healthy', ['Pikachu']))) as never,
      now: () => 1234,
    });
    const cases: Array<[Response | Error, string, number | null]> = [
      [json(429, null, { 'Retry-After': '7' }), 'rate_limited', 7000],
      [json(530, null), 'offline', null],
      [json(503, null), 'offline', null],
      [json(500, { error: 'boom' }), 'server', null],
      [new TypeError('Failed to fetch'), 'offline', null],
      [new Response('<html>tunnel error</html>', { status: 200 }), 'offline', null],
      [json(200, { date: null }), 'server', null],
    ];
    for (const [response, kind, retryAfterMs] of cases) {
      const result = await fetchMovers(pokemon, { fetchImpl: answering(response) as never });
      expect(result.failure?.kind).toBe(kind);
      expect(result.failure?.retryAfterMs ?? null).toBe(retryAfterMs);
      expect(result.origin).toBe('cache');
      expect(result.fetchedAt).toBe(1234);
      expect(result.data?.gainers[0].productName).toBe('Pikachu');
    }
  });

  it('reports a failure with no saved copy as a failure, not as an empty list', async () => {
    const result = await fetchMovers(pokemon, { fetchImpl: answering(json(530, null)) as never });
    expect(result).toMatchObject({ data: null, origin: 'none', computing: false });
    expect(result.failure).toEqual({ kind: 'offline', status: 530, retryAfterMs: null });
  });

  it('reports a request that outlives its time limit as a timeout', async () => {
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
    );
    const result = await fetchMovers(pokemon, { fetchImpl: hanging as never, timeoutMs: 5 });
    expect(result.failure).toEqual({ kind: 'timeout', status: null, retryAfterMs: null });
    expect(result.data).toBeNull();
  });

  it('reads 202 as still building and does not save it as an answer', async () => {
    const result = await fetchMovers(pokemon, {
      fetchImpl: answering(json(202, body('computing', [], null), { 'Retry-After': '4' })) as never,
    });
    expect(result).toMatchObject({
      data: null,
      computing: true,
      failure: null,
      retryAfterMs: 4000,
    });
    expect(peekMovers(pokemon)).toBeNull();
  });

  it('rejects only when the caller aborted', async () => {
    const controller = new AbortController();
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
    );
    const pending = fetchMovers(pokemon, {
      fetchImpl: hanging as never,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(DOMException);
  });
});

describe('older call shape', () => {
  const noWait = async () => undefined;

  it('rejects when the price service fails and nothing is saved, instead of an empty market', async () => {
    vi.stubGlobal('fetch', answering(json(530, null)));
    await expect(getMoversLegacy('raw', 7, 50)).rejects.toMatchObject({
      name: 'MoversUnavailableError',
      reason: 'offline',
    });
  });

  it('answers with the last good copy and its date when a later request fails', async () => {
    vi.stubGlobal('fetch', answering(json(200, body('healthy', ['Pikachu'])), json(429, null)));
    await getMoversLegacy('raw', 7, 50);
    const second = await getMoversLegacy('raw', 7, 50);
    expect(second.gainers[0].productName).toBe('Pikachu');
    expect(second.date).toBe('2026-03-20');
  });

  it('waits for a ranking that is being built, then returns it', async () => {
    const fetchImpl = answering(
      json(202, body('computing', [], null)),
      json(202, body('computing', [], null)),
      json(200, body('healthy', ['Pikachu']))
    );
    vi.stubGlobal('fetch', fetchImpl);
    const waits: number[] = [];
    const data = await getMoversLegacy('raw', 7, 50, {
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    expect(data.gainers).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([3000, 3000]);
  });

  it('gives up on a ranking that never arrives and says so', async () => {
    vi.stubGlobal('fetch', answering(json(202, body('computing', [], null))));
    let clock = 0;
    await expect(
      getMoversLegacy('raw', 7, 50, {
        now: () => clock,
        wait: async (ms) => {
          clock += ms;
        },
      })
    ).rejects.toMatchObject({ name: 'MoversUnavailableError', reason: 'computing' });
  });

  it.each(['no_data', 'no_baseline', 'unsupported'])(
    'does not pass off "%s" as a market where nothing moved',
    async (status) => {
      vi.stubGlobal('fetch', answering(json(200, body(status, [], null))));
      await expect(getMoversLegacy('raw', 7, 50, { wait: noWait })).rejects.toMatchObject({
        name: 'MoversUnavailableError',
        reason: status,
      });
    }
  );

  it('returns an empty ranking when the server compared prices and none qualified', async () => {
    vi.stubGlobal('fetch', answering(json(200, body('real_zero', []))));
    const data = await getMoversLegacy('raw', 7, 50);
    expect(data.gainers).toEqual([]);
    expect(data.date).toBe('2026-03-20');
  });

  it('follows the game stored by the header switch, for the request and the saved copy', async () => {
    const fetchImpl = answering(json(200, body('healthy', ['Luffy'])));
    vi.stubGlobal('fetch', fetchImpl);
    localStorage.setItem('tcgtracker_game', 'onepiece');
    await getMoversLegacy('raw', 7, 50);
    expect(String(fetchImpl.mock.calls[0][0])).toContain('game=onepiece');
    expect(peekMoversLegacy('raw', 7, 50)?.gainers[0].productName).toBe('Luffy');
    localStorage.setItem('tcgtracker_game', 'pokemon');
    expect(peekMoversLegacy('raw', 7, 50)).toBeNull();
  });
});
