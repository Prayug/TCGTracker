/**
 * Reviewer's attacks on "a retry must not reroll". A retry carries the same
 * draw id, but the request around it can change: the session list may have
 * grown, the server may have lost its replay memory, or a buggy client may
 * reuse the id for another pack or mode. None of these may hand back a
 * different pull for the same rip, or a pull from outside the pack's brackets.
 */
import { findPack, PACK_DEFINITIONS } from '../packConfig';
import { buildPoolIndex, computePackOdds, PackPoolEntry } from '../packDraw';
import { PackDrawService, DrawRequest } from '../packDrawService';
import type { LoadedPool, PackPoolService, PoolState } from '../packPool';

const starter = findPack('starter-25')!;
const bronze = findPack('bronze-50')!;

function entry(n: number, priceCents: number): PackPoolEntry {
  return {
    identity: `testset|${n}|card${n}`,
    cardId: `test-${n}`,
    name: `Test Card ${n}`,
    setId: 'test',
    setName: 'Test Set',
    number: String(n),
    rarity: 'Rare',
    imageSmall: 'https://img.test/small.png',
    imageLarge: 'https://img.test/large.png',
    priceCents,
    psa10Cents: null,
    band: 'modern',
    priceDate: '2026-12-05',
  };
}

/** Three cards inside every bracket of every pack, in both modes. */
function fullPool(): LoadedPool {
  const prices = new Set<number>();
  for (const pack of PACK_DEFINITIONS) {
    for (const mode of ['normal', 'boosted'] as const) {
      for (const bracket of pack.brackets[mode]) {
        const span = bracket.maxCents - bracket.minCents;
        prices.add(bracket.minCents);
        prices.add(bracket.minCents + Math.floor(span / 2));
        prices.add(bracket.maxCents - 1);
      }
    }
  }
  const entries = [...prices].sort((a, b) => a - b).map((price, i) => entry(i + 1, price));
  return {
    game: 'pokemon',
    version: 'retry-pool-1',
    builtAt: '2026-12-05T00:00:00.000Z',
    pricesFrom: '2026-12-05',
    pricesTo: '2026-12-05',
    entries,
    index: buildPoolIndex(entries, false),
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

const now = () => new Date('2026-12-05T12:00:00.000Z');

function request(overrides: Partial<DrawRequest> = {}): DrawRequest {
  return {
    drawId: 'retry-draw-0001',
    game: 'pokemon',
    packId: starter.id,
    mode: 'normal',
    excluded: [],
    ...overrides,
  };
}

async function okBody(draws: PackDrawService, req: DrawRequest) {
  const result = await draws.draw(req);
  if (result.status !== 'ok') throw new Error(`expected a pull, got ${result.status}`);
  return result.body;
}

describe('retrying a draw', () => {
  it('replays the first pull even when the retry sends a longer session list', async () => {
    const draws = new PackDrawService(poolsFor(fullPool()), { now });
    const first = await okBody(draws, request());
    // The first answer was lost on the way; meanwhile the client's session
    // list happens to include the very card that was drawn.
    const retry = await okBody(draws, request({ excluded: [first.pull.identity] }));
    expect(retry.replayed).toBe(true);
    expect(retry.pull.identity).toBe(first.pull.identity);
    expect(retry.pull.valueCents).toBe(first.pull.valueCents);
    expect(retry.bracket).toEqual(first.bracket);
  });

  it('rolls the same pull again from the seed after the server forgot it', async () => {
    const pool = fullPool();
    const before = await okBody(new PackDrawService(poolsFor(pool), { now }), request());
    // A restarted server has no replay memory, only the same pool and draw id.
    const after = await okBody(new PackDrawService(poolsFor(pool), { now }), request());
    expect(after.replayed).toBe(false);
    expect(after.pull.identity).toBe(before.pull.identity);
    expect(after.pull.valueCents).toBe(before.pull.valueCents);
  });

  it('never hands one pack’s pull to another pack or mode that reuses the draw id', async () => {
    const draws = new PackDrawService(poolsFor(fullPool()), { now });
    await okBody(draws, request());
    for (const [pack, mode] of [
      [bronze, 'normal'],
      [starter, 'boosted'],
    ] as const) {
      const body = await okBody(draws, request({ packId: pack.id, mode }));
      expect(body.replayed).toBe(false);
      expect(body.packId).toBe(pack.id);
      expect(body.mode).toBe(mode);
      const rows = pack.brackets[mode];
      const top = Math.max(...rows.map((row) => row.maxCents));
      const inside = rows.some(
        (row) =>
          body.pull.valueCents >= row.minCents &&
          (row.maxCents === top
            ? body.pull.valueCents <= row.maxCents
            : body.pull.valueCents < row.maxCents)
      );
      expect(inside).toBe(true);
    }
  });

  it('keeps every pull inside the bracket it reports, over many draws', async () => {
    const draws = new PackDrawService(poolsFor(fullPool()), { now });
    for (const pack of PACK_DEFINITIONS) {
      for (const mode of ['normal', 'boosted'] as const) {
        const top = Math.max(...pack.brackets[mode].map((row) => row.maxCents));
        for (let i = 0; i < 120; i += 1) {
          const body = await okBody(
            draws,
            request({ drawId: `sweep-${pack.id}-${mode}-${i}`, packId: pack.id, mode })
          );
          const { minCents, maxCents } = body.bracket;
          expect(body.pull.valueCents).toBeGreaterThanOrEqual(minCents);
          if (maxCents === top) expect(body.pull.valueCents).toBeLessThanOrEqual(maxCents);
          else expect(body.pull.valueCents).toBeLessThan(maxCents);
        }
      }
    }
  });
});
