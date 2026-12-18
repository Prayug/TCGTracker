import { findPack, ODDS_SCALE, PackDefinition, PackMode } from '../packConfig';
import {
  bracketCandidates,
  bracketContains,
  buildPoolIndex,
  computePackOdds,
  drawPull,
  PackPoolEntry,
  PackPoolIndex,
  seededRng,
} from '../packDraw';

const starter = findPack('starter-25')!;

function card(
  identity: string,
  priceCents: number,
  extra: Partial<Pick<PackPoolEntry, 'psa10Cents' | 'band'>> = {}
): PackPoolEntry {
  return {
    identity,
    cardId: `id-${identity}`,
    name: `Card ${identity}`,
    setId: 'set1',
    setName: 'Test Set',
    number: identity,
    rarity: null,
    imageSmall: null,
    imageLarge: null,
    priceCents,
    psa10Cents: extra.psa10Cents ?? null,
    band: extra.band ?? 'modern',
    priceDate: '2026-12-01',
  };
}

/** A pool with several cards in every Starter bracket, spread over two eras. */
function fullStarterPool(): PackPoolEntry[] {
  const entries: PackPoolEntry[] = [];
  starter.brackets.normal.forEach((bracket, b) => {
    const span = bracket.maxCents - bracket.minCents;
    for (let i = 0; i < 6; i++) {
      const price = bracket.minCents + Math.floor((span * i) / 6);
      entries.push(card(`n${b}-${i}`, price, { band: i % 3 === 0 ? 'vintage' : 'modern' }));
    }
  });
  return entries;
}

interface Tally {
  brackets: number[];
  values: number[];
  outOfBracket: number;
}

/** Open `n` packs with the fixed seeds `${label}-0 … ${label}-(n-1)`. */
function simulate(
  index: PackPoolIndex,
  pack: PackDefinition,
  mode: PackMode,
  n: number,
  label: string
): Tally {
  const rows = pack.brackets[mode];
  const tally: Tally = { brackets: rows.map(() => 0), values: [], outOfBracket: 0 };
  for (let i = 0; i < n; i++) {
    const outcome = drawPull(index, pack, mode, `${label}-${i}`);
    if (!outcome.ok) throw new Error('pack unexpectedly empty');
    tally.brackets[outcome.bracketIndex] += 1;
    tally.values.push(outcome.candidate.valueCents);
    const isTop = outcome.bracketIndex === rows.length - 1;
    if (!bracketContains(outcome.bracket, isTop, outcome.candidate.valueCents)) {
      tally.outOfBracket += 1;
    }
  }
  return tally;
}

/** Four standard errors of a proportion: a fixed seed either passes or fails for good. */
function proportionTolerance(p: number, n: number): number {
  return 4 * Math.sqrt((p * (1 - p)) / n) + 1e-9;
}

describe('bracket endpoints', () => {
  const [low, next] = starter.brackets.normal;
  const top = starter.brackets.normal[starter.brackets.normal.length - 1];

  it('puts a price exactly on a boundary in the upper bracket only', () => {
    expect(low.maxCents).toBe(next.minCents);
    expect(bracketContains(low, false, low.maxCents)).toBe(false);
    expect(bracketContains(next, false, next.minCents)).toBe(true);
    expect(bracketContains(low, false, low.maxCents - 1)).toBe(true);
    expect(bracketContains(low, false, low.minCents)).toBe(true);
    expect(bracketContains(low, false, low.minCents - 1)).toBe(false);
  });

  it('includes the maximum of the top bracket and nothing above it', () => {
    expect(bracketContains(top, true, top.maxCents)).toBe(true);
    expect(bracketContains(top, true, top.maxCents + 1)).toBe(false);
  });

  it('never assigns one card to two brackets or pulls outside the listed range', () => {
    const index = buildPoolIndex(
      [
        card('below-floor', low.minCents - 1),
        card('floor', low.minCents),
        card('boundary', low.maxCents),
        card('ceiling', top.maxCents),
        card('above-ceiling', top.maxCents + 1),
      ],
      false
    );
    const rows = starter.brackets.normal;
    const membership = rows.map((bracket, i) =>
      bracketCandidates(index, bracket, i === rows.length - 1).map((c) => c.entry.identity)
    );
    expect(membership).toEqual([['floor'], ['boundary'], [], [], [], ['ceiling']]);

    const pulled = new Set<string>();
    for (let i = 0; i < 3000; i++) {
      const outcome = drawPull(index, starter, 'normal', `endpoints-${i}`);
      if (outcome.ok) pulled.add(outcome.candidate.entry.identity);
    }
    expect([...pulled].sort()).toEqual(['boundary', 'ceiling', 'floor']);
  });
});

describe('empty tiers', () => {
  const rows = starter.brackets.normal;
  // Cards only in the first and third brackets.
  const index = buildPoolIndex(
    [card('a', rows[0].minCents + 100), card('b', rows[2].minCents + 100)],
    false
  );

  it('switches an empty bracket off and scales the others in proportion', () => {
    const odds = computePackOdds(index, starter, 'normal');
    const live = rows[0].weight + rows[2].weight;
    expect(odds.availableWeight).toBe(live);
    expect(odds.brackets.map((b) => b.available)).toEqual([true, false, true, false, false, false]);
    expect(odds.brackets[0].effectiveChance).toBeCloseTo(rows[0].weight / live, 12);
    expect(odds.brackets[2].effectiveChance).toBeCloseTo(rows[2].weight / live, 12);
    expect(odds.brackets[1].effectiveChance).toBe(0);
    // An empty bracket has no expected value: unknown, not $0.
    expect(odds.brackets[1].expectedValueCents).toBeNull();
  });

  it('rolls exactly those scaled chances and never substitutes a card from another range', () => {
    const n = 60000;
    const tally = simulate(index, starter, 'normal', n, 'empty-tiers');
    const live = rows[0].weight + rows[2].weight;
    expect(tally.outOfBracket).toBe(0);
    expect(tally.brackets[1] + tally.brackets[3] + tally.brackets[4] + tally.brackets[5]).toBe(0);
    const expected = rows[0].weight / live;
    expect(Math.abs(tally.brackets[0] / n - expected)).toBeLessThan(
      proportionTolerance(expected, n)
    );
  });

  it('refuses to open a pack when no bracket has a card, instead of reaching outside', () => {
    const outside = buildPoolIndex([card('cheap', 5), card('grail', 9_000_000)], false);
    expect(drawPull(outside, starter, 'normal', 'seed')).toEqual({
      ok: false,
      reason: 'no_cards_in_any_bracket',
    });
    const odds = computePackOdds(outside, starter, 'normal');
    expect(odds.available).toBe(false);
    expect(odds.expectedValueCents).toBeNull();
    expect(odds.beatCostChance).toBeNull();
    expect(odds.net).toBeNull();
  });
});

describe('displayed odds against seeded simulation', () => {
  const index = buildPoolIndex(fullStarterPool(), false);
  const N = 200_000;

  it.each(['normal', 'boosted'] as const)(
    '%s: bracket frequencies over 200,000 seeded opens match the configured chances within 4 standard errors',
    (mode) => {
      const pool =
        mode === 'normal'
          ? index
          : buildPoolIndex(
              starter.brackets.boosted.flatMap((bracket, b) =>
                [0, 1, 2].map((i) =>
                  card(`b${b}-${i}`, bracket.minCents + i, { band: i === 0 ? 'vintage' : 'modern' })
                )
              ),
              false
            );
      const odds = computePackOdds(pool, starter, mode);
      expect(odds.availableWeight).toBe(ODDS_SCALE);
      const tally = simulate(pool, starter, mode, N, `stat-${mode}`);
      expect(tally.outOfBracket).toBe(0);
      starter.brackets[mode].forEach((bracket, i) => {
        const expected = bracket.weight / ODDS_SCALE;
        expect(odds.brackets[i].effectiveChance).toBeCloseTo(expected, 12);
        expect(Math.abs(tally.brackets[i] / N - expected)).toBeLessThan(
          proportionTolerance(expected, N)
        );
      });
    }
  );

  it('simulated EV and chance of beating the price match the exact figures within 4 standard errors', () => {
    const odds = computePackOdds(index, starter, 'normal');
    const tally = simulate(index, starter, 'normal', N, 'stat-ev');

    const mean = tally.values.reduce((sum, v) => sum + v, 0) / N;
    const variance = tally.values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (N - 1);
    const standardError = Math.sqrt(variance / N);
    expect(Math.abs(mean - odds.expectedValueCents!)).toBeLessThan(4 * standardError);

    const beat = tally.values.filter((v) => v > starter.priceCents).length / N;
    expect(Math.abs(beat - odds.beatCostChance!)).toBeLessThan(
      proportionTolerance(odds.beatCostChance!, N)
    );

    const sorted = [...tally.values].sort((a, b) => a - b);
    const medianNet = sorted[Math.floor(N / 2)] - starter.priceCents;
    // The pool has six distinct values per bracket, so the simulated median
    // lands on the same card value as the exact one.
    expect(medianNet).toBe(odds.net!.p50Cents);
  });

  it('computes EV and beat-the-price exactly for a pool small enough to check by hand', () => {
    const rows = starter.brackets.normal;
    // Bracket 0 ($12–19, 40.6%): one modern card at $15.00.
    // Bracket 2 ($25–50, 25.4%): vintage $30.00, modern $40.00 and $50.00-1¢.
    const small = buildPoolIndex(
      [card('x', 1500), card('y', 3000, { band: 'vintage' }), card('z1', 4000), card('z2', 4999)],
      false
    );
    const odds = computePackOdds(small, starter, 'normal');
    const live = rows[0].weight + rows[2].weight; // 660
    const p0 = rows[0].weight / live;
    const p2 = rows[2].weight / live;
    // Inside bracket 2: vintage band 1/2 → y; modern band 1/2 split evenly.
    const bracket2Value = 3000 / 2 + 4000 / 4 + 4999 / 4;
    expect(odds.brackets[2].expectedValueCents).toBeCloseTo(bracket2Value, 9);
    expect(odds.expectedValueCents).toBeCloseTo(p0 * 1500 + p2 * bracket2Value, 9);
    // Only bracket 2 beats the $25.00 price.
    expect(odds.beatCostChance).toBeCloseTo(p2, 12);
    expect(odds.net).toEqual({
      p10Cents: 1500 - 2500,
      p50Cents: 1500 - 2500,
      p90Cents: 4000 - 2500,
    });
  });

  it('a card priced exactly at the pack price does not count as beating it', () => {
    const atPrice = buildPoolIndex([card('even', starter.priceCents)], false);
    const odds = computePackOdds(atPrice, starter, 'normal');
    expect(odds.available).toBe(true);
    expect(odds.beatCostChance).toBe(0);
    expect(odds.net).toEqual({ p10Cents: 0, p50Cents: 0, p90Cents: 0 });
  });

  it('gives each era the same share of a bracket however many cards it has', () => {
    const [low] = starter.brackets.normal;
    const entries = [card('old', low.minCents, { band: 'vintage' })];
    for (let i = 0; i < 9; i++) entries.push(card(`new${i}`, low.minCents + 1 + i));
    const pool = buildPoolIndex(entries, false);
    const n = 40000;
    let vintage = 0;
    for (let i = 0; i < n; i++) {
      const outcome = drawPull(pool, starter, 'normal', `era-${i}`);
      if (outcome.ok && outcome.candidate.entry.identity === 'old') vintage += 1;
    }
    expect(Math.abs(vintage / n - 0.5)).toBeLessThan(proportionTolerance(0.5, n));
  });
});

describe('slabs', () => {
  const rows = starter.brackets.normal;
  // Raw $15 sits in bracket 0; its PSA 10 at $60 sits in bracket 3.
  const entries = [card('graded', 1500, { psa10Cents: 6000 })];

  it('files a slab under its graded value, not the raw price', () => {
    const index = buildPoolIndex(entries, true);
    const odds = computePackOdds(index, starter, 'normal');
    expect(odds.brackets.map((b) => b.candidates)).toEqual([1, 0, 0, 1, 0, 0]);
    const kinds = new Map<number, string>();
    for (let i = 0; i < 500; i++) {
      const outcome = drawPull(index, starter, 'normal', `slab-${i}`);
      if (outcome.ok) kinds.set(outcome.bracketIndex, outcome.candidate.kind);
    }
    expect(kinds.get(0)).toBe('raw');
    expect(kinds.get(3)).toBe('slab');
    expect(rows[3].minCents).toBeLessThanOrEqual(6000);
  });

  it('offers no slabs in a game without graded prices', () => {
    const index = buildPoolIndex(entries, false);
    expect(index.candidates.map((c) => c.kind)).toEqual(['raw']);
  });
});

describe('session dedupe and exhaustion', () => {
  const [low] = starter.brackets.normal;
  const index = buildPoolIndex(
    [card('a', low.minCents), card('b', low.minCents + 1), card('c', low.minCents + 2)],
    false
  );

  it('skips cards already pulled this session while the bracket has others', () => {
    for (let i = 0; i < 300; i++) {
      const outcome = drawPull(index, starter, 'normal', `dedupe-${i}`, new Set(['a', 'b']));
      expect(outcome.ok && outcome.candidate.entry.identity).toBe('c');
      expect(outcome.ok && outcome.repeatedBracket).toBe(false);
      expect(outcome.ok && outcome.eligibleInBracket).toBe(1);
    }
  });

  it('excludes both the raw card and its slab once the card has been pulled', () => {
    const withSlab = buildPoolIndex(
      [card('a', low.minCents, { psa10Cents: low.minCents + 5 }), card('b', low.minCents + 1)],
      true
    );
    for (let i = 0; i < 200; i++) {
      const outcome = drawPull(withSlab, starter, 'normal', `slab-dedupe-${i}`, new Set(['a']));
      expect(outcome.ok && outcome.candidate.entry.identity).toBe('b');
    }
  });

  it('repeats inside the rolled bracket, and says so, once the session has pulled all of it', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) {
      const outcome = drawPull(
        index,
        starter,
        'normal',
        `exhausted-${i}`,
        new Set(['a', 'b', 'c'])
      );
      if (!outcome.ok) throw new Error('expected a pull');
      expect(outcome.repeatedBracket).toBe(true);
      expect(outcome.eligibleInBracket).toBe(0);
      expect(bracketContains(outcome.bracket, false, outcome.candidate.valueCents)).toBe(true);
      seen.add(outcome.candidate.entry.identity);
    }
    expect([...seen].sort()).toEqual(['a', 'b', 'c']);
  });

  it('keeps bracket chances at the configured values across a long deduped session', () => {
    const pool = buildPoolIndex(fullStarterPool(), false);
    const n = 60000;
    const pulled = new Set<string>();
    const counts = starter.brackets.normal.map(() => 0);
    let repeats = 0;
    for (let i = 0; i < n; i++) {
      const outcome = drawPull(pool, starter, 'normal', `session-${i}`, pulled);
      if (!outcome.ok) throw new Error('expected a pull');
      counts[outcome.bracketIndex] += 1;
      if (outcome.repeatedBracket) repeats += 1;
      pulled.add(outcome.candidate.entry.identity);
    }
    // 36 cards and 60,000 opens: every bracket runs out and repeats take over.
    expect(pulled.size).toBe(36);
    expect(repeats).toBeGreaterThan(n - 5000);
    starter.brackets.normal.forEach((bracket, i) => {
      const expected = bracket.weight / ODDS_SCALE;
      expect(Math.abs(counts[i] / n - expected)).toBeLessThan(proportionTolerance(expected, n));
    });
  });
});

describe('a draw is a pure function of its seed', () => {
  const index = buildPoolIndex(fullStarterPool(), false);

  it('returns the same pull for the same seed, so a retry cannot reroll', () => {
    for (let i = 0; i < 200; i++) {
      const first = drawPull(index, starter, 'normal', `retry-${i}`);
      const second = drawPull(index, starter, 'normal', `retry-${i}`);
      expect(second).toEqual(first);
    }
  });

  it('does not depend on the order the pool was loaded in', () => {
    const reversed = buildPoolIndex([...fullStarterPool()].reverse(), false);
    for (let i = 0; i < 200; i++) {
      const a = drawPull(index, starter, 'normal', `order-${i}`);
      const b = drawPull(reversed, starter, 'normal', `order-${i}`);
      expect(b.ok && b.candidate.entry.identity).toBe(a.ok && a.candidate.entry.identity);
    }
  });

  it('seeded numbers are uniform on [0, 1): ten equal bins over 100,000 draws', () => {
    const rng = seededRng('uniformity');
    const bins = new Array(10).fill(0);
    const n = 100_000;
    let outOfRange = 0;
    for (let i = 0; i < n; i++) {
      const value = rng();
      if (!(value >= 0 && value < 1)) outOfRange += 1;
      else bins[Math.floor(value * 10)] += 1;
    }
    expect(outOfRange).toBe(0);
    for (const count of bins) {
      expect(Math.abs(count / n - 0.1)).toBeLessThan(proportionTolerance(0.1, n));
    }
  });
});
