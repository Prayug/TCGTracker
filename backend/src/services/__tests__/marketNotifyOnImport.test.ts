import {
  createMoverSchema,
  makeBook,
  writeGenuineDays,
  writeRawDay,
} from '../../test/moverFixtures';
import {
  getMovers,
  marketInvalidationSeq,
  marketJobsIdle,
  resetMoverSummariesForTests,
  type MoverDeps,
  type MoversResponse,
} from '../moverSummaryService';
import { writeTcgcsvRows, type TcgcsvMappings } from '../tcgcsvPokemon';
import { mappingKey, type ArchivePriceRow } from '../tcgcsvArchive';

/**
 * A corrected same-day price import must reach the stored mover summaries at
 * once, not after the periodic recheck. The import goes through the real
 * TCGCSV writer; series, ids and prices are invented.
 */

jest.setTimeout(120_000);

const END = '2026-03-20';
const BASE = '2026-03-13';
const NOW = '2026-03-21T15:00:00Z';

/** The clock never moves in this file: nothing here waits for a check interval. */
const deps: MoverDeps = { now: () => new Date(NOW), firstWaitMs: 60_000 };

const pokemon = (): Promise<MoversResponse> =>
  getMovers({ game: 'pokemon', basis: 'raw', days: 7, limit: 50 }, deps);

const tcgcsv = (date: string, book: Record<string, number>) => writeRawDay('tcgcsv', date, book);

/** One TCGCSV product per series, so the writer can map each corrected row. */
function mappingsFor(keys: string[]): {
  maps: TcgcsvMappings;
  row: (key: string, price: number) => ArchivePriceRow;
} {
  const productOf = new Map(keys.map((key, i) => [key, 5000 + i]));
  const byKey = new Map(
    keys.map((key) => [
      mappingKey(productOf.get(key) as number, 'Normal'),
      { uniqueIdentifier: key, productName: key.split('|')[2] ?? key, groupName: 'Test Set' },
    ])
  );
  return {
    maps: { byKey, byProduct: new Map() },
    row: (key, price) => ({
      productId: productOf.get(key) as number,
      subTypeName: 'Normal',
      marketPrice: price,
      midPrice: price,
      lowPrice: null,
      highPrice: null,
    }),
  };
}

beforeEach(async () => {
  resetMoverSummariesForTests();
  await createMoverSchema();
});

afterEach(async () => {
  await marketJobsIdle();
});

describe('price imports and the stored mover summaries', () => {
  it('rebuilds the summary after a corrected same-day import, without waiting for the recheck', async () => {
    const books = await writeGenuineDays(tcgcsv, makeBook('test1', 60, 7), END, 20, 100);
    const before = await pokemon();
    expect(before.market.status).toBe('healthy');
    const shown = new Set(before.gainers.concat(before.losers).map((m) => m.uniqueIdentifier));
    const [repaired, alsoFixed] = Object.keys(books[END]).filter(
      (key) => books[BASE][key] >= 20 && !shown.has(key)
    );
    const baseline = books[BASE][repaired];
    const fixedPrice = Math.round(baseline * 1.25 * 100) / 100;

    // The days leading up to the correction, written outside any ingest writer:
    // with no notification the stored version stands until the periodic recheck.
    await tcgcsv('2026-03-18', { [repaired]: Math.round(baseline * 1.1 * 100) / 100 });
    await tcgcsv('2026-03-19', { [repaired]: Math.round(baseline * 1.2 * 100) / 100 });
    const quiet = await pokemon();
    expect(quiet.market.refresh.inProgress).toBe(false);
    expect(quiet.market.dataVersion).toBe(before.market.dataVersion);

    // The corrected import for the as-of day: one batch, two rows.
    const { maps, row } = mappingsFor([repaired, alsoFixed]);
    const seq = marketInvalidationSeq();
    const written = await writeTcgcsvRows(
      END,
      [row(repaired, fixedPrice), row(alsoFixed, books[END][alsoFixed] + 0.01)],
      maps,
      { overwrite: true }
    );
    expect(written).toEqual({ written: 2, unmapped: 0 });
    // Once per batch, never per row.
    expect(marketInvalidationSeq()).toBe(seq + 1);

    // Same instant: the old version is served while the new one is built.
    const during = await pokemon();
    expect(during.market.refresh.inProgress).toBe(true);
    expect(during.market.dataVersion).toBe(before.market.dataVersion);

    await marketJobsIdle();
    const after = await pokemon();
    expect(after.date).toBe(END);
    expect(after.market.refresh.inProgress).toBe(false);
    expect(after.market.dataVersion).not.toBe(before.market.dataVersion);
    const fixed = after.gainers.find((m) => m.uniqueIdentifier === repaired);
    expect(fixed).toMatchObject({ currentPrice: fixedPrice, previousPrice: baseline });
  });

  it('does not notify for a dry run or a batch that writes nothing', async () => {
    await writeGenuineDays(tcgcsv, makeBook('test1', 5, 7), END, 3, 100);
    const { maps, row } = mappingsFor(['test1|1|card1|normal']);
    const seq = marketInvalidationSeq();
    await writeTcgcsvRows(END, [row('test1|1|card1|normal', 4.2)], maps, {
      overwrite: true,
      dryRun: true,
    });
    await writeTcgcsvRows(END, [{ ...row('test1|1|card1|normal', 4.2), productId: 1 }], maps, {
      overwrite: true,
    });
    expect(marketInvalidationSeq()).toBe(seq);
  });
});
