import { describe, expect, it, vi } from 'vitest';
import { fetchMoneyFlow } from '../moneyFlowApi';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

const market = (status: string) => ({
  status,
  bases: { raw: null, psa10: null },
  dataVersion: null,
  computedAt: null,
  computeMs: null,
  refresh: {
    inProgress: status === 'computing',
    retryAfterMs: status === 'computing' ? 3000 : null,
  },
});

const ask = (response: Response | Error) => {
  const fetchImpl = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
  return { fetchImpl, result: fetchMoneyFlow({ days: 7, game: 'pokemon' }, { fetchImpl }) };
};

describe('fetchMoneyFlow', () => {
  it('sends game and window', async () => {
    const fetchImpl = vi.fn(async () => json(202, { market: market('computing') }));
    await fetchMoneyFlow({ days: 30, game: 'onepiece' }, { fetchImpl: fetchImpl as never });
    const url = String(fetchImpl.mock.calls[0][0]);
    expect(url).toContain('days=30');
    expect(url).toContain('game=onepiece');
  });

  it('reads 202 as still building, with the wait the server asked for', async () => {
    const { result } = ask(
      json(202, { days: 7, date: null, market: market('computing') }, { 'Retry-After': '5' })
    );
    await expect(result).resolves.toMatchObject({
      data: null,
      computing: true,
      failure: null,
      retryAfterMs: 5000,
    });
  });

  it('returns the overview with its market state', async () => {
    const { result } = ask(
      json(200, { days: 7, date: '2026-03-20', headline: {}, summary: {}, market: market('stale') })
    );
    const got = await result;
    expect(got.data?.date).toBe('2026-03-20');
    expect(got.market?.status).toBe('stale');
    expect(got.failure).toBeNull();
  });

  it('reads an unsupported game as its own outcome', async () => {
    const { result } = ask(json(200, { days: 7, date: null, market: market('unsupported') }));
    await expect(result).resolves.toMatchObject({ data: null, unsupported: true, failure: null });
  });

  it.each([
    [429, 'rate_limited'],
    [530, 'offline'],
    [503, 'offline'],
    [500, 'server'],
  ])('reads HTTP %i as %s', async (status, kind) => {
    const { result } = ask(json(status, { error: 'x' }, { 'Retry-After': '30' }));
    await expect(result).resolves.toMatchObject({
      data: null,
      failure: { kind, status, retryAfterMs: 30_000 },
    });
  });

  it('reads a network failure as offline and a body without an overview as a server error', async () => {
    await expect(ask(new TypeError('Failed to fetch')).result).resolves.toMatchObject({
      failure: { kind: 'offline', status: null },
    });
    await expect(ask(json(200, { days: 7 })).result).resolves.toMatchObject({
      data: null,
      failure: { kind: 'server' },
    });
  });

  it('gives up after the timeout and says so', async () => {
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
      })) as unknown as typeof fetch;
    const got = await fetchMoneyFlow({ days: 7, game: 'pokemon' }, { fetchImpl, timeoutMs: 5 });
    expect(got.failure?.kind).toBe('timeout');
  });

  it('rejects only when the caller aborts', async () => {
    const controller = new AbortController();
    const fetchImpl = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
      })) as unknown as typeof fetch;
    const pending = fetchMoneyFlow(
      { days: 7, game: 'pokemon' },
      { fetchImpl, signal: controller.signal }
    );
    controller.abort();
    await expect(pending).rejects.toBeDefined();
  });
});
