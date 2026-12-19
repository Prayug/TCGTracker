/**
 * Look-ahead leakage test. A backtest is run at a cutoff the way the API runs
 * it (today's live calibration passed in, a sampled raw universe, the default
 * slab universe). Then the future arrives: prices spike and collapse,
 * populations jump, new cards start trading, the live calibration is retrained
 * on later outcomes and the wall clock moves on by months. The same backtest
 * at the same cutoff must say exactly what it said before; only labels may
 * change.
 */
import { getDb } from '../../../db/database';
import { runBacktest } from '../../../services/backtestEngine';
import { DEFAULT_CARD_QUALITY_FILTER } from '../../../services/predictionEngine';
import {
  getCalibrationModels,
  rebuildAllCalibrationModels,
} from '../../../services/returnCalibration';
import { runSlabBacktest } from '../../../services/slabBacktestEngine';
import { addDays } from '../../labels/policy';
import { Scenario, appendFuture, buildScenario } from '../scenario';
import { createSyntheticSchema, dropSyntheticSchema } from '../syntheticMarket';

const FILTER = { ...DEFAULT_CARD_QUALITY_FILTER, excludeStagnant: false };

// The engines do real work per card; leave room on a loaded machine.
jest.setTimeout(120000);
const HORIZON = 30;
const SAMPLE_SIZE = 10;
const SEED = 11;

type Result = Awaited<ReturnType<typeof runBacktest>>;

/** Everything a forecast said about each card, without its outcome. */
const said = (result: Result) =>
  result.cardResults
    .map((c) => ({
      cardId: c.cardId,
      currentPrice: c.currentPrice,
      predictedReturn: c.predictedReturn,
      category: c.category,
      signalScore: c.signalScore,
      liquidityScore: c.liquidityScore,
      dataQualityScore: c.dataQualityScore,
      riskScore: c.riskScore,
    }))
    .sort((a, b) => a.cardId.localeCompare(b.cardId));

const ranks = (result: Result) =>
  [...result.cardResults]
    .sort((a, b) => b.predictedReturn - a.predictedReturn || a.cardId.localeCompare(b.cardId))
    .map((c) => c.cardId);

const outcomes = (result: Result) =>
  Object.fromEntries(result.cardResults.map((c) => [c.cardId, c.actualReturn]));

async function runAsTheApiDoes(cutoff: string, now: string) {
  const live = await getCalibrationModels();
  const raw = await runBacktest(cutoff, HORIZON, undefined, FILTER, SAMPLE_SIZE, live, {
    now,
    seed: SEED,
    persist: false,
  });
  const slab = await runSlabBacktest(cutoff, HORIZON, undefined, undefined, {
    now,
    persist: false,
  });
  return { raw, slab, liveModel: JSON.stringify(live[HORIZON]) };
}

let scenario: Scenario;
let before: Awaited<ReturnType<typeof runAsTheApiDoes>>;
let after: Awaited<ReturnType<typeof runAsTheApiDoes>>;

beforeAll(async () => {
  // Only the calendar is faked; timers stay real for the database driver.
  jest.useFakeTimers({
    now: new Date('2026-03-02T12:00:00Z'),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
  await createSyntheticSchema();
  scenario = await buildScenario();
  await rebuildAllCalibrationModels();
  before = await runAsTheApiDoes(scenario.cutoff, addDays(scenario.cutoff, 1));

  await appendFuture(scenario);
  jest.setSystemTime(new Date('2026-10-20T12:00:00Z'));
  await rebuildAllCalibrationModels();
  after = await runAsTheApiDoes(scenario.cutoff, addDays(scenario.cutoff, 200));
}, 120000);

afterAll(async () => {
  jest.useRealTimers();
  await dropSyntheticSchema();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('a backtest at a fixed cutoff does not see the future', () => {
  it('scores a real universe at the cutoff', () => {
    expect(before.raw.cardResults).toHaveLength(SAMPLE_SIZE);
    expect(before.slab.cardResults).toHaveLength(scenario.slabCardIds.length);
  });

  it('keeps the raw universe, features and predictions', () => {
    expect(said(after.raw)).toEqual(said(before.raw));
  });

  it('keeps the slab universe, features and predictions', () => {
    expect(said(after.slab)).toEqual(said(before.slab));
  });

  it('keeps the ranking', () => {
    expect(ranks(after.raw)).toEqual(ranks(before.raw));
    expect(ranks(after.slab)).toEqual(ranks(before.slab));
  });

  it('never admits a card that only started trading after the cutoff', () => {
    const ids = [...after.raw.cardResults, ...after.slab.cardResults].map((c) => c.cardId);
    expect(ids).not.toContain(scenario.futureOnlyRawCardId);
    expect(ids).not.toContain(scenario.futureOnlySlabCardId);
  });

  it('keeps a slab whose price collapsed afterwards', () => {
    expect(after.slab.cardResults.map((c) => c.cardId)).toContain(scenario.crashedSlabCardId);
  });

  it('lets the live calibration move on without it', () => {
    expect(before.liveModel).not.toBe('null');
    expect(after.liveModel).not.toEqual(before.liveModel);
  });

  it('changes only the labels, which mature', () => {
    expect(Object.values(outcomes(before.raw)).every((r) => r === null)).toBe(true);
    expect(Object.values(outcomes(before.slab)).every((r) => r === null)).toBe(true);

    expect(Object.values(outcomes(after.slab)).every((r) => r !== null)).toBe(true);
    expect(outcomes(after.slab)[scenario.spikedSlabCardId]).toBeGreaterThan(5);
    expect(outcomes(after.slab)[scenario.crashedSlabCardId]).toBeLessThan(-0.8);
    expect(Object.values(outcomes(after.raw)).every((r) => r !== null)).toBe(true);
  });
});
