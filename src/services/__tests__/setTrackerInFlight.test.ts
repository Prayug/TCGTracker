import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../vaultSyncService', () => ({ syncVaultToServer: vi.fn() }));

import type { SetScopeHistory } from '../setTrackerService';
import { MASTER_SCOPE, NUMBERED_SCOPE } from '../../features/sets/scope/setScope';

/**
 * The set page asks for a set's cards and its price history from effects. When
 * an effect runs again before its answer arrives (React's StrictMode runs every
 * mount effect twice in development), the same question must not be sent twice:
 * at the seed's as-of date one cold answer holds the single-threaded API for 5 to
 * 9 seconds. Nothing is kept once a request settles.
 */

const setOf = (id: string, name: string) => ({
  id,
  name,
  series: 'Fixtures',
  printedTotal: 2,
  total: 2,
  releaseDate: '2021/08/27',
  images: { symbol: '', logo: '' },
});

const SWSH7 = setOf('swsh7', 'Evolving Skies');
const BASE1 = setOf('base1', 'Base');

const cardOf = (set: ReturnType<typeof setOf>, number: string) => ({
  id: `${set.id}-${number}`,
  name: `${set.name} ${number}`,
  number,
  images: { small: '', large: '' },
  set: { id: set.id, name: set.name, releaseDate: set.releaseDate, total: set.total },
  marketPrice: 1,
});

const HISTORY: SetScopeHistory = {
  range: '90d',
  requiredCount: 2,
  value: {
    points: [{ date: '2026-12-18', valueCents: 200 }],
    basketCount: 2,
    stableCount: 2,
    observedCount: 2,
    excludedNoHistory: 0,
    excludedLateStart: 0,
    slotCoveragePct: 100,
    valueCoveragePct: 100,
    meetsCoverageRule: true,
    startDate: '2026-12-18',
  },
  completion: null,
};

function reply(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status < 400 ? 'OK' : 'Service Unavailable',
    json: async () => body,
  } as Response;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function stubFetch(impl: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn(impl);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function seedVault(cardIds: string[]) {
  localStorage.setItem(
    'tcg_vault_cards_pokemon',
    JSON.stringify(
      cardIds.map((id, i) => ({
        id: `v${i}`,
        card: { ...cardOf(SWSH7, id.split('-').pop() as string), id },
        purchaseDate: '2026-12-01',
        quantity: 1,
        condition: 'raw',
        purchasePrice: 0,
        costKnown: false,
        game: 'pokemon',
      }))
    )
  );
}

// A fresh copy of the service for each test: its map of requests on the wire is private, and
// a test that fails before answering its requests must not hand them to the next one.
let setTrackerService: typeof import('../setTrackerService').setTrackerService;

beforeEach(async () => {
  vi.resetModules();
  ({ setTrackerService } = await import('../setTrackerService'));
  const { cacheService } = await import('../cacheService');
  localStorage.clear();
  cacheService.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('set cards: one request per set at a time', () => {
  it('asked twice at once, a set is fetched once; each caller reads ownership when it arrives', async () => {
    const answer = deferred<Response>();
    const fetchMock = stubFetch(() => answer.promise);

    const first = setTrackerService.getSetCards('swsh7');
    const second = setTrackerService.getSetCards('swsh7');
    // The vault changes while the request is on the wire; both callers must see it.
    seedVault(['swsh7-215']);
    answer.resolve(reply({ set: SWSH7, data: [cardOf(SWSH7, '215'), cardOf(SWSH7, '1')] }));
    const results = await Promise.all([first, second]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/cards\/sets\/swsh7\/cards$/);
    for (const { set, cards } of results) {
      expect(set.id).toBe('swsh7');
      expect(cards.map((c) => [c.id, c.owned])).toEqual([
        ['swsh7-215', true],
        ['swsh7-1', false],
      ]);
    }
    // Each caller gets its own list, so one page's copy is never another's.
    expect(results[0].cards).not.toBe(results[1].cards);
  });

  it('two sets asked at once are two requests, and neither caller gets the other set', async () => {
    const answers = new Map<string, ReturnType<typeof deferred<Response>>>();
    const fetchMock = stubFetch((url) => {
      const answer = deferred<Response>();
      answers.set(url.replace(/.*\/sets\/([^/]+)\/cards$/, '$1'), answer);
      return answer.promise;
    });

    const swsh7 = setTrackerService.getSetCards('swsh7');
    const base1 = setTrackerService.getSetCards('base1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The second set answers first.
    answers.get('base1')!.resolve(reply({ set: BASE1, data: [cardOf(BASE1, '4')] }));
    answers.get('swsh7')!.resolve(reply({ set: SWSH7, data: [cardOf(SWSH7, '215')] }));

    expect((await swsh7).set.id).toBe('swsh7');
    expect((await swsh7).cards.map((c) => c.id)).toEqual(['swsh7-215']);
    expect((await base1).set.id).toBe('base1');
    expect((await base1).cards.map((c) => c.id)).toEqual(['base1-4']);
  });

  it('a failed request fails everyone who waited on it and is never handed to a later caller', async () => {
    const answers = [
      reply({ error: 'busy' }, 503),
      reply({ set: SWSH7, data: [cardOf(SWSH7, '215')] }),
    ];
    const fetchMock = stubFetch(async () => answers.shift()!);

    const first = setTrackerService.getSetCards('swsh7');
    const second = setTrackerService.getSetCards('swsh7');
    await expect(first).rejects.toThrow('API 503');
    await expect(second).rejects.toThrow('API 503');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const again = await setTrackerService.getSetCards('swsh7');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(again.cards.map((c) => c.id)).toEqual(['swsh7-215']);
  });
});

describe('scope history: one request per question at a time', () => {
  it('the same question asked twice at once is sent once', async () => {
    const answer = deferred<Response>();
    const fetchMock = stubFetch(() => answer.promise);

    const first = setTrackerService.getScopeHistory('swsh7', '90d', NUMBERED_SCOPE, null);
    const second = setTrackerService.getScopeHistory('swsh7', '90d', NUMBERED_SCOPE, null);
    answer.resolve(reply(HISTORY));

    await expect(first).resolves.toEqual(HISTORY);
    await expect(second).resolves.toEqual(HISTORY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/\/api\/cards\/sets\/swsh7\/scope-history$/),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ range: '90d', basketSlotIds: null }),
      })
    );
  });

  it('another set, range, scope, basket or game is its own request with its own answer', async () => {
    const fetchMock = stubFetch(async (url, init) =>
      reply({ ...HISTORY, asked: `${url} ${String(init?.body)}` })
    );

    const answers = await Promise.all([
      setTrackerService.getScopeHistory('swsh7', '90d', NUMBERED_SCOPE, null),
      setTrackerService.getScopeHistory('swsh6', '90d', NUMBERED_SCOPE, null),
      setTrackerService.getScopeHistory('swsh7', '30d', NUMBERED_SCOPE, null),
      setTrackerService.getScopeHistory('swsh7', '90d', MASTER_SCOPE, null),
      setTrackerService.getScopeHistory('swsh7', '90d', NUMBERED_SCOPE, ['swsh7-1::primary']),
      setTrackerService.getScopeHistory('swsh7', '90d', NUMBERED_SCOPE, null, 'onepiece'),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(answers.map((a) => (a as SetScopeHistory & { asked: string }).asked)).toEqual(
      fetchMock.mock.calls.map(([url, init]) => `${url} ${String(init?.body)}`)
    );
    expect(new Set(answers.map((a) => (a as SetScopeHistory & { asked: string }).asked)).size).toBe(
      6
    );
  });

  it('nothing is kept: after a failure, and after an answer, the same question is asked again', async () => {
    const answers = [reply({ error: 'busy' }, 503), reply(HISTORY), reply(HISTORY)];
    const fetchMock = stubFetch(async () => answers.shift()!);
    const ask = () => setTrackerService.getScopeHistory('swsh7', '90d', NUMBERED_SCOPE, null);

    await expect(ask()).rejects.toThrow('API 503');
    await expect(ask()).resolves.toEqual(HISTORY);
    await expect(ask()).resolves.toEqual(HISTORY);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
