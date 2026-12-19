import {
  addDays,
  all,
  createMoverSchema,
  driftBook,
  exec,
  makeBook,
  mapRawCard,
  writeGenuineDays,
  writeOnePieceDay,
  writeRawDay,
  writeSlabDay,
  type PriceBook,
} from '../../test/moverFixtures';
import { MOVER_EXCLUSION_REASONS } from '../moverSelection';
import {
  MOVER_CHECK_TTL_MS,
  getMovers,
  marketJobsIdle,
  normalizeMoverWindow,
  notifyMarketDataChanged,
  resetMoverSummariesForTests,
  type MoverDeps,
  type MoversResponse,
} from '../moverSummaryService';

jest.setTimeout(120_000);

const END = '2026-03-20';

function clock(iso: string): MoverDeps & { set: (next: string) => void } {
  let now = new Date(iso);
  return {
    now: () => now,
    firstWaitMs: 60_000,
    set: (next: string) => {
      now = new Date(next);
    },
  };
}

const tcgdex = (date: string, book: PriceBook) => writeRawDay('tcgdex', date, book);

/** 60 Pokémon series with `days` genuine daily refreshes ending on END. */
async function seedPokemon(days = 20, skip?: (date: string) => boolean) {
  return writeGenuineDays(tcgdex, makeBook('test1', 60, 7), END, days, 100, skip);
}

async function pokemon(
  deps: MoverDeps,
  days = 7,
  extra: Partial<{ limit: number; minPrice: number }> = {}
): Promise<MoversResponse> {
  return getMovers(
    { game: 'pokemon', basis: 'raw', days, limit: extra.limit ?? 50, ...extra },
    deps
  );
}

function excludedTotal(response: MoversResponse): number {
  const counts = response.market.counts!;
  return MOVER_EXCLUSION_REASONS.reduce((sum, reason) => sum + counts.excluded[reason], 0);
}

beforeEach(async () => {
  resetMoverSummariesForTests();
  await createMoverSchema();
});

afterEach(async () => {
  await marketJobsIdle();
});

describe('healthy feed', () => {
  it('ranks real movement between two genuine snapshots and dates everything', async () => {
    await seedPokemon();
    const deps = clock('2026-03-21T15:00:00Z');
    const response = await pokemon(deps);

    expect(response.market.status).toBe('healthy');
    expect(response.date).toBe(END);
    expect(response.game).toBe('pokemon');
    expect(response.basis).toMatchObject({ cohort: 'raw', priceKind: 'market' });
    expect(response.market.window).toMatchObject({
      requestedDays: 7,
      baselineDate: '2026-03-13',
      elapsedDays: 7,
      minElapsedDays: 5,
      maxElapsedDays: 10,
    });
    expect(response.market.freshness).toMatchObject({
      state: 'current',
      asOfDate: END,
      ageDays: 1,
      marketDay: '2026-03-21',
    });
    expect(response.gainers.length + response.losers.length).toBeGreaterThan(0);
    for (const mover of [...response.gainers, ...response.losers]) {
      expect(mover).toMatchObject({
        source: 'tcgdex',
        asOfDate: END,
        baselineDate: '2026-03-13',
        elapsedDays: 7,
        priceKind: 'market',
      });
      expect(Math.abs(mover.currentPrice - mover.previousPrice)).toBeGreaterThanOrEqual(1);
    }
    const counts = response.market.counts!;
    expect(counts.universe).toBe(60);
    expect(counts.denominator + excludedTotal(response)).toBe(counts.universe);
    expect(response.gainers.every((m) => m.changePercent > 0)).toBe(true);
    expect(response.losers.every((m) => m.changePercent < 0)).toBe(true);
  });

  it.each([
    [1, '2026-03-19', 1],
    [7, '2026-03-13', 7],
    [30, '2026-02-18', 30],
    [90, '2025-12-20', 90],
  ])('%id compares against %s (%i days)', async (days, baselineDate, elapsed) => {
    await seedPokemon(130);
    const response = await pokemon(clock('2026-03-21T15:00:00Z'), days);
    expect(response.days).toBe(days);
    expect(response.market.window).toMatchObject({ baselineDate, elapsedDays: elapsed });
    expect(response.market.outcome).toBe('movers');
  });

  it('answers an off-menu window with the nearest stored one', () => {
    expect(normalizeMoverWindow(14)).toBe(7);
    expect(normalizeMoverWindow(45)).toBe(30);
    expect(normalizeMoverWindow(365)).toBe(90);
    expect(normalizeMoverWindow(Number.NaN)).toBe(7);
  });
});

describe('late, copied and partial data', () => {
  it('ranks from the last genuine day when later days are copies, and calls it stale', async () => {
    const books = await seedPokemon();
    for (let i = 1; i <= 5; i++) await tcgdex(addDays(END, i), books[END]);
    const response = await pokemon(clock('2026-03-26T15:00:00Z'));

    expect(response.date).toBe(END);
    expect(response.market.status).toBe('stale');
    expect(response.market.outcome).toBe('movers');
    expect(response.market.freshness).toMatchObject({ state: 'stale', ageDays: 6 });
    const [snapshot] = response.market.snapshots.filter((s) => s.source === 'tcgdex');
    expect(snapshot).toMatchObject({
      role: 'used',
      asOfDate: END,
      latestSeenDate: '2026-03-25',
      carriedForwardDays: 5,
    });
    // The copied days are not read as "nothing moved".
    expect(response.market.counts!.unchanged).toBeLessThan(response.market.counts!.denominator);
    expect(response.gainers.length + response.losers.length).toBeGreaterThan(0);
  });

  it('uses the nearest snapshot across a holiday gap and reports the real span', async () => {
    await seedPokemon(20, (date) => date === '2026-03-13');
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    expect(response.market.window).toMatchObject({ baselineDate: '2026-03-12', elapsedDays: 8 });
    for (const mover of [...response.gainers, ...response.losers]) {
      expect(mover.elapsedDays).toBe(8);
    }
  });

  it('ignores a partial midnight load until it is complete', async () => {
    const books = await seedPokemon();
    const partial = Object.fromEntries(
      Object.entries(driftBook(books[END], 999)).slice(0, 6)
    ) as PriceBook;
    await tcgdex('2026-03-21', partial);
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    expect(response.date).toBe(END);
    expect(response.market.snapshots[2]).toMatchObject({
      source: 'tcgdex',
      asOfDate: END,
      latestSeenDate: '2026-03-21',
      incompleteDays: 1,
      newestIncompleteCoverage: 0.1,
    });
    expect(response.market.counts!.universe).toBe(60);
  });

  it('skips a feed that only repeats itself and ranks the feed that moved', async () => {
    const books = await seedPokemon();
    const frozen = books['2026-03-01'];
    for (let i = 0; i < 20; i++) await writeRawDay('catalog_fallback', addDays(END, -i), frozen);
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    expect(response.market.outcome).toBe('movers');
    expect(response.gainers.concat(response.losers).every((m) => m.source === 'tcgdex')).toBe(true);
    expect(response.market.snapshots[0]).toMatchObject({
      source: 'catalog_fallback',
      role: 'excluded',
      reason: 'carried_forward',
    });
  });

  it('never ranks a card across two feeds', async () => {
    const books = await seedPokemon();
    // Priced by the catalog a week ago at $5,999 and by TCGdex only today at $18.81.
    await writeRawDay('catalog_fallback', '2026-03-13', { 'test1|999|rayquaza|normal': 5999 });
    await tcgdex(END, { ...books[END], 'test1|999|rayquaza|normal': 18.81 });
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    const keys = [...response.gainers, ...response.losers].map((m) => m.uniqueIdentifier);
    expect(keys).not.toContain('test1|999|rayquaza|normal');
    expect(response.market.counts!.excluded.no_baseline).toBeGreaterThanOrEqual(1);
  });
});

describe('outcomes that are not movers', () => {
  it('reports an empty feed as no data', async () => {
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    expect(response.market.status).toBe('no_data');
    expect(response.gainers).toEqual([]);
    expect(response.date).toBeNull();
  });

  it('reports a missing baseline with the dates it does have', async () => {
    await seedPokemon(3);
    const response = await pokemon(clock('2026-03-21T15:00:00Z'), 30);
    expect(response.market.status).toBe('no_baseline');
    expect(response.date).toBe(END);
    expect(response.market.snapshots[2]).toMatchObject({ reason: 'no_baseline', asOfDate: END });
  });

  it('reports a quiet market as a real zero, with the comparison it made', async () => {
    const base = makeBook('test1', 60, 7);
    let book = base;
    for (let i = 9; i >= 0; i--) {
      // Every refresh moves prices by a cent or two: fresh data, nothing near a dollar.
      book = Object.fromEntries(
        Object.entries(book).map(([key, price], n) => [
          key,
          Math.round((price + ((n + i) % 3 === 0 ? 0.01 : 0)) * 100) / 100,
        ])
      );
      await tcgdex(addDays(END, -i), book);
    }
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    expect(response.market.status).toBe('real_zero');
    expect(response.market.counts).toMatchObject({ qualified: 0, movedBeforeQuality: 0 });
    expect(response.market.counts!.denominator).toBe(60);
    expect(response.market.window.baselineDate).toBe('2026-03-13');
    expect(response.market.floor.belowMoveFloor).toBeGreaterThan(0);
  });

  it('reports no qualifying rows when the only move is a data cliff', async () => {
    const base = makeBook('test1', 100, 7);
    let book = base;
    const cliffKey = Object.keys(base)[0];
    for (let i = 9; i >= 0; i--) {
      book = Object.fromEntries(
        Object.entries(book).map(([key, price], n) => [
          key,
          Math.round((price + ((n + i) % 3 === 0 ? 0.01 : 0)) * 100) / 100,
        ])
      );
      // One series triples overnight two days before the as-of and stays there.
      await tcgdex(addDays(END, -i), i <= 2 ? { ...book, [cliffKey]: base[cliffKey] * 3 } : book);
    }
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    expect(response.market.status).toBe('no_qualifying');
    expect(response.market.counts!.excluded.cliff).toBe(1);
    expect(response.gainers).toEqual([]);
  });

  it('answers an unsupported basis without touching the database', async () => {
    const response = await getMovers(
      { game: 'onepiece', basis: 'psa10', days: 7, limit: 10 },
      clock('2026-03-21T15:00:00Z')
    );
    expect(response.market.status).toBe('unsupported');
    expect(response.game).toBe('onepiece');
    expect(response.gainers).toEqual([]);
  });
});

describe('games and bases', () => {
  it('reads One Piece from its own feed and keeps a mover that has no picture', async () => {
    await seedPokemon();
    const start = makeBook('OP-01::OP01', 40, 21);
    const books = await writeGenuineDays(
      writeOnePieceDay,
      start,
      END,
      20,
      300,
      // A sparse feed: only some days are captured.
      (date) =>
        !['2026-03-20', '2026-03-19', '2026-03-17', '2026-03-12', '2026-03-05'].includes(date)
    );
    const keys = Object.keys(books[END]);
    for (const key of keys.slice(1)) {
      await exec(
        `INSERT INTO onepiece_catalog (catalogId, cardSetId, cardImageId, cardName, setId, setName, rarity, imageUrl)
         VALUES (?, 'OP01-001', 'OP01-001', 'Test Pirate', 'OP-01', 'Romance Dawn', 'SR', 'https://img.test/op.png')`,
        [key]
      );
    }
    // The first series has no catalog row at all, and it is made the biggest gainer.
    const noArt = keys[0];
    await writeOnePieceDay(END, {
      [noArt]: Math.round(books['2026-03-12'][noArt] * 1.3 * 100) / 100,
    });
    await writeOnePieceDay('2026-03-17', {
      [noArt]: Math.round(books['2026-03-12'][noArt] * 1.15 * 100) / 100,
    });
    await writeOnePieceDay('2026-03-19', {
      [noArt]: Math.round(books['2026-03-12'][noArt] * 1.25 * 100) / 100,
    });

    const deps = clock('2026-03-21T15:00:00Z');
    const onePiece = await getMovers({ game: 'onepiece', basis: 'raw', days: 7, limit: 50 }, deps);
    expect(onePiece.game).toBe('onepiece');
    expect(onePiece.market.window).toMatchObject({ baselineDate: '2026-03-12', elapsedDays: 8 });
    expect(onePiece.market.snapshots[0]).toMatchObject({ source: 'optcg', role: 'used' });
    const top = onePiece.gainers.find((m) => m.uniqueIdentifier === noArt);
    expect(top).toBeDefined();
    expect(top).toMatchObject({ imageSmall: null, cardId: null, source: 'optcg' });
    expect(onePiece.gainers.concat(onePiece.losers).every((m) => m.source === 'optcg')).toBe(true);

    const pokemonResponse = await pokemon(deps);
    const pokemonKeys = new Set(
      pokemonResponse.gainers.concat(pokemonResponse.losers).map((m) => m.uniqueIdentifier)
    );
    expect(onePiece.gainers.some((m) => pokemonKeys.has(m.uniqueIdentifier))).toBe(false);
    expect(pokemonResponse.market.dataVersion).not.toBe(onePiece.market.dataVersion);
  });

  it('ranks PSA 10 slabs from the last genuine day when the newest is a near copy', async () => {
    const start = makeBook('slab', 60, 5);
    const slabBook = Object.fromEntries(
      Object.entries(start).map(([key, price]) => [key, price * 10])
    ) as PriceBook;
    const books = await writeGenuineDays(
      (date, book) => writeSlabDay(date, book),
      slabBook,
      END,
      15,
      500
    );
    // Eighteen days later the feed writes the same prices again.
    await writeSlabDay('2026-04-07', books[END]);
    const response = await getMovers(
      { game: 'pokemon', basis: 'psa10', days: 7, limit: 50 },
      clock('2026-04-07T15:00:00Z')
    );
    expect(response.date).toBe(END);
    expect(response.grader).toBe('PSA');
    expect(response.basis).toMatchObject({ cohort: 'graded', priceKind: 'sale', grade: '10' });
    expect(response.market.status).toBe('stale');
    expect(response.market.window).toMatchObject({ baselineDate: '2026-03-13', elapsedDays: 7 });
    expect(response.gainers.length + response.losers.length).toBeGreaterThan(0);
    expect(response.gainers.concat(response.losers).every((m) => m.priceKind === 'sale')).toBe(
      true
    );
  });

  it('keeps One Piece slabs out of the Pokémon PSA 10 feed, even on a newer day', async () => {
    const slabBook = Object.fromEntries(
      Object.entries(makeBook('slab', 60, 5)).map(([key, price]) => [key, price * 10])
    ) as PriceBook;
    await writeGenuineDays((date, book) => writeSlabDay(date, book), slabBook, END, 15, 500);
    // One Piece slabs share the table under catalog ids, move hard, and have
    // two days the Pokémon rows do not.
    const onePieceSlab = 'OP05::OP05-119::Monkey.D.Luffy';
    for (let i = 14; i >= -2; i--) {
      await writeSlabDay(addDays(END, -i), { [onePieceSlab]: 100 + (14 - i) * 40 });
    }
    const response = await getMovers(
      { game: 'pokemon', basis: 'psa10', days: 7, limit: 50 },
      clock(`${addDays(END, 2)}T15:00:00Z`)
    );
    expect(response.date).toBe(END);
    const ids = response.gainers
      .concat(response.losers)
      .map((m) => `${m.uniqueIdentifier} ${m.cardId ?? ''}`);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some((id) => id.includes('OP05'))).toBe(false);
    expect(response.market.counts!.denominator).toBe(60);
  });

  it('leaves unverified slab matches out of the ranking', async () => {
    const slabBook = Object.fromEntries(
      Object.entries(makeBook('slab', 60, 5)).map(([key, price]) => [key, price * 10])
    ) as PriceBook;
    await writeGenuineDays(
      (date, book) => writeSlabDay(date, book, { verified: 0 }),
      slabBook,
      END,
      15,
      500
    );
    const response = await getMovers(
      { game: 'pokemon', basis: 'psa10', days: 7, limit: 50 },
      clock('2026-03-21T15:00:00Z')
    );
    expect(response.gainers).toEqual([]);
    expect(response.market.counts!.excluded.not_comparable).toBe(60);
  });
});

describe('storage, refresh and the clock', () => {
  it('answers "computing" when nothing is stored yet, then serves the result', async () => {
    await seedPokemon();
    const deps = { ...clock('2026-03-21T15:00:00Z'), firstWaitMs: 0 };
    const first = await pokemon(deps);
    expect(first.market.status).toBe('computing');
    expect(first.market.refresh).toEqual({ inProgress: true, retryAfterMs: 3000 });
    expect(first.gainers).toEqual([]);
    await marketJobsIdle();
    const second = await pokemon(deps);
    expect(second.market.status).toBe('healthy');
    expect(second.market.refresh.inProgress).toBe(false);
  });

  it('stores the summary and serves it after a restart without recomputing first', async () => {
    await seedPokemon();
    const deps = clock('2026-03-21T15:00:00Z');
    const first = await pokemon(deps);
    const stored = await all<{ summaryKey: string; dataVersion: string; asOfDate: string }>(
      'SELECT summaryKey, dataVersion, asOfDate FROM market_summaries'
    );
    expect(stored).toEqual([
      { summaryKey: 'movers:pokemon:raw:7', dataVersion: first.market.dataVersion, asOfDate: END },
    ]);

    resetMoverSummariesForTests();
    const afterRestart = await pokemon({ ...deps, firstWaitMs: 0 });
    expect(afterRestart.market.status).toBe('healthy');
    expect(afterRestart.market.dataVersion).toBe(first.market.dataVersion);
    expect(afterRestart.market.computedAt).toBe(first.market.computedAt);
    expect(afterRestart.gainers).toEqual(first.gainers);
  });

  it('ages a stored summary across midnight without recomputing it', async () => {
    await seedPokemon();
    const deps = clock('2026-03-22T03:59:00Z');
    const before = await pokemon(deps);
    expect(before.market.freshness).toMatchObject({
      marketDay: '2026-03-21',
      ageDays: 1,
      state: 'current',
    });

    // Two minutes later it is past midnight in New York.
    deps.set('2026-03-22T04:01:00Z');
    const after = await pokemon(deps);
    expect(after.market.freshness).toMatchObject({
      marketDay: '2026-03-22',
      ageDays: 2,
      state: 'current',
    });
    expect(after.market.refresh.inProgress).toBe(false);
    expect(after.market.computedAt).toBe(before.market.computedAt);

    // One more day with no new prices and the same summary reads as stale.
    deps.set('2026-03-23T04:01:00Z');
    const stale = await pokemon(deps);
    expect(stale.market.status).toBe('stale');
    expect(stale.market.freshness.ageDays).toBe(3);
    expect(stale.market.dataVersion).toBe(before.market.dataVersion);
    await marketJobsIdle();
    expect((await pokemon(deps)).market.computedAt).toBe(before.market.computedAt);
  });

  it('replaces the summary after a same-day repair, serving the old one meanwhile', async () => {
    const books = await seedPokemon();
    const deps = clock('2026-03-21T15:00:00Z');
    const before = await pokemon(deps, 7, { limit: 50 });
    const repaired = Object.keys(books[END]).find(
      (key) =>
        books['2026-03-13'][key] >= 20 &&
        !before.gainers.concat(before.losers).some((m) => m.uniqueIdentifier === key)
    ) as string;
    const baseline = books['2026-03-13'][repaired];

    // The import for the as-of day is corrected: same date, one price fixed upward.
    const fixedPrice = Math.round(baseline * 1.25 * 100) / 100;
    await tcgdex(END, { [repaired]: fixedPrice });
    await tcgdex('2026-03-18', { [repaired]: Math.round(baseline * 1.1 * 100) / 100 });
    await tcgdex('2026-03-19', { [repaired]: Math.round(baseline * 1.2 * 100) / 100 });
    notifyMarketDataChanged();

    const during = await pokemon(deps);
    expect(during.market.dataVersion).toBe(before.market.dataVersion);
    expect(during.market.refresh.inProgress).toBe(true);
    expect(during.gainers).toEqual(before.gainers);

    await marketJobsIdle();
    const after = await pokemon(deps);
    expect(after.date).toBe(END);
    expect(after.market.dataVersion).not.toBe(before.market.dataVersion);
    expect(after.market.refresh.inProgress).toBe(false);
    const fixed = after.gainers.find((m) => m.uniqueIdentifier === repaired);
    expect(fixed).toMatchObject({ currentPrice: fixedPrice, previousPrice: baseline });
    expect(fixed!.changePercent).toBeCloseTo(25, 0);
  });

  it('notices a repair by itself once the check interval has passed', async () => {
    const books = await seedPokemon();
    const deps = clock('2026-03-21T15:00:00Z');
    const before = await pokemon(deps);
    const key = Object.keys(books[END])[5];
    await tcgdex(END, { [key]: Math.round(books[END][key] * 100 + 1) / 100 });

    // Inside the interval the stored version stands.
    deps.set(
      new Date(Date.parse('2026-03-21T15:00:00Z') + MOVER_CHECK_TTL_MS - 1000).toISOString()
    );
    expect((await pokemon(deps)).market.refresh.inProgress).toBe(false);

    deps.set(new Date(Date.parse('2026-03-21T15:00:00Z') + MOVER_CHECK_TTL_MS).toISOString());
    expect((await pokemon(deps)).market.refresh.inProgress).toBe(true);
    await marketJobsIdle();
    const after = await pokemon(deps);
    expect(after.market.dataVersion).not.toBe(before.market.dataVersion);
  });

  it('applies a display floor on request and says what it hid', async () => {
    await seedPokemon();
    const deps = clock('2026-03-21T15:00:00Z');
    const all$ = await pokemon(deps);
    const over30 = await pokemon(deps, 7, { minPrice: 30 });
    const total = all$.market.counts!.qualified;
    const shown = over30.gainers.length + over30.losers.length;
    expect(over30.gainers.concat(over30.losers).every((m) => m.currentPrice >= 30)).toBe(true);
    expect(over30.market.floor).toMatchObject({ minPrice: 1, requestedMinPrice: 30 });
    expect(over30.market.floor.hiddenByRequestedFloor).toBe(total - shown);
    expect(all$.market.floor.hiddenByRequestedFloor).toBe(0);
  });

  it('attaches catalog details when the card is mapped', async () => {
    const books = await seedPokemon();
    for (const key of Object.keys(books[END])) {
      await mapRawCard(key, {
        cardId: `card-${key}`,
        name: 'Mapped Card',
        image: 'https://img.test/a.png',
      });
    }
    const response = await pokemon(clock('2026-03-21T15:00:00Z'));
    const mover = response.gainers[0] ?? response.losers[0];
    expect(mover).toMatchObject({
      productName: 'Mapped Card',
      setName: 'Test Set',
      imageSmall: 'https://img.test/a.png',
    });
    expect(mover.cardId).toMatch(/^card-/);
  });
});
