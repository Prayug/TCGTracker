/**
 * Calibration never trains on its own test: research backtests store nothing,
 * models are partitioned by asset, a point-in-time model only sees labels that
 * were known at its cutoff, and every live model is recorded with its cutoffs.
 */
import { getDb } from '../../../db/database';
import { dbAll, dbRun } from '../../../db/promisified';
import { runBacktest } from '../../../services/backtestEngine';
import { DEFAULT_CARD_QUALITY_FILTER } from '../../../services/predictionEngine';
import {
  buildCalibrationModel,
  calibrationForBacktest,
  collectForwardTestSamples,
  collectSlabForwardTestSamples,
  getCalibrationModels,
  getLiveCalibration,
  harvestBacktestSamples,
  invalidateCalibrationCache,
  rebuildAllCalibrationModels,
  storeBacktestSamples,
} from '../../../services/returnCalibration';
import { addCalibrationPeriod } from '../../timeTravel/scenario';
import {
  addRawCard,
  addRawQuotes,
  clearSyntheticData,
  createSyntheticSchema,
  dropSyntheticSchema,
  syntheticPath,
} from '../../timeTravel/syntheticMarket';
import { labelMigrations } from '../migrations';
import { LABEL_POLICY_VERSION, addDays } from '../policy';

jest.setTimeout(120000);

const T = '2026-03-01';
const FILTER = { ...DEFAULT_CARD_QUALITY_FILTER, excludeStagnant: false };
const count = async (sql: string, params: unknown[] = []) =>
  (await dbAll<{ n: number }>(sql, params))[0].n;

beforeAll(async () => {
  await createSyntheticSchema();
});

beforeEach(async () => {
  await clearSyntheticData();
  invalidateCalibrationCache();
});

afterAll(async () => {
  await dropSyntheticSchema();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

async function addCards(n: number): Promise<void> {
  for (let i = 1; i <= n; i++) {
    const uid = await addRawCard({ cardId: `cal-${i}`, cardName: `Calibration Card ${i}` });
    await addRawQuotes(
      uid,
      syntheticPath({
        start: addDays(T, -59),
        points: 150,
        startPrice: 30 + i,
        drift: 0.001,
        seed: i,
      })
    );
  }
}

describe('research runs and calibration samples', () => {
  it('a research backtest stores no calibration samples', async () => {
    await addCards(3);
    const result = await runBacktest(T, 30, undefined, FILTER, undefined, undefined, {
      now: addDays(T, 80),
    });
    expect(result.purpose).toBe('research');
    expect(result.cardResults.filter((c) => c.actualReturn !== null)).toHaveLength(3);

    expect(await storeBacktestSamples(result)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM calibration_samples`)).toBe(0);
  });

  it('a harvest stores matured outcomes with their provenance, once', async () => {
    await addCards(3);
    const now = addDays(T, 80);
    expect(await harvestBacktestSamples([T], 30, 10, { now, seed: 5 })).toBe(3);
    expect(await harvestBacktestSamples([T], 30, 10, { now, seed: 5 })).toBe(0);

    const rows = await dbAll<Record<string, unknown>>(
      `SELECT source, asset, prediction_date, label_observed_on, label_policy_version
       FROM calibration_samples`
    );
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toEqual({
        source: 'backtest',
        asset: 'raw',
        prediction_date: T,
        label_observed_on: addDays(T, 30),
        label_policy_version: LABEL_POLICY_VERSION,
      });
    }
  });

  it('a harvest skips a cutoff whose labels have not matured', async () => {
    await addCards(3);
    expect(await harvestBacktestSamples([T], 30, 10, { now: addDays(T, 32) })).toBe(0);
    expect(await harvestBacktestSamples([T], 30, 10, { now: addDays(T, 33) })).toBe(3);
  });
});

describe('point-in-time calibration', () => {
  const relation = (signal: number) => 0.02 + signal * 0.25;

  it('uses only labels that were known at the cutoff', async () => {
    await addCalibrationPeriod({
      tag: 'early',
      firstPredictionDate: addDays(T, -100),
      count: 40,
      relation,
      seed: 1,
    });
    const asOf = await buildCalibrationModel(30, T);
    expect(asOf).toMatchObject({
      sampleCount: 40,
      asset: 'raw',
      eligibleLabelCutoff: T,
      labelPolicyVersion: LABEL_POLICY_VERSION,
    });

    // Predictions made before the cutoff whose outcome arrived after it.
    await addCalibrationPeriod({
      tag: 'straddling',
      firstPredictionDate: addDays(T, -25),
      count: 60,
      relation: () => 0.9,
      seed: 2,
    });
    const again = await buildCalibrationModel(30, T);
    expect(again?.sampleCount).toBe(40);
    expect(again?.sampleFingerprint).toBe(asOf?.sampleFingerprint);
    expect((await buildCalibrationModel(30, addDays(T, 60)))?.sampleCount).toBe(100);
    // A point-in-time build writes nothing.
    expect(await count(`SELECT COUNT(*) AS n FROM calibration_model`)).toBe(0);
    expect(await count(`SELECT COUNT(*) AS n FROM calibration_artifacts`)).toBe(0);
  });

  it("replaces today's live curve in a backtest of an earlier date", async () => {
    await addCalibrationPeriod({
      tag: 'early',
      firstPredictionDate: addDays(T, -100),
      count: 40,
      relation,
      seed: 1,
    });
    await addCalibrationPeriod({
      tag: 'later',
      firstPredictionDate: addDays(T, 10),
      count: 60,
      relation: () => 0.9,
      seed: 2,
    });
    await rebuildAllCalibrationModels('raw', { now: addDays(T, 120) });
    const live = await getCalibrationModels();
    expect(live[30]?.sampleCount).toBe(100);

    const used = await calibrationForBacktest(live, T, 'raw');
    expect(used.basis).toBe('as_of');
    expect(used.rejectedLookAheadHorizons).toEqual([7, 30]);
    expect(used.models?.[30]?.sampleCount).toBe(40);
    expect(used.models?.[30]?.eligibleLabelCutoff).toBe(T);

    // A model that is already point-in-time for the cutoff is kept as given.
    const kept = await calibrationForBacktest(used.models, addDays(T, 5), 'raw');
    expect(kept.rejectedLookAheadHorizons).toEqual([]);
    expect(kept.models?.[30]).toBe(used.models?.[30]);
  });

  it('ignores backtest samples that predate the label policy', async () => {
    await addCalibrationPeriod({
      tag: 'legacy',
      firstPredictionDate: addDays(T, -100),
      count: 40,
      relation,
      seed: 1,
    });
    await dbRun(`UPDATE calibration_samples SET source = 'backtest', label_policy_version = NULL`);
    expect(await buildCalibrationModel(30, T)).toBeNull();
  });
});

describe('asset partitions and artifacts', () => {
  it('keeps slab outcomes out of the raw curve and flags a borrowed curve', async () => {
    await addCalibrationPeriod({
      tag: 'raw',
      firstPredictionDate: addDays(T, -100),
      count: 40,
      relation: (s) => s * 0.2,
      seed: 1,
    });
    await dbRun(
      `INSERT INTO calibration_samples
         (horizon, card_id, run_id, signal_score, predicted_return, actual_return, source,
          prediction_date, asset, label_observed_on, label_policy_version)
       SELECT horizon, 'slab-' || card_id, run_id, signal_score, predicted_return, 0.5,
              'slab_forward_test', prediction_date, 'psa10', label_observed_on, label_policy_version
       FROM calibration_samples WHERE horizon = 30`
    );
    const now = addDays(T, 10);
    await rebuildAllCalibrationModels('raw', { now });
    await rebuildAllCalibrationModels('psa10', { now });

    const raw = await getLiveCalibration('raw');
    const slab = await getLiveCalibration('psa10');
    expect(raw.models[30]?.sampleCount).toBe(40);
    expect(raw.models[30]?.marketMedianReturn).toBeLessThan(0.1);
    expect(slab.models[30]).toMatchObject({ asset: 'psa10', sampleCount: 40 });
    expect(slab.models[30]?.marketMedianReturn).toBeCloseTo(0.5, 6);
    expect(slab.basis[30]).toBe('own');
    // No slab outcomes at 7 days: the raw curve stands in and is labelled.
    expect(slab.basis[7]).toBe('raw_fallback');
    expect(slab.models[7]?.asset).toBe('raw');
    expect(slab.basis[90]).toBe('none');
  });

  it('records each live model as a versioned artifact with its cutoffs', async () => {
    await addCalibrationPeriod({
      tag: 'first',
      firstPredictionDate: addDays(T, -100),
      count: 40,
      relation: (s) => s * 0.2,
      seed: 1,
    });
    await rebuildAllCalibrationModels('raw', { now: T });
    await rebuildAllCalibrationModels('raw', { now: T });
    let artifacts = await dbAll<Record<string, unknown>>(
      `SELECT version, is_active, sample_count, training_cutoff, eligible_label_cutoff,
              label_policy_version, sample_fingerprint
       FROM calibration_artifacts WHERE asset = 'raw' AND horizon = 30 ORDER BY id`
    );
    // Rebuilding from the same samples is the same artifact.
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      is_active: 1,
      sample_count: 40,
      training_cutoff: addDays(T, -81),
      eligible_label_cutoff: T,
      label_policy_version: LABEL_POLICY_VERSION,
    });
    expect(String(artifacts[0].version)).toContain(String(artifacts[0].sample_fingerprint));

    await addCalibrationPeriod({
      tag: 'second',
      firstPredictionDate: addDays(T, -20),
      count: 40,
      relation: () => 0.4,
      seed: 2,
    });
    await rebuildAllCalibrationModels('raw', { now: addDays(T, 40) });
    artifacts = await dbAll<Record<string, unknown>>(
      `SELECT version, is_active, sample_count, eligible_label_cutoff
       FROM calibration_artifacts WHERE asset = 'raw' AND horizon = 30 ORDER BY id`
    );
    expect(artifacts.map((a) => [a.is_active, a.sample_count, a.eligible_label_cutoff])).toEqual([
      [0, 40, T],
      [1, 80, addDays(T, 40)],
    ]);
    expect(artifacts[0].version).not.toBe(artifacts[1].version);
  });
});

describe('forward-test outcomes', () => {
  async function addForwardOutcome(
    tables: { runs: string; predictions: string; results: string },
    predictionDate: string,
    labelPolicySince: string | null
  ): Promise<void> {
    await dbRun(`INSERT OR IGNORE INTO ${tables.runs} (id) VALUES (1)`);
    await dbRun(
      `INSERT INTO ${tables.predictions}
         (id, run_id, card_id, prediction_date, current_price, expected_30d_return, signal_score)
       VALUES (1, 1, 'fw-1', ?, 50, 0.1, 0.3)`,
      [predictionDate]
    );
    await dbRun(
      `INSERT INTO ${tables.results}
         (prediction_id, actual_30d_price, actual_30d_return, label_policy_since)
       VALUES (1, 60, 0.2, ?)`,
      [labelPolicySince]
    );
  }
  const RAW = {
    runs: 'prediction_runs',
    predictions: 'card_predictions',
    results: 'prediction_results',
  };
  const SLAB = {
    runs: 'slab_prediction_runs',
    predictions: 'slab_predictions',
    results: 'slab_prediction_results',
  };

  it('become samples only once the whole label window has closed', async () => {
    await addForwardOutcome(RAW, T, addDays(T, 7));
    expect(await collectForwardTestSamples(undefined, { now: addDays(T, 32) })).toBe(0);
    expect(await collectForwardTestSamples(undefined, { now: addDays(T, 33) })).toBe(1);
    const [row] = await dbAll<Record<string, unknown>>(
      `SELECT asset, source, label_observed_on, label_policy_version FROM calibration_samples`
    );
    expect(row).toEqual({
      asset: 'raw',
      source: 'forward_test',
      label_observed_on: addDays(T, 33),
      label_policy_version: LABEL_POLICY_VERSION,
    });
  });

  it('keep a legacy raw outcome but mark it as scored before the policy', async () => {
    await addForwardOutcome(RAW, T, null);
    expect(await collectForwardTestSamples(undefined, { now: addDays(T, 40) })).toBe(1);
    const [row] = await dbAll<{ label_policy_version: string | null }>(
      `SELECT label_policy_version FROM calibration_samples`
    );
    expect(row.label_policy_version).toBeNull();
  });

  it('start the slab partition from policy-scored outcomes only', async () => {
    await addForwardOutcome(SLAB, T, null);
    expect(await collectSlabForwardTestSamples(undefined, { now: addDays(T, 40) })).toBe(0);
    // Scored by the policy, but this window had already been due beforehand.
    await dbRun(`UPDATE slab_prediction_results SET label_policy_since = ?`, [addDays(T, 31)]);
    expect(await collectSlabForwardTestSamples(undefined, { now: addDays(T, 40) })).toBe(0);
    await dbRun(`UPDATE slab_prediction_results SET label_policy_since = ?`, [addDays(T, 7)]);
    expect(await collectSlabForwardTestSamples(undefined, { now: addDays(T, 40) })).toBe(1);
    expect(await count(`SELECT COUNT(*) AS n FROM calibration_samples WHERE asset = 'psa10'`)).toBe(
      1
    );
  });
});

describe('label migrations', () => {
  it('are numbered 160 to 169 and can run again without changing anything', async () => {
    expect(labelMigrations.map((m) => m.id)).toEqual([160, 161, 162, 163]);
    const columns = async (table: string) =>
      (await dbAll<{ name: string }>(`PRAGMA table_info(${table})`)).map((c) => c.name);
    const before = await columns('calibration_samples');
    for (const migration of labelMigrations) await migration.up(getDb());
    expect(await columns('calibration_samples')).toEqual(before);
    expect(before).toEqual(
      expect.arrayContaining(['asset', 'label_observed_on', 'label_policy_version'])
    );
    expect(await columns('backtest_runs')).toContain('evaluation_json');
    expect(await columns('slab_prediction_results')).toContain('label_policy_since');
  });
});
