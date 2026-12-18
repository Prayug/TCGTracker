/**
 * Regression tests for the three evaluation bugs the label policy replaces:
 *  - the raw backtest scored a start-only history as a 0% outcome,
 *  - the statistical walk-forward paired a cutoff with an arbitrarily late quote,
 *  - the slab backtest used its own date tolerance.
 */
import { getDb } from '../../../db/database';
import { getBacktestResults, runBacktest } from '../../../services/backtestEngine';
import { DEFAULT_CARD_QUALITY_FILTER } from '../../../services/predictionEngine';
import { runSlabBacktest } from '../../../services/slabBacktestEngine';
import { walkForwardApproach } from '../../../services/statisticalForecaster';
import {
  addRawCard,
  addRawQuotes,
  addSlabCard,
  addSlabQuotes,
  clearSyntheticData,
  createSyntheticSchema,
  dropSyntheticSchema,
  syntheticPath,
} from '../../timeTravel/syntheticMarket';
import { addDays } from '../policy';

const T = '2026-03-01';
const HISTORY_START = addDays(T, -59);
const FILTER = { ...DEFAULT_CARD_QUALITY_FILTER, excludeStagnant: false };

// The engines do real work per card; leave room on a loaded machine.
jest.setTimeout(120000);
// Evaluation clock well after every window has closed.
const CLOCK = { now: addDays(T, 400), persist: false };

const history = (seed: number) =>
  syntheticPath({ start: HISTORY_START, points: 60, startPrice: 40, drift: 0.002, seed });

beforeAll(async () => {
  await createSyntheticSchema();
});

beforeEach(async () => {
  await clearSyntheticData();
});

afterAll(async () => {
  await dropSyntheticSchema();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('raw backtest label', () => {
  it('does not score a start-only history as a 0% outcome', async () => {
    const uid = await addRawCard({ cardId: 'syn-start-only', cardName: 'Start Only' });
    await addRawQuotes(uid, history(1));

    const result = await runBacktest(
      T,
      90,
      ['syn-start-only'],
      FILTER,
      undefined,
      undefined,
      CLOCK
    );

    expect(result.cardResults).toHaveLength(1);
    expect(result.cardResults[0].actualReturn).toBeNull();
    expect(result.cardResults[0].error).toBeNull();
    expect(result.cardResults[0]).toMatchObject({
      labelStatus: 'missing',
      labelReason: 'no_quote_after_entry',
    });
    expect(result.marketAvgReturn).toBeNull();
    expect(result.mape).toBeNull();
    expect(result.labelCoverage).toMatchObject({ total: 1, resolved: 0, missing: 1 });
  });

  it('does not use a quote one day after the cutoff as a 90 day outcome', async () => {
    const uid = await addRawCard({ cardId: 'syn-next-day', cardName: 'Next Day' });
    await addRawQuotes(uid, history(2));
    await addRawQuotes(uid, [[addDays(T, 1), 80]]);

    const result = await runBacktest(T, 90, ['syn-next-day'], FILTER, undefined, undefined, CLOCK);

    expect(result.cardResults).toHaveLength(1);
    expect(result.cardResults[0].actualReturn).toBeNull();
    expect(result.cardResults[0].labelReason).toBe('outside_tolerance');
  });

  it('leaves an outcome immature while its window is still open', async () => {
    const uid = await addRawCard({ cardId: 'syn-open', cardName: 'Still Open' });
    await addRawQuotes(uid, history(4));
    await addRawQuotes(uid, [[addDays(T, 85), 55]]);

    const early = await runBacktest(T, 90, ['syn-open'], FILTER, undefined, undefined, {
      now: addDays(T, 86),
      persist: false,
    });
    expect(early.cardResults[0].actualReturn).toBeNull();
    expect(early.cardResults[0].labelStatus).toBe('immature');
    expect(early.labelCoverage.immature).toBe(1);

    const matured = await runBacktest(T, 90, ['syn-open'], FILTER, undefined, undefined, CLOCK);
    expect(matured.cardResults[0].labelStatus).toBe('resolved');
    expect(matured.cardResults[0].realizedLagDays).toBe(-5);
    expect(matured.cardResults[0].exitDate).toBe(addDays(T, 85));
  });

  it('measures the outcome on the same feed as the entry', async () => {
    const uid = await addRawCard({ cardId: 'syn-basis', cardName: 'One Feed' });
    await addRawQuotes(uid, history(5));
    // Only a different feed quotes near the target.
    await addRawQuotes(uid, [[addDays(T, 90), 90]], 'tcgdex');

    const result = await runBacktest(T, 90, ['syn-basis'], FILTER, undefined, undefined, CLOCK);
    expect(result.cardResults[0].actualReturn).toBeNull();
    expect(result.cardResults[0].labelReason).toBe('basis_mismatch');
    expect(result.cardResults[0].basis).toBe('raw:tcgcsv');
  });

  it('rejects a window the model does not forecast', async () => {
    await expect(runBacktest(T, 60, ['x'], FILTER, undefined, undefined, CLOCK)).rejects.toThrow(
      /must be one of 7, 30, 90, 180, 365/
    );
  });
});

describe('recorded backtest runs', () => {
  it('store how they were evaluated and report alpha over the market', async () => {
    for (let i = 1; i <= 3; i++) {
      const uid = await addRawCard({ cardId: `syn-run-${i}`, cardName: `Run ${i}` });
      await addRawQuotes(uid, history(20 + i));
      await addRawQuotes(uid, [[addDays(T, 90), 40 + i * 4]]);
    }
    const result = await runBacktest(T, 90, undefined, FILTER, 2, undefined, {
      now: addDays(T, 400),
      seed: 3,
    });
    expect(result.sample).toEqual({ seed: 3, requested: 2, candidates: 3, drawn: 2 });

    const [stored] = (await getBacktestResults()) as Array<Record<string, any>>;
    expect(stored.modelAlpha).toBeCloseTo(result.modelAlpha as number, 10);
    expect(stored.evaluation).toMatchObject({
      asset: 'raw',
      purpose: 'research',
      labelPolicyVersion: 'forecast-label/1',
      evaluatedAsOf: addDays(T, 400),
      sample: { seed: 3, requested: 2, candidates: 3, drawn: 2 },
      labelCoverage: { total: 2, resolved: 2 },
    });
  });
});

describe('statistical walk-forward label', () => {
  it('does not pair a cutoff with an arbitrarily late next quote', () => {
    const weekly = Array.from({ length: 12 }, (_, i) => ({
      date: addDays('2025-01-06', i * 7),
      price: 10 + i * 0.1,
    }));
    // Nothing for 400 days, then one print. No 30 day outcome exists for any cutoff.
    const series = [...weekly, { date: addDays(weekly[11].date, 400), price: 30 }];

    const { predicted, actual } = walkForwardApproach(series, 'baseline_flat', 30, 8);

    expect(actual).toEqual([]);
    expect(predicted).toEqual([]);
  });
});

describe('raw and slab backtests share one tolerance', () => {
  const run = async (offsetFromTarget: number) => {
    const exitDate = addDays(T, 90 + offsetFromTarget);
    const uid = await addRawCard({ cardId: 'syn-raw', cardName: 'Raw Twin' });
    await addRawQuotes(uid, history(3));
    await addRawQuotes(uid, [[exitDate, 60]]);

    await addSlabCard({ cardId: 'syn-slab', cardName: 'Slab Twin', currentPrice: 400 });
    await addSlabQuotes(
      'syn-slab',
      history(3).map(([d, p]) => [d, p * 10] as [string, number])
    );
    await addSlabQuotes('syn-slab', [[exitDate, 600]]);

    const raw = await runBacktest(T, 90, ['syn-raw'], FILTER, undefined, undefined, CLOCK);
    const slab = await runSlabBacktest(T, 90, ['syn-slab'], undefined, CLOCK);
    expect(raw.cardResults).toHaveLength(1);
    expect(slab.cardResults).toHaveLength(1);
    return {
      raw: raw.cardResults[0].actualReturn !== null,
      slab: slab.cardResults[0].actualReturn !== null,
    };
  };

  it('both accept a quote 5 days before the 90 day target', async () => {
    expect(await run(-5)).toEqual({ raw: true, slab: true });
  });

  it('both reject a quote 12 days after the 90 day target', async () => {
    expect(await run(12)).toEqual({ raw: false, slab: false });
  });
});
