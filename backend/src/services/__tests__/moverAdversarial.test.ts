import {
  createMoverSchema,
  exec,
  makeBook,
  writeGenuineDays,
  writeOnePieceDay,
  writeRawDay,
  type PriceBook,
} from '../../test/moverFixtures';
import {
  MOVER_CHECK_TTL_MS,
  MOVER_ENDPOINT_CHECK_MS,
  getMovers,
  marketJobsIdle,
  resetMoverSummariesForTests,
  type MoverDeps,
  type MoversResponse,
} from '../moverSummaryService';

jest.setTimeout(120_000);

const END = '2026-03-20';
const START = '2026-03-21T15:00:00Z';

function clock(iso: string): MoverDeps & { advance: (ms: number) => void } {
  let now = new Date(iso);
  return {
    now: () => now,
    firstWaitMs: 60_000,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const tcgdex = (date: string, book: PriceBook) => writeRawDay('tcgdex', date, book);
const seedPokemon = () => writeGenuineDays(tcgdex, makeBook('test1', 60, 7), END, 20, 100);
const pokemon = (deps: MoverDeps, days = 7): Promise<MoversResponse> =>
  getMovers({ game: 'pokemon', basis: 'raw', days, limit: 50 }, deps);
const onePiece = (deps: MoverDeps): Promise<MoversResponse> =>
  getMovers({ game: 'onepiece', basis: 'raw', days: 7, limit: 50 }, deps);

beforeEach(async () => {
  resetMoverSummariesForTests();
  await createMoverSchema();
});

afterEach(async () => {
  await marketJobsIdle();
});

describe('a failure is never an empty market', () => {
  it('rejects when the first ranking cannot be computed', async () => {
    await exec('DROP TABLE price_history');
    await expect(pokemon(clock(START))).rejects.toThrow(/price_history/);
  });

  it('keeps serving the last complete ranking, with its date, while refreshes fail', async () => {
    await seedPokemon();
    const deps = clock(START);
    const before = await pokemon(deps);
    expect(before.gainers.length + before.losers.length).toBeGreaterThan(0);

    await exec('ALTER TABLE price_history RENAME TO price_history_away');
    deps.advance(MOVER_CHECK_TTL_MS);
    const during = await pokemon(deps);
    expect(during.gainers).toEqual(before.gainers);
    await marketJobsIdle();

    const after = await pokemon(deps);
    expect(after.date).toBe(END);
    expect(after.gainers).toEqual(before.gainers);
    expect(after.losers).toEqual(before.losers);
    expect(after.market.dataVersion).toBe(before.market.dataVersion);
    expect(after.market.status).toBe(before.market.status);
    // The failed check is not retried on every request.
    expect(after.market.refresh.inProgress).toBe(false);

    // Two days on with no successful refresh, the same rows are reported as old.
    deps.advance(3 * 86_400_000);
    const later = await pokemon(deps);
    expect(later.gainers).toEqual(before.gainers);
    expect(later.market.status).toBe('stale');
    expect(later.market.freshness.asOfDate).toBe(END);
    await exec('ALTER TABLE price_history_away RENAME TO price_history');
  });
});

describe('determinism', () => {
  it('gives the same ranking and data version whatever order the rows were written in', async () => {
    const books = await seedPokemon();
    const first = await pokemon(clock(START));
    const firstMonth = await pokemon(clock(START), 30);
    await marketJobsIdle();

    resetMoverSummariesForTests();
    await createMoverSchema();
    for (const date of Object.keys(books).sort().reverse()) {
      const reversed: PriceBook = {};
      for (const key of Object.keys(books[date]).reverse()) reversed[key] = books[date][key];
      await tcgdex(date, reversed);
    }
    const second = await pokemon(clock('2026-03-21T18:30:00Z'));
    const secondMonth = await pokemon(clock('2026-03-21T18:30:00Z'), 30);

    expect(second.market.dataVersion).toBe(first.market.dataVersion);
    expect(second.gainers).toEqual(first.gainers);
    expect(second.losers).toEqual(first.losers);
    expect(second.market.counts).toEqual(first.market.counts);
    expect(secondMonth.market.dataVersion).toBe(firstMonth.market.dataVersion);
    expect(secondMonth.gainers).toEqual(firstMonth.gainers);
    // Each window has its own version: one can never stand in for the other.
    expect(firstMonth.market.dataVersion).not.toBe(first.market.dataVersion);
  });
});

describe('a correction written in place', () => {
  it('replaces the ranking at the endpoint re-read even though no row id or count changed', async () => {
    const books = await seedPokemon();
    const deps = clock(START);
    const before = await pokemon(deps);
    const key = Object.keys(books[END]).find(
      (k) =>
        books['2026-03-13'][k] >= 20 &&
        !before.gainers.concat(before.losers).some((m) => m.uniqueIdentifier === k)
    ) as string;
    const baseline = books['2026-03-13'][key];
    const fix = async (date: string, factor: number) => {
      const price = Math.round(baseline * factor * 100) / 100;
      await exec(
        `UPDATE price_history SET price = ${price}, marketPrice = ${price}
         WHERE uniqueIdentifier = '${key}' AND date = '${date}' AND source = 'tcgdex'`
      );
      return price;
    };
    await fix('2026-03-18', 1.1);
    await fix('2026-03-19', 1.2);
    const fixedPrice = await fix(END, 1.25);

    // The table signature (days, counts, highest row id) is identical, so the cheap check passes.
    deps.advance(MOVER_CHECK_TTL_MS);
    await pokemon(deps);
    await marketJobsIdle();
    expect((await pokemon(deps)).market.dataVersion).toBe(before.market.dataVersion);

    // The endpoint days are re-read on their own interval, which catches it.
    deps.advance(MOVER_ENDPOINT_CHECK_MS);
    await pokemon(deps);
    await marketJobsIdle();
    const after = await pokemon(deps);
    expect(after.market.dataVersion).not.toBe(before.market.dataVersion);
    expect(after.gainers.find((m) => m.uniqueIdentifier === key)).toMatchObject({
      currentPrice: fixedPrice,
      previousPrice: baseline,
    });
  });
});

describe('games stay apart', () => {
  it('a One Piece import leaves the Pokémon ranking and its version alone', async () => {
    await seedPokemon();
    const deps = clock(START);
    const before = await pokemon(deps);
    expect((await onePiece(deps)).market.status).toBe('no_data');

    await writeGenuineDays(writeOnePieceDay, makeBook('OP-01::OP01', 40, 21), END, 20, 300);
    deps.advance(MOVER_CHECK_TTL_MS);
    await onePiece(deps);
    await pokemon(deps);
    await marketJobsIdle();

    const pieces = await onePiece(deps);
    const after = await pokemon(deps);
    expect(pieces.game).toBe('onepiece');
    expect(pieces.market.freshness.asOfDate).toBe(END);
    expect(pieces.market.counts?.universe).toBe(40);
    expect(after.market.dataVersion).toBe(before.market.dataVersion);
    expect(after.market.computedAt).toBe(before.market.computedAt);
    expect(after.gainers).toEqual(before.gainers);
    const pokemonKeys = new Set(after.gainers.concat(after.losers).map((m) => m.uniqueIdentifier));
    for (const mover of pieces.gainers.concat(pieces.losers)) {
      expect(pokemonKeys.has(mover.uniqueIdentifier)).toBe(false);
      expect(mover.source).toBe('optcg');
    }
  });
});
