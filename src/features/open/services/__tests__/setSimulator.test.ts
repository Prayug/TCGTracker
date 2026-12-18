import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OnePieceCard, OnePieceSet } from '../../../../types/onepiece';
import { BOXES_PER_CASE, buildOddsRows, getSetConfig } from '../../data/setConfigs';
import type { OpRarity, OpenedPack } from '../../types';
import { OnePiecePackService, SET_REQUEST_TIMEOUT_MS, SetSimError } from '../onePiecePackService';
import { fanCardsForPack, seededRng, softCount } from '../packOdds';

/** An invented OP-06-shaped set: enough of every rarity for the engine to deal from. */
const RARITY_COUNTS: Array<[rarity: string, count: number, price: number | null]> = [
  ['C', 45, 0.1],
  ['UC', 30, 0.25],
  ['R', 26, 0.6],
  ['L', 6, 1.5],
  ['SR', 10, 4],
  ['SEC', 2, 30],
];

function syntheticSet(): OnePieceCard[] {
  const cards: OnePieceCard[] = [];
  let n = 0;
  const add = (name: string, rarity: string, price: number | null) => {
    n += 1;
    cards.push({
      id: `OP06-${String(n).padStart(3, '0')}`,
      name,
      number: `OP06-${String(n).padStart(3, '0')}`,
      rarity,
      marketPrice: price ?? undefined,
      images: { small: '', large: '' },
    } as unknown as OnePieceCard);
  };
  for (const [rarity, count, price] of RARITY_COUNTS) {
    for (let i = 0; i < count; i++) add(`Test ${rarity} ${i + 1}`, rarity, price);
  }
  // Parallels and chase treatments are told apart by their printed names.
  for (let i = 0; i < 12; i++) add(`Test SR ${i + 1} (Parallel)`, 'SR', 25);
  for (let i = 0; i < 4; i++) add(`Test L ${i + 1} (Parallel)`, 'L', 40);
  for (let i = 0; i < 6; i++) add(`Test Reprint ${i + 1} (SP)`, 'SR', 120);
  add('Test Treasure 1 (Treasure Rare)', 'SR', 300);
  add('Test SEC 1 (Super Alternate Art)', 'SEC', 900);
  return cards;
}

const DON_CARDS = [
  { id: 'DON-001', name: 'DON!! Card (Test)', number: 'DON-001', rarity: 'DON!!', images: {} },
] as unknown as OnePieceCard[];

function setup(options: { hang?: boolean; fail?: number } = {}) {
  const requests: string[] = [];
  let clock = Date.parse('2026-12-01T10:00:00.000Z');
  let seeds = 0;
  let failures = options.fail ?? 0;
  const store = new Map<string, string>();
  const cards = syntheticSet();
  const service = new OnePiecePackService({
    api: {
      getSets: async () => [{ id: 'OP-06', name: 'Wings of the Captain' }] as OnePieceSet[],
      getSetCards: (setId: string) => {
        requests.push(setId);
        if (options.hang) return new Promise<OnePieceCard[]>(() => undefined);
        if (failures > 0) {
          failures -= 1;
          return Promise.reject(new Error('API 500'));
        }
        if (setId.startsWith('DON')) return Promise.resolve(DON_CARDS);
        return Promise.resolve(setId.replace('-', '') === 'OP06' ? cards : []);
      },
    },
    now: () => clock,
    randomSeed: () => `seed-${String(++seeds).padStart(3, '0')}`,
    storage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => void store.set(key, value),
      removeItem: (key) => void store.delete(key),
    },
  });
  return {
    service,
    requests,
    store,
    advanceClock: (ms: number) => {
      clock += ms;
    },
  };
}

const failure = async (work: Promise<unknown>): Promise<SetSimError> => {
  try {
    await work;
  } catch (error) {
    return error as SetSimError;
  }
  throw new Error('expected the opening to fail');
};

const cardIds = (packs: OpenedPack[]) =>
  packs.map((pack) => fanCardsForPack(pack).map((card) => card.id));

/** The rarity that decided each pack: its last card, the hit slot. */
function hitCounts(packs: OpenedPack[]): Partial<Record<OpRarity, number>> {
  const counts: Partial<Record<OpRarity, number>> = {};
  for (const pack of packs) {
    const hit = pack.cards[pack.cards.length - 1];
    counts[hit.rarity] = (counts[hit.rarity] ?? 0) + 1;
  }
  return counts;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a seeded One Piece booster box', () => {
  it('holds 24 packs of 12 cards whose contents add up', async () => {
    const { service } = setup();
    const opening = service.createOpening('box', 'OP-06');
    const result = await service.resolveOpening(opening);
    if (result.kind !== 'box') throw new Error('expected a box');
    const { session } = result;

    expect(session.packs).toHaveLength(24);
    for (const pack of session.packs) {
      expect(pack.cards).toHaveLength(12);
      const rarities = pack.cards.map((card) => card.rarity);
      expect(rarities.slice(0, 7).every((rarity) => rarity === 'C')).toBe(true);
      expect(rarities.slice(7, 10).every((rarity) => rarity === 'UC')).toBe(true);
      expect(rarities[10]).toBe('R');
    }
    // Exactly one DON!! card per box, as the rates table says.
    expect(session.packs.filter((pack) => pack.donCard).length).toBe(1);

    // The session's hits and value are the sum of its packs, to the cent.
    const chase = session.packs.flatMap((pack) => pack.cards.filter((card) => card.isChase));
    expect(session.hits.map((card) => card.id).sort()).toEqual(chase.map((card) => card.id).sort());
    const cents = session.packs
      .flatMap((pack) => fanCardsForPack(pack))
      .reduce((sum, card) => sum + Math.round((card.marketPrice ?? 0) * 100), 0);
    expect(Math.round(session.totalValue * 100)).toBe(cents);
    expect(session.openedAt).toBe(opening.createdAt);
  });

  it('is the same box every time it is asked for, and a different box for a new opening', async () => {
    const first = setup();
    const second = setup();
    const a = await first.service.resolveOpening(first.service.createOpening('box', 'OP-06'));
    // A second, independent service with the same seed and the same cards.
    const b = await second.service.resolveOpening(second.service.createOpening('box', 'OP-06'));
    if (a.kind !== 'box' || b.kind !== 'box') throw new Error('expected boxes');
    expect(cardIds(b.session.packs)).toEqual(cardIds(a.session.packs));

    const other = await first.service.resolveOpening(first.service.createOpening('box', 'OP-06'));
    if (other.kind !== 'box') throw new Error('expected a box');
    expect(cardIds(other.session.packs)).not.toEqual(cardIds(a.session.packs));
  });
});

describe('a seeded bulk simulation', () => {
  it('reconciles with the rates the page shows, within three standard errors', async () => {
    const { service } = setup();
    const cfg = getSetConfig('OP-06')!;
    const boxes: OpenedPack[][] = [];
    // 100 openings of 48 boxes: 4,800 boxes, 115,200 packs, all from fixed seeds.
    for (let i = 0; i < 100; i++) {
      const result = await service.resolveOpening(service.createOpening('bulk', 'OP-06', 48));
      if (result.kind !== 'bulk') throw new Error('expected a bulk opening');
      expect(result.session.boxCount).toBe(48);
      expect(result.session.packCount).toBe(48 * 24);
      expect(result.session.isCase).toBe(false);
      for (const box of result.session.boxes) boxes.push(box.packs);
    }
    const packs = boxes.flat();
    expect(packs).toHaveLength(4800 * 24);
    const counts = hitCounts(packs);
    const perBox = (rarity: OpRarity) => (counts[rarity] ?? 0) / boxes.length;

    const rows = buildOddsRows(cfg, { count: 1 });
    const shownPerPack = (label: string) => {
      const row = rows.find((entry) => entry.label === label);
      if (!row || row.perPack == null) throw new Error(`no per-pack rate shown for ${label}`);
      return row.perPack / 100;
    };

    // Tolerance: three standard errors of the per-box mean over 4,800 boxes,
    // from each count's own variance. Leaders, Super Rares and Alt Arts are a
    // fixed count with ±1 noise 15% of the time (variance 0.15). The rest are
    // a yes-or-no per box (variance p(1-p)), plus the same noise when they hit.
    const boxesOpened = boxes.length;
    const threeSe = (variance: number) => 3 * Math.sqrt(variance / boxesOpened);
    const bernoulli = (p: number) => p * (1 - p);
    const expected: Array<[label: string, rarity: OpRarity, variance: number]> = [
      ['Leader', 'L', 0.15],
      ['Super Rare', 'SR', 0.15],
      ['Alternate Art', 'AA', 0.15],
      ['Leader Alternate Art', 'LAA', bernoulli(1 / 3) + 0.15 / 3],
      ['Secret Rare', 'SEC', bernoulli(2 / 3) + (0.15 * 2) / 3],
      ['Special Rare', 'SP', bernoulli(2 / 12)],
      ['Treasure Rare', 'TR', bernoulli(1 / 12)],
      ['Manga / Super Alt Art', 'MANGA', bernoulli(1 / 60)],
    ];
    for (const [label, rarity, variance] of expected) {
      const shownPerBox = shownPerPack(label) * cfg.boxPacks;
      expect(counts[rarity] ?? 0, `${label} was pulled at all`).toBeGreaterThan(0);
      expect(Math.abs(perBox(rarity) - shownPerBox), `${label} per box`).toBeLessThan(
        threeSe(variance)
      );
    }
    // The fractional rates are the ones the old clipped noise inflated: a
    // third of a Leader Alt Art per box used to come out near 0.383.
    expect(shownPerPack('Leader Alternate Art') * cfg.boxPacks).toBeCloseTo(1 / 3, 10);
    expect(shownPerPack('Secret Rare') * cfg.boxPacks).toBeCloseTo(2 / 3, 10);

    // Every pack has exactly one hit slot, so the counts add up to the packs.
    const total = Object.values(counts).reduce((sum, n) => sum + (n ?? 0), 0);
    expect(total).toBe(packs.length);
    // One DON!! per box across the whole run.
    expect(packs.filter((pack) => pack.donCard).length).toBe(boxes.length);
  }, 120_000);

  it('rolls single packs at the per-pack rates shown, within three standard errors', async () => {
    const { service } = setup();
    const cfg = getSetConfig('OP-06')!;
    const packs: OpenedPack[] = [];
    const n = 20_000;
    for (let i = 0; i < n; i++) {
      const result = await service.resolveOpening(service.createOpening('pack', 'OP-06'));
      if (result.kind !== 'pack') throw new Error('expected a pack');
      packs.push(result.pack);
    }
    const counts = hitCounts(packs);
    const rows = buildOddsRows(cfg, { count: 1 });
    for (const [label, rarity] of [
      ['Leader', 'L'],
      ['Super Rare', 'SR'],
      ['Alternate Art', 'AA'],
      ['Leader Alternate Art', 'LAA'],
      ['Secret Rare', 'SEC'],
    ] as Array<[string, OpRarity]>) {
      const p = (rows.find((row) => row.label === label)?.perPack ?? NaN) / 100;
      const standardError = Math.sqrt((p * (1 - p)) / n);
      const observed = (counts[rarity] ?? 0) / n;
      expect(Math.abs(observed - p), `${label} per pack`).toBeLessThan(3 * standardError);
    }
  }, 120_000);

  it('opens a case as twelve boxes', async () => {
    const { service } = setup();
    const result = await service.resolveOpening(
      service.createOpening('bulk', 'OP-06', BOXES_PER_CASE)
    );
    if (result.kind !== 'bulk') throw new Error('expected a bulk opening');
    expect(result.session.isCase).toBe(true);
    expect(result.session.boxes).toHaveLength(12);
    expect(result.session.packCount).toBe(288);
    const value = result.session.boxes.reduce((sum, box) => sum + box.totalValue, 0);
    expect(result.session.totalValue).toBeCloseTo(value, 6);
    expect(result.session.hits.length).toBe(
      result.session.boxes.reduce((sum, box) => sum + box.hits.length, 0)
    );
  });
});

describe('softCount', () => {
  it('averages the expected count for whole and fractional rates alike', () => {
    const rng = seededRng('soft-count');
    const n = 60_000;
    for (const expected of [1 / 3, 2 / 3, 1, 7]) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += softCount(expected, rng);
      // Variance is at most 0.25 + 0.15, so three standard errors is under 0.008.
      expect(Math.abs(sum / n - expected), `expected ${expected}`).toBeLessThan(0.008);
    }
  });

  it('never goes negative and stays at zero for a zero rate', () => {
    const rng = seededRng('soft-count-floor');
    for (let i = 0; i < 5000; i++) {
      expect(softCount(1 / 3, rng)).toBeGreaterThanOrEqual(0);
      expect(softCount(0, rng)).toBe(0);
    }
  });
});

describe('loading the set', () => {
  it('fetches a set once and reuses it for later rips', async () => {
    const { service, requests, advanceClock } = setup();
    await service.resolveOpening(service.createOpening('pack', 'OP-06'));
    const afterFirst = requests.length;
    expect(afterFirst).toBe(1);

    for (let i = 0; i < 5; i++) {
      await service.resolveOpening(service.createOpening('pack', 'OP-06'));
    }
    await service.getOdds('OP-06');
    expect(requests.length).toBe(afterFirst);

    // Stale after the pool's lifetime: one refresh, then reuse again.
    advanceClock(16 * 60 * 1000);
    await service.resolveOpening(service.createOpening('pack', 'OP-06'));
    await service.resolveOpening(service.createOpening('pack', 'OP-06'));
    expect(requests.length).toBe(afterFirst + 1);
  });

  it('stops waiting at the time limit when the catalog never answers', async () => {
    vi.useFakeTimers();
    const { service } = setup({ hang: true });
    const pending = failure(service.resolveOpening(service.createOpening('pack', 'OP-06')));
    await vi.advanceTimersByTimeAsync(SET_REQUEST_TIMEOUT_MS);
    const error = await pending;
    expect(error).toBeInstanceOf(SetSimError);
    expect(error.kind).toBe('timeout');
    expect(error.retryable).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('can be cancelled while it waits', async () => {
    const { service } = setup({ hang: true });
    const controller = new AbortController();
    const pending = failure(
      service.resolveOpening(service.createOpening('box', 'OP-06'), { signal: controller.signal })
    );
    controller.abort();
    const error = await pending;
    expect(error.kind).toBe('cancelled');
    expect(error.retryable).toBe(false);
  });

  it('retries a failed opening into the same packs it would have been', async () => {
    const flaky = setup({ fail: 2 });
    const opening = flaky.service.createOpening('box', 'OP-06');
    const error = await failure(flaky.service.resolveOpening(opening));
    expect(error.kind).toBe('network');
    expect(error.retryable).toBe(true);

    const retried = await flaky.service.resolveOpening(opening);
    const again = await flaky.service.resolveOpening(opening);
    expect(again).toBe(retried);

    // A service that never failed deals the identical box for the same seed.
    const steady = setup();
    const direct = await steady.service.resolveOpening(
      steady.service.createOpening('box', 'OP-06')
    );
    if (retried.kind !== 'box' || direct.kind !== 'box') throw new Error('expected boxes');
    expect(cardIds(retried.session.packs)).toEqual(cardIds(direct.session.packs));
  });

  it('refuses to show rates for a set whose cards did not load', async () => {
    const { service } = setup({ fail: 10 });
    const error = await failure(service.getOdds('OP-06'));
    expect(error.kind).toBe('network');
  });

  it('says a set is empty rather than dealing an empty pack', async () => {
    const { service } = setup();
    const error = await failure(service.resolveOpening(service.createOpening('pack', 'OP-01')));
    expect(error.kind).toBe('empty');
    expect(error.retryable).toBe(false);
  });
});

describe('saved simulated pulls', () => {
  it('are written to their own key and nowhere else', async () => {
    const { service, store } = setup();
    const result = await service.resolveOpening(service.createOpening('pack', 'OP-06'));
    if (result.kind !== 'pack') throw new Error('expected a pack');
    expect(service.savePulls(result.pack.cards, 'OP-06', 'Wings of the Captain')).toBe(true);
    expect([...store.keys()]).toEqual(['op_sim_pulls_v1']);
    expect(service.getSavedPulls()).toHaveLength(12);
    service.clearPulls();
    expect(service.getSavedPulls()).toEqual([]);
  });
});
