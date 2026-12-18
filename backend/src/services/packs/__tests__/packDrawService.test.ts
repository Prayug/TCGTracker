/**
 * A draw must not wait on anything outside the warm pool. Card art that the
 * pool does not store is looked up through the set catalog, which can sit on a
 * slow provider: the pull answers without art rather than hold the rip.
 */
import { findPack } from '../packConfig';
import { buildPoolIndex, computePackOdds, PackPoolEntry } from '../packDraw';
import { IMAGE_LOOKUP_TIMEOUT_MS, PackDrawService } from '../packDrawService';
import type { LoadedPool, PackPoolService, PoolState } from '../packPool';

const starter = findPack('starter-25')!;

function entry(n: number, priceCents: number, image: string | null): PackPoolEntry {
  return {
    identity: `evolvingskies|${n}|testcard${n}`,
    cardId: `swsh7-${n}`,
    name: `Test Card ${n}`,
    setId: 'swsh7',
    setName: 'Evolving Skies',
    number: String(n),
    rarity: 'Rare',
    imageSmall: image,
    imageLarge: image,
    priceCents,
    psa10Cents: null,
    band: 'modern',
    priceDate: '2026-12-05',
  };
}

/** One card in every normal Starter bracket; none of them has stored art. */
function poolWithoutArt(): LoadedPool {
  const entries = starter.brackets.normal.map((bracket, i) => entry(i + 1, bracket.minCents, null));
  return {
    game: 'pokemon',
    version: 'test-pool-1',
    builtAt: '2026-12-05T00:00:00.000Z',
    pricesFrom: '2026-12-05',
    pricesTo: '2026-12-05',
    entries,
    index: buildPoolIndex(entries, true),
  };
}

function poolsFor(pool: LoadedPool): PackPoolService {
  const state: PoolState = { status: 'ready', pool, refreshing: false };
  const stub: Pick<PackPoolService, 'getState' | 'whenReady' | 'odds'> = {
    getState: async () => state,
    whenReady: async () => state,
    odds: (loaded, pack, mode) => computePackOdds(loaded.index, pack, mode),
  };
  return stub as PackPoolService;
}

const request = {
  drawId: 'draw-0001-abcdef',
  game: 'pokemon' as const,
  packId: starter.id,
  mode: 'normal' as const,
  excluded: [],
};

describe('card art during a draw', () => {
  afterEach(() => jest.useRealTimers());

  it('answers without art when the art lookup never returns, inside the art time limit', async () => {
    jest.useFakeTimers();
    let lookups = 0;
    const draws = new PackDrawService(poolsFor(poolWithoutArt()), {
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      resolveImages: () => {
        lookups += 1;
        return new Promise(() => undefined);
      },
    });

    let settled: Awaited<ReturnType<PackDrawService['draw']>> | null = null;
    void draws.draw(request).then((result) => {
      settled = result;
    });

    await jest.advanceTimersByTimeAsync(IMAGE_LOOKUP_TIMEOUT_MS - 1);
    expect(settled).toBeNull();
    await jest.advanceTimersByTimeAsync(1);

    expect(lookups).toBe(1);
    expect(settled).not.toBeNull();
    const result = settled!;
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.body.pull.card.images).toBeUndefined();
    // The pull itself is unaffected: a card from inside the rolled bracket.
    expect(result.body.pull.valueCents).toBeGreaterThanOrEqual(result.body.bracket.minCents);
    expect(result.body.pull.valueCents).toBeLessThanOrEqual(result.body.bracket.maxCents);
  });

  it('keeps the limit short enough to sit well inside the client’s ten-second draw limit', () => {
    expect(IMAGE_LOOKUP_TIMEOUT_MS).toBeGreaterThan(0);
    expect(IMAGE_LOOKUP_TIMEOUT_MS).toBeLessThanOrEqual(1500);
  });

  it('uses art that arrives in time and leaves the timer cleared', async () => {
    jest.useFakeTimers();
    const draws = new PackDrawService(poolsFor(poolWithoutArt()), {
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      resolveImages: async (card) => ({ small: `https://img.test/${card.number}.png` }),
    });

    const result = await draws.draw(request);

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.body.pull.card.images?.small).toMatch(/^https:\/\/img\.test\/\d+\.png$/);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('treats a failed art lookup as no art, never as a failed draw', async () => {
    const draws = new PackDrawService(poolsFor(poolWithoutArt()), {
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      resolveImages: async () => {
        throw new Error('set catalog unavailable');
      },
    });

    const result = await draws.draw(request);

    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.body.pull.card.images).toBeUndefined();
  });

  it('does not look art up at all when the pool already stores it', async () => {
    const pool = poolWithoutArt();
    const withArt = pool.entries.map((item) => ({
      ...item,
      imageSmall: `https://img.test/${item.number}.png`,
      imageLarge: null,
    }));
    let lookups = 0;
    const draws = new PackDrawService(
      poolsFor({ ...pool, entries: withArt, index: buildPoolIndex(withArt, true) }),
      {
        now: () => new Date('2026-12-05T12:00:00.000Z'),
        resolveImages: async () => {
          lookups += 1;
          return undefined;
        },
      }
    );

    const result = await draws.draw(request);

    expect(lookups).toBe(0);
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.body.pull.card.images).toEqual({
      small: expect.stringMatching(/^https:\/\/img\.test\//),
      large: expect.stringMatching(/^https:\/\/img\.test\//),
    });
  });

  it('gives a retry the same pull, art or no art', async () => {
    jest.useFakeTimers();
    const draws = new PackDrawService(poolsFor(poolWithoutArt()), {
      now: () => new Date('2026-12-05T12:00:00.000Z'),
      resolveImages: () => new Promise(() => undefined),
    });

    const first = draws.draw(request);
    await jest.advanceTimersByTimeAsync(IMAGE_LOOKUP_TIMEOUT_MS);
    const a = await first;
    const b = await draws.draw(request);

    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    if (a.status !== 'ok' || b.status !== 'ok') return;
    expect(b.body.pull.identity).toBe(a.body.pull.identity);
    expect(b.body.pull.valueCents).toBe(a.body.pull.valueCents);
    expect(b.body.replayed).toBe(true);
  });
});
