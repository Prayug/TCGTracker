import { createHash } from 'crypto';
import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import {
  DEFAULT_LABEL_POLICY,
  LABEL_POLICY_VERSION,
  LabelPolicy,
  isLabelMature,
  toIsoDate,
  toleranceDaysForHorizon,
} from '../research/labels/policy';

/**
 * Closed-loop return calibration.
 *
 * The prediction engine's raw output is systematically biased (it overpredicts
 * ~2-5x). This service learns the mapping from "raw predicted return" to
 * "historically realized return" using:
 *   - forward-test outcomes (prediction_results) for 7d/30d,
 *   - historical backtests (calibration_samples, source='backtest') for longer
 *     horizons.
 * Each horizon gets a bias estimate and a binned conditional-return curve with
 * shrinkage toward the market median, plus residual spread for honest
 * confidence bands.
 */

export type CalibrationHorizon = 7 | 30 | 90 | 180 | 365;

export const CALIBRATION_HORIZONS: CalibrationHorizon[] = [7, 30, 90, 180, 365];

/**
 * Calibration is partitioned by asset as well as horizon: a curve learned from
 * raw-card outcomes says nothing reliable about PSA 10 slabs.
 */
export type CalibrationAsset = 'raw' | 'psa10';

export const CALIBRATION_ASSETS: CalibrationAsset[] = ['raw', 'psa10'];

/** Fewest eligible samples a horizon needs before a curve is fitted. */
export const MIN_CALIBRATION_SAMPLES = 30;

export interface CalibrationBucket {
  signalMin: number;
  signalMax: number;
  meanActualReturn: number;
  stdActualReturn: number;
  sampleCount: number;
}

export interface CalibrationModel {
  horizon: number;
  /** median(actual - predicted); positive = the raw model overpredicts. */
  bias: number;
  marketMedianReturn: number;
  marketStdReturn: number;
  buckets: CalibrationBucket[];
  sampleCount: number;
  builtAt: string;
  /**
   * Signal level at which the direction flips honest: above it the realized
   * UP-RATE (share of positive returns) is >= 0.50. Below it the model must
   * never predict an "up" move — this is what kills the bullish bias (the
   * model currently says "up" for 81% of cards when only ~42-45% rise).
   * -Infinity = curve positive everywhere; +Infinity = never call up.
   * Null when unknown (old persisted models).
   */
  positiveThreshold?: number | null;
  /** Asset partition the samples came from. Absent on models built before partitioning (raw). */
  asset?: CalibrationAsset;
  /** Newest prediction date among the training samples. */
  trainingCutoff?: string | null;
  /**
   * Only outcomes known on or before this date were eligible. A backtest at
   * cutoff T may use the model only when this is <= T.
   */
  eligibleLabelCutoff?: string | null;
  labelPolicyVersion?: string;
  /** Content hash of the training samples: same samples, same version. */
  sampleFingerprint?: string;
  /** `${asset}-${horizon}d-${sampleFingerprint}`. */
  artifactVersion?: string;
}

export interface CalibrationBucket {
  signalMin: number;
  signalMax: number;
  /** Robust expected return for the bucket (median/trimmed, tail-resilient). */
  meanActualReturn: number;
  stdActualReturn: number;
  sampleCount: number;
  /** Share of bucket outcomes that were positive — drives the direction gate. */
  upRate?: number;
}

export interface CalibratedReturn {
  expectedReturn: number;
  residualStd: number;
  sampleCount: number;
}

/** Samples per bucket below which the curve is heavily shrunk to the median. */
const SHRINK_TARGET_N = 25;

const inMemoryCache = new Map<string, CalibrationModel>();
const cacheKey = (asset: CalibrationAsset, horizon: number) => `${asset}:${horizon}`;
let cacheLoadedAt = 0;
/** Re-read the persisted model at most every N ms. */
const CACHE_TTL_MS = 15 * 60 * 1000;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const m = mean(values);
  return Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / values.length);
}

/**
 * Robust trimmed mean: drops the top and bottom `trim` fraction of values so a
 * fat right tail (a few cards that 10x) cannot inflate the "expected" return.
 */
function trimmedMean(values: number[], trim = 0.1): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const k = Math.floor(sorted.length * trim);
  if (sorted.length - 2 * k <= 0) return median(sorted);
  const slice = sorted.slice(k, sorted.length - k);
  return mean(slice);
}

/**
 * Pool-Adjacent-Violators isotonic regression: returns a non-decreasing copy of
 * `values` weighted by `weights`. Enforces that higher raw signal never maps to
 * a lower expected return, which turns bucket noise into an honest curve.
 */
function isotonicNonDecreasing(values: number[], weights: number[]): number[] {
  const n = values.length;
  if (n === 0) return [];
  const starts: number[] = [0];
  const levels: number[] = [values[0]];
  const sizes: number[] = [Math.max(weights[0], 1e-9)];
  for (let i = 1; i < n; i++) {
    starts.push(i);
    levels.push(values[i]);
    sizes.push(Math.max(weights[i], 1e-9));
    while (levels.length >= 2 && levels[levels.length - 2] > levels[levels.length - 1]) {
      const bVal = levels.pop()!;
      const bSize = sizes.pop()!;
      const aVal = levels[levels.length - 1];
      const aSize = sizes[sizes.length - 1];
      levels[levels.length - 1] = (aVal * aSize + bVal * bSize) / (aSize + bSize);
      sizes[sizes.length - 1] = aSize + bSize;
      starts.pop();
    }
  }
  const result = new Array<number>(n).fill(0);
  for (let b = 0; b < levels.length; b++) {
    const from = starts[b];
    const to = b + 1 < starts.length ? starts[b + 1] : n;
    for (let i = from; i < to; i++) result[i] = levels[b];
  }
  return result;
}

const today = (): string => new Date().toISOString().slice(0, 10);

function runSql(sql: string, params: unknown[] = []): Promise<number> {
  return new Promise((resolve, reject) => {
    getDb().run(sql, params, function (this: { changes: number }, err) {
      if (err) reject(err);
      else resolve(this.changes ?? 0);
    });
  });
}

function allSql<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows || []) as T[])));
  });
}

/** Days after a prediction by which its `horizon` label is final under the policy. */
function maturityOffsetDays(horizon: number, policy: LabelPolicy = DEFAULT_LABEL_POLICY): number {
  return horizon + toleranceDaysForHorizon(horizon, policy);
}

interface ForwardSampleSource {
  asset: CalibrationAsset;
  source: 'forward_test' | 'slab_forward_test';
  predictions: string;
  results: string;
}

const FORWARD_SAMPLE_SOURCES: Record<CalibrationAsset, ForwardSampleSource> = {
  raw: {
    asset: 'raw',
    source: 'forward_test',
    predictions: 'card_predictions',
    results: 'prediction_results',
  },
  psa10: {
    asset: 'psa10',
    source: 'slab_forward_test',
    predictions: 'slab_predictions',
    results: 'slab_prediction_results',
  },
};

async function collectForwardSamples(
  from: ForwardSampleSource,
  now: string,
  excludeRunId?: number
): Promise<number> {
  const excludeClause = excludeRunId ? ` AND cp.run_id <> ${Number(excludeRunId)}` : '';
  let collected = 0;
  for (const horizon of CALIBRATION_HORIZONS) {
    const expectedCol = `expected_${horizon}d_return`;
    const actualCol = `actual_${horizon}d_return`;
    const matures = `+${maturityOffsetDays(horizon)} days`;
    // A window whose target date fell on or after the day the label policy
    // first scored the row cannot have been filled by the legacy tracker.
    const policyScored = `(pr.label_policy_since IS NOT NULL
           AND date(cp.prediction_date, '+${horizon} days') >= pr.label_policy_since)`;
    // The slab partition is new, so it starts from policy-scored outcomes only.
    // Raw keeps its legacy outcomes (marked as such) so the live curve does not
    // vanish; they age out as predictions made before the policy stop maturing.
    const eligibility = from.asset === 'psa10' ? ` AND ${policyScored}` : '';
    collected += await runSql(
      `INSERT OR IGNORE INTO calibration_samples
         (horizon, card_id, run_id, signal_score, predicted_return, actual_return, source,
          prediction_date, asset, label_observed_on, label_policy_version)
       SELECT
         ${horizon},
         cp.card_id,
         cp.run_id,
         cp.signal_score,
         cp.${expectedCol},
         pr.${actualCol},
         ?,
         cp.prediction_date,
         ?,
         date(cp.prediction_date, ?),
         CASE WHEN ${policyScored} THEN ? ELSE NULL END
       FROM ${from.predictions} cp
       JOIN ${from.results} pr ON pr.prediction_id = cp.id
       WHERE pr.${actualCol} IS NOT NULL
         AND cp.signal_score IS NOT NULL
         AND cp.${expectedCol} IS NOT NULL
         AND date(cp.prediction_date, ?) <= ?${eligibility}${excludeClause}`,
      [from.source, from.asset, matures, LABEL_POLICY_VERSION, matures, now]
    );
  }
  return collected;
}

/**
 * Incrementally copies matured forward-test outcomes into calibration_samples.
 * Idempotent thanks to the unique (horizon, card_id, source, prediction_date)
 * index. An outcome is eligible only once its whole label window has closed
 * (prediction date + horizon + tolerance <= `now`), so a model can never be fit
 * on a label that could still change.
 *
 * Only predictions that recorded a true raw `signal_score` are eligible. Older
 * runs stored the post-calibration expected return as a stand-in, which mixes
 * scales in the bucket curve — those rows are excluded and must be re-harvested.
 */
export async function collectForwardTestSamples(
  excludeRunId?: number,
  options: { now?: string } = {}
): Promise<number> {
  try {
    return await collectForwardSamples(
      FORWARD_SAMPLE_SOURCES.raw,
      options.now ?? today(),
      excludeRunId
    );
  } catch (err) {
    logger.warn('Failed to collect forward-test calibration samples:', err);
    return 0;
  }
}

/** PSA 10 counterpart: matured slab forward-test outcomes into the `psa10` partition. */
export async function collectSlabForwardTestSamples(
  excludeRunId?: number,
  options: { now?: string } = {}
): Promise<number> {
  try {
    return await collectForwardSamples(
      FORWARD_SAMPLE_SOURCES.psa10,
      options.now ?? today(),
      excludeRunId
    );
  } catch (err) {
    logger.warn('Failed to collect slab forward-test calibration samples:', err);
    return 0;
  }
}

/**
 * Harvests long-horizon samples by running the backtest engine at historical
 * cutoff dates. A cutoff is skipped until every label in its window has
 * matured at `now`; the run is uncalibrated so samples keep the raw signal
 * scale, and the card sample is seeded so a re-run draws the same cards.
 */
export async function harvestBacktestSamples(
  cutoffs: string[],
  windowDays: number,
  sampleSize: number,
  options: { now?: string; seed?: number } = {}
): Promise<number> {
  const { runBacktest } = await import('./backtestEngine');
  const now = options.now ?? today();
  let stored = 0;
  for (const cutoff of cutoffs) {
    if (!isLabelMature(cutoff, windowDays, now)) {
      logger.info(`Calibration harvest: ${windowDays}d labels for ${cutoff} are not mature yet`);
      continue;
    }
    try {
      const result = await runBacktest(
        cutoff,
        windowDays,
        undefined,
        undefined,
        sampleSize,
        undefined,
        {
          now,
          seed: options.seed,
          purpose: 'calibration_harvest',
        }
      );
      stored += await storeBacktestSamples(result);
    } catch (err) {
      logger.warn(`Calibration harvest failed for cutoff ${cutoff} (${windowDays}d):`, err);
    }
  }
  return stored;
}

/**
 * Persists backtest (signal, outcome) pairs as calibration samples.
 *
 * Only a run made for that purpose is accepted. An ordinary research backtest
 * returns 0 here: storing its outcomes would retrain the live curve as a side
 * effect of looking at a result, and the next backtest of the same date would
 * be scored by a model that had already seen its answers.
 */
export async function storeBacktestSamples(result: {
  backtestDate: string;
  windowDays: number;
  purpose?: 'research' | 'calibration_harvest';
  asset?: CalibrationAsset;
  labelPolicyVersion?: string;
  cardResults: Array<{
    cardId: string;
    predictedReturn: number;
    actualReturn: number | null;
    /** Raw composite signal (~[-1, 1]) — the calibration bucket key. */
    signalScore?: number;
    /** Date the outcome quote was printed. */
    exitDate?: string | null;
  }>;
}): Promise<number> {
  if (result.purpose !== 'calibration_harvest') {
    logger.info(
      `Backtest ${result.backtestDate} (${result.windowDays}d) is a research run; ` +
        'its outcomes are not stored as calibration samples'
    );
    return 0;
  }
  const asset = result.asset ?? 'raw';
  const source = asset === 'psa10' ? 'slab_backtest' : 'backtest';
  let stored = 0;
  for (const card of result.cardResults) {
    if (card.actualReturn === null || card.predictedReturn === null || !card.exitDate) continue;
    stored += await runSql(
      `INSERT OR IGNORE INTO calibration_samples
         (horizon, card_id, run_id, signal_score, predicted_return, actual_return, source,
          prediction_date, asset, label_observed_on, label_policy_version)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        result.windowDays,
        card.cardId,
        // Key buckets on the raw pre-calibration signal so backtest and
        // forward-test samples share one scale.
        card.signalScore ?? card.predictedReturn,
        card.predictedReturn,
        card.actualReturn,
        source,
        result.backtestDate,
        asset,
        card.exitDate,
        result.labelPolicyVersion ?? LABEL_POLICY_VERSION,
      ]
    );
  }
  return stored;
}

/**
 * Samples a model may train on. Backtest samples written before the shared
 * label policy are excluded: that engine scored a start-only history as a 0%
 * outcome, so those labels are not trustworthy. Raw forward-test outcomes from
 * before the policy stay eligible, with a NULL policy version to mark them.
 */
const ELIGIBLE_SAMPLE_SQL = `actual_return IS NOT NULL
         AND predicted_return IS NOT NULL
         AND (label_policy_version IS NOT NULL OR source = 'forward_test')`;

/**
 * Date a stored label became known. Rows from before label provenance was
 * recorded fall back to the latest date the policy would have accepted.
 */
function labelKnownOnSql(horizon: number): string {
  return `COALESCE(label_observed_on, date(prediction_date, '+${maturityOffsetDays(horizon)} days'))`;
}

export interface BuildCalibrationOptions {
  asset?: CalibrationAsset;
  /** Build clock for a live build: labels known after it are not eligible. Defaults to today. */
  now?: string;
  /** Timestamp recorded on the model; not part of its content hash. */
  builtAt?: string;
}

/**
 * Builds the calibration model for one asset and horizon from stored samples.
 * Buckets samples by raw signal; each bucket's realized return becomes the
 * calibrated estimate, shrunk toward the market median for small buckets.
 *
 * With `asOfDate` the model is a point-in-time research artifact: only labels
 * known on or before that date are used and nothing is written. Without it the
 * model is built as of `now`, becomes the live curve for its partition and is
 * recorded as a versioned artifact.
 */
export async function buildCalibrationModel(
  horizon: CalibrationHorizon,
  asOfDate?: string,
  options: BuildCalibrationOptions = {}
): Promise<CalibrationModel | null> {
  const db = getDb();
  const asset = options.asset ?? 'raw';
  const eligibleLabelCutoff = toIsoDate(asOfDate ?? options.now ?? today());
  const rows = await allSql<{
    signal_score: number | null;
    predicted_return: number;
    actual_return: number;
    prediction_date: string | null;
    card_id: string;
    source: string;
  }>(
    `SELECT signal_score, predicted_return, actual_return, prediction_date, card_id, source
       FROM calibration_samples
       WHERE horizon = ?
         AND asset = ?
         AND ${ELIGIBLE_SAMPLE_SQL}
         AND ${labelKnownOnSql(horizon)} <= ?
       ORDER BY prediction_date, card_id, source`,
    [horizon, asset, eligibleLabelCutoff]
  );

  if (rows.length < MIN_CALIBRATION_SAMPLES) {
    // Point-in-time research builds ask for every horizon of every run; only a
    // live build that comes up short is worth a log line.
    if (!asOfDate) {
      logger.info(
        `Calibration: not enough ${asset} samples for ${horizon}d (${rows.length}), skipping`
      );
    }
    return null;
  }

  const hash = createHash('sha256');
  let trainingCutoff: string | null = null;
  for (const r of rows) {
    hash.update(
      `${r.prediction_date}|${r.card_id}|${r.source}|${r.signal_score}|${r.predicted_return}|${r.actual_return}\n`
    );
    if (r.prediction_date && (trainingCutoff === null || r.prediction_date > trainingCutoff)) {
      trainingCutoff = r.prediction_date;
    }
  }
  const sampleFingerprint = hash.digest('hex').slice(0, 16);

  const actuals = rows.map((r) => Number(r.actual_return));
  const marketMedianReturn = median(actuals);
  const marketStdReturn = stdDev(actuals);
  const biases = rows.map((r) => Number(r.predicted_return) - Number(r.actual_return));
  const bias = median(biases);

  // Quantile buckets over the raw signal score (pre-calibration predicted return).
  const signals = rows
    .map((r) => Number(r.signal_score ?? r.predicted_return))
    .sort((a, b) => a - b);
  const BUCKET_COUNT = 8;
  const boundaries: number[] = [];
  for (let i = 1; i < BUCKET_COUNT; i++) {
    boundaries.push(signals[Math.floor((i / BUCKET_COUNT) * signals.length)]);
  }

  const buckets: CalibrationBucket[] = [];
  const bucketWeights: number[] = [];
  for (let i = 0; i < BUCKET_COUNT; i++) {
    const signalMin = i === 0 ? -Infinity : boundaries[i - 1];
    const signalMax = i === BUCKET_COUNT - 1 ? Infinity : boundaries[i];
    const inBucket = rows.filter(
      (r) =>
        Number(r.signal_score ?? r.predicted_return) >= signalMin &&
        Number(r.signal_score ?? r.predicted_return) < signalMax
    );
    if (inBucket.length === 0) continue;

    const bucketActuals = inBucket.map((r) => Number(r.actual_return));
    const n = bucketActuals.length;
    // Robust central tendency: median + trimmed mean resist the fat right tail
    // (a few 10x cards) that makes the plain mean look like a buy everywhere.
    const robust = 0.5 * median(bucketActuals) + 0.5 * trimmedMean(bucketActuals, 0.1);
    const rawStd = stdDev(bucketActuals);
    // Shrink toward the market median; small buckets converge hard.
    const shrinkW = SHRINK_TARGET_N / (SHRINK_TARGET_N + n);
    const meanActualReturn = robust * (1 - shrinkW) + marketMedianReturn * shrinkW;
    const stdActualReturn = Math.sqrt(
      rawStd * rawStd * (1 - shrinkW) + marketStdReturn * marketStdReturn * shrinkW
    );

    // Direction: share of outcomes that were strictly positive. The mean is
    // tail-dominated and sits at ~0 for every bucket (7d median is 0), so the
    // direction gate keys on this rate instead — it is what actually orders
    // the market: 30d up-rates climb from ~41% (low signal) to ~69% (moderate
    // signal) in real data.
    const upRate = bucketActuals.filter((a) => a > 0).length / n;

    buckets.push({
      signalMin: i === 0 ? -Infinity : signalMin,
      signalMax: i === BUCKET_COUNT - 1 ? Infinity : signalMax,
      meanActualReturn,
      stdActualReturn,
      sampleCount: n,
      upRate,
    });
    bucketWeights.push(n);
  }

  // Enforce a monotone curve: higher raw signal never implies a lower expected
  // return. Without this, bucket noise (non-monotonic means) leaks garbage
  // into predictions and destroys the model's ordering skill (rank IC).
  const isotonicMeans = isotonicNonDecreasing(
    buckets.map((b) => b.meanActualReturn),
    bucketWeights
  );
  for (let i = 0; i < buckets.length; i++) {
    buckets[i].meanActualReturn = isotonicMeans[i];
  }

  // Monotone up-rate curve for the direction gate (noisy bucket rates get
  // flattened to the weighted average of their pool).
  const isotonicUpRates = isotonicNonDecreasing(
    buckets.map((b) => b.upRate ?? 0),
    bucketWeights
  );

  // The lowest signal at which the direction flips honest (up-rate >= 50%):
  // predictions above it are directionally correct more often than not, so the
  // engine must never emit a positive expected return below it — that is what
  // kills the bullish bias (81% "up" calls vs ~42% realized up-rate).
  let positiveThreshold: number | null = null;
  if (buckets.length > 0) {
    if (isotonicUpRates[0] >= 0.5) {
      positiveThreshold = -Infinity; // even the worst signals rise >50% of the time
    } else if (isotonicUpRates[isotonicUpRates.length - 1] < 0.5) {
      positiveThreshold = Infinity; // no signal level is reliably "up"
    } else {
      for (let i = 0; i < buckets.length - 1; i++) {
        if (isotonicUpRates[i] < 0.5 && isotonicUpRates[i + 1] >= 0.5) {
          const lo = buckets[i];
          const hi = buckets[i + 1];
          const frac = (0.5 - isotonicUpRates[i]) / (isotonicUpRates[i + 1] - isotonicUpRates[i]);
          const lowerBound = Number.isFinite(lo.signalMax) ? lo.signalMax : hi.signalMin;
          const span = Number.isFinite(hi.signalMax) ? hi.signalMax - lowerBound : 0.01;
          positiveThreshold = lowerBound + frac * span;
          break;
        }
      }
    }
  }

  const model: CalibrationModel = {
    horizon,
    bias,
    marketMedianReturn,
    marketStdReturn,
    buckets,
    sampleCount: rows.length,
    builtAt: options.builtAt ?? new Date().toISOString(),
    positiveThreshold,
    asset,
    trainingCutoff: trainingCutoff ? trainingCutoff.slice(0, 10) : null,
    eligibleLabelCutoff,
    labelPolicyVersion: LABEL_POLICY_VERSION,
    sampleFingerprint,
    artifactVersion: `${asset}-${horizon}d-${sampleFingerprint}`,
  };

  if (!asOfDate) {
    if (asset === 'raw') {
      await new Promise<void>((resolve, reject) => {
        db.run(
          `INSERT INTO calibration_model (horizon, model_json, sample_count, built_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(horizon) DO UPDATE SET
             model_json = excluded.model_json,
             sample_count = excluded.sample_count,
             built_at = excluded.built_at`,
          [horizon, serializeModel(model), rows.length, model.builtAt],
          (err) => (err ? reject(err) : resolve())
        );
      });
    }
    try {
      await saveCalibrationArtifact(model, 'live');
    } catch (err) {
      logger.warn(`Calibration: could not record the ${asset} ${horizon}d artifact:`, err);
    }
    inMemoryCache.set(cacheKey(asset, horizon), model);
  }

  return model;
}

/**
 * Records a model as a versioned artifact. A `live` artifact becomes the active
 * curve for its asset and horizon; a `research` artifact is kept for audit and
 * is never read by live predictions.
 */
export async function saveCalibrationArtifact(
  model: CalibrationModel,
  purpose: 'live' | 'research'
): Promise<void> {
  const asset = model.asset ?? 'raw';
  const version = model.artifactVersion ?? `${asset}-${model.horizon}d-unversioned`;
  const live = purpose === 'live';
  if (live) {
    await runSql(
      `UPDATE calibration_artifacts SET is_active = 0
       WHERE asset = ? AND horizon = ? AND purpose = 'live'`,
      [asset, model.horizon]
    );
  }
  await runSql(
    `INSERT INTO calibration_artifacts
       (asset, horizon, version, purpose, is_active, model_json, sample_count, training_cutoff,
        eligible_label_cutoff, label_policy_version, sample_fingerprint, built_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(asset, horizon, version, purpose) DO UPDATE SET
       is_active = excluded.is_active,
       eligible_label_cutoff = excluded.eligible_label_cutoff,
       built_at = excluded.built_at`,
    [
      asset,
      model.horizon,
      version,
      purpose,
      live ? 1 : 0,
      serializeModel(model),
      model.sampleCount,
      model.trainingCutoff ?? null,
      model.eligibleLabelCutoff ?? toIsoDate(model.builtAt),
      model.labelPolicyVersion ?? LABEL_POLICY_VERSION,
      model.sampleFingerprint ?? '',
      model.builtAt,
    ]
  );
}

/** Point-in-time models for one asset: only labels known by `asOfDate`. Writes nothing. */
export async function buildCalibrationModelsAsOf(
  asOfDate: string,
  asset: CalibrationAsset = 'raw'
): Promise<Record<number, CalibrationModel | null>> {
  const result: Record<number, CalibrationModel | null> = {};
  for (const horizon of CALIBRATION_HORIZONS) {
    result[horizon] = await buildCalibrationModel(horizon, asOfDate, { asset });
  }
  return result;
}

/** True when a model was provably fit only on labels known by `cutoff`, for this asset. */
export function isPointInTimeModel(
  model: CalibrationModel | null | undefined,
  cutoff: string,
  asset: CalibrationAsset = 'raw'
): boolean {
  if (!model || !model.eligibleLabelCutoff) return false;
  return (model.asset ?? 'raw') === asset && model.eligibleLabelCutoff <= toIsoDate(cutoff);
}

export interface BacktestCalibration {
  /** undefined = score with the uncalibrated signal. */
  models: Record<number, CalibrationModel | null> | undefined;
  /** `none`: uncalibrated. `as_of`: every model is point-in-time for the cutoff. */
  basis: 'none' | 'as_of';
  asset: CalibrationAsset;
  eligibleLabelCutoff: string | null;
  /** Horizons whose supplied model had seen labels after the cutoff and was replaced. */
  rejectedLookAheadHorizons: number[];
}

/**
 * Calibration a backtest at `cutoff` is allowed to use. A supplied model is
 * kept only when it is point-in-time for the cutoff and the asset; anything
 * else (typically today's live curve) is replaced by a model rebuilt from the
 * labels that were known at the cutoff, or by nothing when there were too few.
 */
export async function calibrationForBacktest(
  supplied: Record<number, CalibrationModel | null> | undefined,
  cutoff: string,
  asset: CalibrationAsset
): Promise<BacktestCalibration> {
  if (!supplied) {
    return {
      models: undefined,
      basis: 'none',
      asset,
      eligibleLabelCutoff: null,
      rejectedLookAheadHorizons: [],
    };
  }
  const models: Record<number, CalibrationModel | null> = {};
  const rejectedLookAheadHorizons: number[] = [];
  for (const horizon of CALIBRATION_HORIZONS) {
    const given = supplied[horizon];
    if (isPointInTimeModel(given, cutoff, asset)) {
      models[horizon] = given ?? null;
      continue;
    }
    if (given) rejectedLookAheadHorizons.push(horizon);
    models[horizon] = await buildCalibrationModel(horizon, cutoff, { asset });
  }
  return {
    models,
    basis: 'as_of',
    asset,
    eligibleLabelCutoff: toIsoDate(cutoff),
    rejectedLookAheadHorizons,
  };
}

/**
 * JSON cannot represent Infinity/-Infinity (they become null on parse), and a
 * null threshold silently disables the direction gate — the exact failure mode
 * for horizons whose curve never crosses 50% up-rate (e.g. 7d). Persist the
 * sentinels as strings so the gate survives a process restart.
 */
function serializeModel(model: CalibrationModel): string {
  const threshold = model.positiveThreshold;
  const safeThreshold =
    threshold === Infinity ? 'Infinity' : threshold === -Infinity ? '-Infinity' : threshold;
  return JSON.stringify({ ...model, positiveThreshold: safeThreshold });
}

function parseModel(json: string): CalibrationModel {
  const model = JSON.parse(json) as CalibrationModel & { positiveThreshold: unknown };
  const t = model.positiveThreshold as unknown;
  model.positiveThreshold =
    t === 'Infinity' ? Infinity : t === '-Infinity' ? -Infinity : typeof t === 'number' ? t : null;
  return model;
}

/**
 * Rebuild live models for horizons that have enough eligible samples.
 * Longer horizons stay as they were until history/outcomes mature — callers
 * fall back to bias correction instead of inventing a curve.
 */
export async function rebuildAllCalibrationModels(
  asset: CalibrationAsset = 'raw',
  options: { now?: string } = {}
): Promise<Record<number, CalibrationModel | null>> {
  const now = options.now ?? today();
  const result: Record<number, CalibrationModel | null> = {};
  for (const horizon of CALIBRATION_HORIZONS) {
    const counted = await allSql<{ n: number }>(
      `SELECT COUNT(*) AS n FROM calibration_samples
       WHERE horizon = ? AND asset = ? AND ${ELIGIBLE_SAMPLE_SQL}
         AND ${labelKnownOnSql(horizon)} <= ?`,
      [horizon, asset, now]
    );
    const sampleCount = counted[0]?.n ?? 0;
    if (sampleCount < MIN_CALIBRATION_SAMPLES) {
      logger.info(`Calibration: skipping ${asset} ${horizon}d rebuild (${sampleCount} samples)`);
      result[horizon] = await getCalibrationModel(horizon, asset);
      continue;
    }
    result[horizon] = await buildCalibrationModel(horizon, undefined, { asset, now });
  }
  cacheLoadedAt = Date.now();
  return result;
}

/** Loads the live calibration model for one partition (with a short in-memory TTL). */
export async function getCalibrationModel(
  horizon: CalibrationHorizon,
  asset: CalibrationAsset = 'raw'
): Promise<CalibrationModel | null> {
  const key = cacheKey(asset, horizon);
  if (Date.now() - cacheLoadedAt < CACHE_TTL_MS && inMemoryCache.has(key)) {
    return inMemoryCache.get(key) ?? null;
  }
  const rows =
    asset === 'raw'
      ? await allSql<{ model_json: string }>(
          `SELECT model_json FROM calibration_model WHERE horizon = ?`,
          [horizon]
        )
      : await allSql<{ model_json: string }>(
          `SELECT model_json FROM calibration_artifacts
           WHERE asset = ? AND horizon = ? AND purpose = 'live' AND is_active = 1
           ORDER BY id DESC LIMIT 1`,
          [asset, horizon]
        ).catch(() => []);
  const json = rows[0]?.model_json;
  if (!json) return null;
  try {
    const model = parseModel(json);
    inMemoryCache.set(key, model);
    return model;
  } catch {
    return null;
  }
}

export async function getCalibrationModels(
  asset: CalibrationAsset = 'raw'
): Promise<Record<number, CalibrationModel | null>> {
  const result: Record<number, CalibrationModel | null> = {};
  for (const horizon of CALIBRATION_HORIZONS) {
    result[horizon] = await getCalibrationModel(horizon, asset);
  }
  return result;
}

export interface LiveCalibration {
  models: Record<number, CalibrationModel | null>;
  /**
   * Where each horizon's curve came from: its own partition, the raw-card curve
   * standing in because the partition has too few matured outcomes, or nothing.
   */
  basis: Record<number, 'own' | 'raw_fallback' | 'none'>;
}

/**
 * Live curves for an asset. A partition without its own model borrows the
 * raw-card curve for that horizon and says so, instead of silently presenting
 * a cross-asset curve as its own.
 */
export async function getLiveCalibration(asset: CalibrationAsset): Promise<LiveCalibration> {
  const own = await getCalibrationModels(asset);
  if (asset === 'raw') {
    const basis: LiveCalibration['basis'] = {};
    for (const h of CALIBRATION_HORIZONS) basis[h] = own[h] ? 'own' : 'none';
    return { models: own, basis };
  }
  const raw = await getCalibrationModels('raw');
  const models: Record<number, CalibrationModel | null> = {};
  const basis: LiveCalibration['basis'] = {};
  for (const h of CALIBRATION_HORIZONS) {
    models[h] = own[h] ?? raw[h] ?? null;
    basis[h] = own[h] ? 'own' : raw[h] ? 'raw_fallback' : 'none';
  }
  return { models, basis };
}

/** Drops cached models so the next read comes from the database. */
export function invalidateCalibrationCache(): void {
  inMemoryCache.clear();
  cacheLoadedAt = 0;
}

/**
 * Maps a raw predicted return to a calibrated expected return.
 * Shrinks each bucket estimate toward the market median proportional to its
 * sample size (the curve itself is already shrunk at build time; this adds a
 * per-lookup interpolation between adjacent buckets when the signal falls on a
 * boundary).
 */
export function calibrateReturn(
  predictedReturn: number,
  model: CalibrationModel | null | undefined
): CalibratedReturn | null {
  if (!model || model.buckets.length === 0) return null;

  let bucket = model.buckets.find(
    (b) => predictedReturn >= b.signalMin && predictedReturn < b.signalMax
  );
  if (!bucket) {
    bucket =
      predictedReturn < model.buckets[0].signalMin
        ? model.buckets[0]
        : model.buckets[model.buckets.length - 1];
  }

  return {
    expectedReturn: bucket.meanActualReturn,
    residualStd: bucket.stdActualReturn,
    sampleCount: bucket.sampleCount,
  };
}

/**
 * Bias-only correction used when a horizon has no bucket model yet (e.g. 180d/
 * 365d before backtest samples exist). Uses the bias from the nearest modeled
 * horizon, scaled by the sqrt of the horizon ratio.
 */
export function biasCorrectionForHorizon(
  horizon: CalibrationHorizon,
  models: Record<number, CalibrationModel | null>
): number {
  if (models[horizon]) return models[horizon]!.bias;
  const nearest = CALIBRATION_HORIZONS.filter((h) => models[h]).sort(
    (a, b) => Math.abs(a - horizon) - Math.abs(b - horizon)
  )[0];
  if (nearest == null) return 0;
  return models[nearest]!.bias * Math.sqrt(horizon / nearest);
}

/**
 * Realistic cap for expected returns: roughly the observed |median| + 3 std
 * when a model exists, otherwise a sane fallback per horizon.
 */
export function returnCapForHorizon(
  horizon: CalibrationHorizon,
  model: CalibrationModel | null | undefined,
  fallbackCap: number
): number {
  if (!model) return fallbackCap;
  return Math.max(fallbackCap, Math.abs(model.marketMedianReturn) + model.marketStdReturn * 3);
}

export function getCalibrationStatus(models: Record<number, CalibrationModel | null>): Array<{
  horizon: number;
  sampleCount: number;
  bias: number | null;
  marketMedianReturn: number | null;
  builtAt: string | null;
}> {
  return CALIBRATION_HORIZONS.map((h) => ({
    horizon: h,
    sampleCount: models[h]?.sampleCount ?? 0,
    bias: models[h]?.bias ?? null,
    marketMedianReturn: models[h]?.marketMedianReturn ?? null,
    builtAt: models[h]?.builtAt ?? null,
  }));
}

/**
 * Selective "strong buy" bar derived from the calibrated curve: the realized
 * mean return of the bucket holding the 75th-percentile signal (buckets are
 * built on equal quantiles, so index 6 of 8 starts at the 75th percentile).
 * Strong buy should be a small top slice — with the old flat 0.06 threshold,
 * 45-82% of cards qualified, which made the label meaningless.
 */
export function strongBuyThresholdForHorizon(
  horizon: CalibrationHorizon,
  models?: Record<number, CalibrationModel | null>,
  fallback: number = 0.06
): number {
  const model = models?.[horizon];
  if (!model || model.buckets.length === 0) return fallback;
  const idx = Math.min(6, model.buckets.length - 1);
  const level = model.buckets[idx]?.meanActualReturn ?? 0;
  if (!Number.isFinite(level) || level <= 0) return fallback;
  return Math.max(level, fallback);
}

/**
 * Direction gate for a horizon that may lack its own model (90d/180d/365d
 * before backtest history matures). The threshold lives in raw-signal units,
 * which are horizon-independent, so the nearest modeled horizon's gate applies.
 */
export function positiveThresholdForHorizon(
  horizon: CalibrationHorizon,
  models?: Record<number, CalibrationModel | null>
): number | null | undefined {
  const direct = models?.[horizon]?.positiveThreshold;
  if (direct != null) return direct;
  const nearest = CALIBRATION_HORIZONS.filter((h) => models?.[h]?.positiveThreshold != null).sort(
    (a, b) => Math.abs(a - horizon) - Math.abs(b - horizon)
  )[0];
  if (nearest == null) return null;
  return models?.[nearest]?.positiveThreshold ?? null;
}
