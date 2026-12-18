import type {
  CatalogMode,
  CatalogPack,
  DrawResponse,
  PackCatalog,
  PackDraw,
  PoolSummary,
  ResolvedPull,
} from '../types';
import { toPokemonCard } from '../../../services/tieredPackService';

/** Hand-written values for an invented pool; nothing here comes from real data. */

export const readyPool: PoolSummary = {
  status: 'ready',
  version: 'p1-pokemon-2026-12-01-testpool01',
  builtAt: '2026-12-01T09:00:00.000Z',
  pricesFrom: '2026-11-20',
  pricesTo: '2026-12-01',
  cards: 1200,
  refreshing: false,
  progress: null,
  message: null,
};

export const warmingPool: PoolSummary = {
  ...readyPool,
  status: 'warming',
  version: null,
  builtAt: null,
  cards: null,
  progress: { done: 300, total: 1200 },
};

function mode(rows: Array<[min: number, max: number, percent: number]>, known = true): CatalogMode {
  return {
    brackets: rows.map(([minCents, maxCents, configuredPercent], index) => ({
      index,
      minCents,
      maxCents,
      configuredPercent,
      candidates: known ? 40 : null,
      available: known ? true : null,
      effectivePercent: known ? configuredPercent : null,
      expectedValueCents: known ? Math.round((minCents + maxCents) / 2) : null,
    })),
    available: known ? true : null,
    expectedValueCents: known ? 2488 : null,
    beatCostPercent: known ? 28.7 : null,
    net: known ? { p10Cents: -1150, p50Cents: -520, p90Cents: 1890 } : null,
    // Real card values sit inside the outer brackets, never on their edges.
    lowestCents: known ? rows[0][0] + 43 : null,
    highestCents: known ? rows[rows.length - 1][1] - 1201 : null,
  };
}

export function starterPack(known = true): CatalogPack {
  return {
    id: 'starter-25',
    name: 'Starter Pack',
    tier: 'starter',
    priceCents: 2500,
    cardsPerPack: 1,
    description: 'A low-stakes first rip',
    modes: {
      normal: mode(
        [
          [1200, 1900, 40.6],
          [1900, 2500, 30.6],
          [2500, 5000, 25.4],
          [5000, 10000, 3],
          [10000, 25000, 0.4],
        ],
        known
      ),
      boosted: mode(
        [
          [100, 1200, 62],
          [1200, 5000, 25],
          [5000, 50000, 13],
        ],
        known
      ),
    },
  };
}

export function catalogOf(pool: PoolSummary = readyPool): PackCatalog {
  return {
    game: 'pokemon',
    pool,
    slabs: true,
    packs: [starterPack(pool.status === 'ready')],
  };
}

export function drawOf(drawId: string, overrides: Partial<PackDraw> = {}): PackDraw {
  return {
    drawId,
    packId: 'starter-25',
    mode: 'normal',
    game: 'pokemon',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...overrides,
  };
}

export function drawResponse(
  draw: PackDraw,
  overrides: { cardId?: string; name?: string; valueCents?: number; identity?: string } = {}
): DrawResponse {
  const valueCents = overrides.valueCents ?? 3125;
  const cardId = overrides.cardId ?? 'test-set-042';
  return {
    drawId: draw.drawId,
    game: draw.game,
    packId: draw.packId,
    mode: draw.mode,
    poolVersion: readyPool.version ?? '',
    pricesTo: readyPool.pricesTo,
    bracket: {
      index: 2,
      minCents: 2500,
      maxCents: 5000,
      configuredPercent: 25.4,
      effectivePercent: 25.4,
    },
    pull: {
      kind: 'raw',
      identity: overrides.identity ?? `raw:${cardId}`,
      valueCents,
      rawPriceCents: valueCents,
      grader: null,
      grade: null,
      card: {
        id: cardId,
        name: overrides.name ?? 'Glimmering Testmon',
        number: '042',
        rarity: 'Rare Holo',
        set: { id: 'test-set', name: 'Test Expansion' },
        marketPrice: valueCents / 100,
        eraBand: 'modern',
      },
    },
    repeatedBracket: false,
    replayed: false,
  };
}

export function resolvedPull(draw: PackDraw, valueCents = 3125): ResolvedPull {
  const response = drawResponse(draw, { valueCents });
  return {
    draw,
    pack: starterPack(),
    card: toPokemonCard(response.pull.card),
    kind: response.pull.kind,
    identity: response.pull.identity,
    valueCents: response.pull.valueCents,
    rawPriceCents: response.pull.rawPriceCents,
    grader: response.pull.grader,
    grade: response.pull.grade,
    bracket: response.bracket,
    poolVersion: response.poolVersion,
    pricesTo: response.pricesTo,
    repeatedBracket: response.repeatedBracket,
    openedAt: draw.createdAt,
  };
}

export function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    removeItem: (key) => void store.delete(key),
    setItem: (key, value) => void store.set(key, String(value)),
  };
}
