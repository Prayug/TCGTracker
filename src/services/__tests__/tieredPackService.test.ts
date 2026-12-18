import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_TIMEOUT_MS, DRAW_TIMEOUT_MS, TieredPackService } from '../tieredPackService';
import { PackRequestError } from '../../features/packs/types';
import {
  catalogOf,
  drawResponse,
  memoryStorage,
  starterPack,
  warmingPool,
} from '../../features/packs/__tests__/fixtures';

type Handler = (url: string, init: RequestInit) => Promise<Response>;

const json = (status: number, body: unknown): Promise<Response> =>
  Promise.resolve({ status, ok: status < 400, json: async () => body } as Response);

/** A request that never answers, like the old pool query, but honours abort. */
const hang: Handler = (_url, init) =>
  new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError'))
    );
  });

function setup(handler: Handler) {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> | null }> = [];
  let ids = 0;
  let clock = Date.parse('2026-12-01T10:00:00.000Z');
  const storage = memoryStorage();
  const service = new TieredPackService({
    fetch: ((input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({
        url: String(input),
        init,
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      });
      return handler(String(input), init);
    }) as typeof fetch,
    apiUrl: () => 'http://api.test',
    now: () => new Date(clock),
    randomId: () => `draw-${String(++ids).padStart(4, '0')}`,
    storage: () => storage,
  });
  return {
    service,
    calls,
    storage,
    advanceClock: (ms: number) => {
      clock += ms;
    },
  };
}

const failure = async (work: Promise<unknown>): Promise<PackRequestError> => {
  try {
    await work;
  } catch (error) {
    return error as PackRequestError;
  }
  throw new Error('expected the request to fail');
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a rip', () => {
  it('is one small request for one draw, never the card pool', async () => {
    const { service, calls } = setup((_url, init) =>
      json(200, drawResponse(JSON.parse(String(init.body))))
    );
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const pull = await service.resolveDraw(draw, starterPack());

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://api.test/api/packs/tiered/draw');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].body).toMatchObject({
      drawId: 'draw-0001',
      packId: 'starter-25',
      mode: 'normal',
      game: 'pokemon',
      excluded: [],
    });
    expect(calls.some((call) => call.url.includes('/api/cards/pool'))).toBe(false);
    expect(pull.valueCents).toBe(3125);
    expect(pull.card.name).toBe('Glimmering Testmon');
    expect(pull.openedAt).toBe(draw.createdAt);
  });

  it('stops waiting at the time limit when the server never answers', async () => {
    vi.useFakeTimers();
    const { service, calls } = setup(hang);
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const pending = failure(service.resolveDraw(draw, starterPack()));

    await vi.advanceTimersByTimeAsync(DRAW_TIMEOUT_MS - 1);
    expect(calls[0].init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const error = await pending;
    expect(error).toBeInstanceOf(PackRequestError);
    expect(error.kind).toBe('timeout');
    expect(error.retryable).toBe(true);
    expect(calls[0].init.signal?.aborted).toBe(true);
  });

  it('is cancelled by its signal and aborts the request', async () => {
    const { service, calls } = setup(hang);
    const controller = new AbortController();
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const pending = failure(
      service.resolveDraw(draw, starterPack(), { signal: controller.signal })
    );
    controller.abort();

    const error = await pending;
    expect(error.kind).toBe('cancelled');
    expect(error.retryable).toBe(false);
    expect(calls[0].init.signal?.aborted).toBe(true);
  });

  it('does not start a request for a signal that is already cancelled', async () => {
    const { service, calls } = setup(hang);
    const controller = new AbortController();
    controller.abort();
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const error = await failure(
      service.resolveDraw(draw, starterPack(), { signal: controller.signal })
    );
    expect(error.kind).toBe('cancelled');
    expect(calls).toHaveLength(0);
  });

  it('retries with the same draw id and records the pull once', async () => {
    let attempt = 0;
    const { service, calls } = setup((_url, init) => {
      attempt += 1;
      if (attempt === 1) return Promise.reject(new TypeError('Failed to fetch'));
      return json(200, drawResponse(JSON.parse(String(init.body))));
    });
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');

    const first = await failure(service.resolveDraw(draw, starterPack()));
    expect(first.kind).toBe('network');
    expect(first.retryable).toBe(true);
    expect(service.getHistory('pokemon').packsOpened).toBe(0);

    const second = await service.resolveDraw(draw, starterPack());
    const replay = await service.resolveDraw(draw, starterPack());

    expect(calls.map((call) => call.body?.drawId)).toEqual(['draw-0001', 'draw-0001', 'draw-0001']);
    expect(replay.card.id).toBe(second.card.id);
    expect(replay.valueCents).toBe(second.valueCents);
    const history = service.getHistory('pokemon');
    expect(history.packsOpened).toBe(1);
    expect(history.totalSpent).toBe(25);
    expect(history.totalValue).toBe(31.25);
    expect(history.totalProfit).toBe(6.25);
  });

  it('reports a warming pool with the wait the server asked for', async () => {
    const { service } = setup(() =>
      json(503, { error: 'pool_warming', retryAfterMs: 1500, pool: warmingPool })
    );
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const error = await failure(service.resolveDraw(draw, starterPack()));
    expect(error.kind).toBe('warming');
    expect(error.retryable).toBe(true);
    expect(error.details.retryAfterMs).toBe(1500);
    expect(error.details.pool?.progress).toEqual({ done: 300, total: 1200 });
  });

  it('reports an empty pack as final rather than substituting a card', async () => {
    const { service } = setup(() => json(409, { error: 'pack_empty' }));
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const error = await failure(service.resolveDraw(draw, starterPack()));
    expect(error.kind).toBe('empty');
    expect(error.retryable).toBe(false);
    expect(service.getHistory('pokemon').packsOpened).toBe(0);
  });

  it('rejects an answer that belongs to a different draw', async () => {
    const { service } = setup((_url, init) =>
      json(200, { ...drawResponse(JSON.parse(String(init.body))), drawId: 'someone-elses-draw' })
    );
    const draw = service.createDraw('starter-25', 'normal', 'pokemon');
    const error = await failure(service.resolveDraw(draw, starterPack()));
    expect(error.kind).toBe('server');
    expect(service.getHistory('pokemon').packsOpened).toBe(0);
  });

  it('tells the server which cards this session already pulled', async () => {
    let n = 0;
    const { service, calls } = setup((_url, init) => {
      n += 1;
      return json(
        200,
        drawResponse(JSON.parse(String(init.body)), {
          cardId: `test-set-00${n}`,
          identity: `raw:test-set-00${n}`,
        })
      );
    });
    await service.resolveDraw(service.createDraw('starter-25', 'normal', 'pokemon'), starterPack());
    await service.resolveDraw(service.createDraw('starter-25', 'normal', 'pokemon'), starterPack());
    await service.resolveDraw(service.createDraw('starter-25', 'normal', 'pokemon'), starterPack());

    expect(calls[1].body?.excluded).toEqual(['raw:test-set-001']);
    expect(calls[2].body?.excluded).toEqual(['raw:test-set-001', 'raw:test-set-002']);

    service.resetSession('pokemon');
    await service.resolveDraw(service.createDraw('starter-25', 'normal', 'pokemon'), starterPack());
    expect(calls[3].body?.excluded).toEqual([]);
  });

  it('keeps each game’s history apart', async () => {
    const { service } = setup((_url, init) =>
      json(200, drawResponse(JSON.parse(String(init.body))))
    );
    await service.resolveDraw(
      service.createDraw('starter-25', 'normal', 'onepiece'),
      starterPack()
    );
    expect(service.getHistory('onepiece').packsOpened).toBe(1);
    expect(service.getHistory('pokemon').packsOpened).toBe(0);
  });
});

describe('the pack catalog', () => {
  it('stops waiting at the time limit', async () => {
    vi.useFakeTimers();
    const { service } = setup(hang);
    const pending = failure(service.getCatalog('pokemon'));
    await vi.advanceTimersByTimeAsync(CATALOG_TIMEOUT_MS);
    expect((await pending).kind).toBe('timeout');
  });

  it('is reused while fresh and fetched again once stale', async () => {
    const { service, calls, advanceClock } = setup(() => json(200, catalogOf()));
    await service.getCatalog('pokemon');
    await service.getCatalog('pokemon');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://api.test/api/packs/tiered?game=pokemon');

    advanceClock(61_000);
    await service.getCatalog('pokemon');
    expect(calls).toHaveLength(2);
  });

  it('is not reused while the pool is still warming', async () => {
    const { service, calls } = setup(() => json(200, catalogOf(warmingPool)));
    const first = await service.getCatalog('pokemon');
    expect(first.pool.status).toBe('warming');
    expect(first.packs[0].modes.normal.expectedValueCents).toBeNull();
    await service.getCatalog('pokemon');
    expect(calls).toHaveLength(2);
  });

  it('fails on a server error instead of showing an empty shop', async () => {
    const { service } = setup(() => json(500, { error: 'boom' }));
    const error = await failure(service.getCatalog('pokemon'));
    expect(error.kind).toBe('server');
    expect(service.cachedCatalog('pokemon')).toBeNull();
  });
});
