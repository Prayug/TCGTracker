import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import {
  PricePoint,
  computeMovingAverages,
  computePriceChanges,
  computeVolatility,
  computeRecoveryMetrics,
  getLatestPrice,
  computeMarketBenchmark,
} from './marketAnalyzer';
import { computeValidationMetrics } from './validationMetrics';
import {
  computeTrendScore,
  computeRecoveryScore,
  computeDemandScore,
  computeRiskScore,
  computeExternalSignalScore,
  computeExpectedReturns,
  computePriceRanges,
  computeLiquidityScore,
  computeDataQualityScore,
  isRarityInvestmentWorthy,
  hasMeaningfulPriceMovement,
  determineCategory,
  dedupeSourcedPriceHistory,
  PredictionCategory,
  ScoringScores,
  CardQualityFilter,
  DEFAULT_CARD_QUALITY_FILTER,
  SourcedPricePoint,
} from './predictionEngine';
import {
  BacktestCalibration,
  CalibrationAsset,
  CalibrationModel,
  calibrationForBacktest,
  strongBuyThresholdForHorizon,
} from './returnCalibration';
import { blendFeatureAndStatisticalForecast } from './forecastBlend';
import { PREDICTION_SOURCES_SQL } from './predictionSources';
import { computeSmape } from './statisticalForecaster';
import {
  DEFAULT_LABEL_POLICY,
  ForecastLabel,
  LabelCoverage,
  LabelKnowledge,
  LabelPolicy,
  LabelReason,
  LabelStatus,
  addDays,
  fetchRawLabelObservations,
  labelWindow,
  lastCompleteDay,
  latestMatureAsOf,
  rawBasis,
  resolveLabel,
  summarizeLabels,
  toIsoDate,
} from '../research/labels';
import { fingerprint, seededSample } from '../research/timeTravel/seeded';

export interface BacktestCardResult {
  cardId: string;
  /** Printing the row was scored on (raw backtests evaluate each finish separately). */
  uniqueIdentifier?: string;
  cardName: string;
  currentPrice: number;
  /** Expected return for the backtest window (7/30/90/180/365 days). */
  predictedReturn: number;
  actualReturn: number | null;
  error: number | null;
  directionCorrect: boolean | null;
  category: PredictionCategory;
  liquidityScore: number;
  dataQualityScore: number;
  riskScore: number;
  /** Raw composite signal used for calibration (~[-1, 1]). */
  signalScore?: number;
  /** Weight the series forecast got against the feature score, in [0, 1]. */
  statisticalWeight?: number;
  /** Series model the forecaster selected. */
  forecastApproach?: string;
  /** Reliability tier the forecaster stated for this series. */
  forecastReliability?: string;
  /** Whether an outcome was resolved under the label policy, and why not if it was not. */
  labelStatus: LabelStatus;
  labelReason: LabelReason;
  /** Price basis the entry and the outcome share (feed, grade, finish). */
  basis: string | null;
  /** Date the entry quote was printed. */
  entryDate: string | null;
  /** Date the outcome quote was printed; null unless resolved. */
  exitDate: string | null;
  /** exitDate − target date in days; null unless resolved. */
  realizedLagDays: number | null;
}

export const SUPPORTED_BACKTEST_WINDOWS = [7, 30, 90, 180, 365] as const;

export type BacktestWindow = (typeof SUPPORTED_BACKTEST_WINDOWS)[number];

/** Seed used when a sampled run does not name one, so re-runs draw the same cards. */
export const DEFAULT_BACKTEST_SEED = 20261218;

export function assertSupportedWindow(windowDays: number): asserts windowDays is BacktestWindow {
  if (!(SUPPORTED_BACKTEST_WINDOWS as readonly number[]).includes(windowDays)) {
    throw new Error(
      `Backtest window must be one of ${SUPPORTED_BACKTEST_WINDOWS.join(', ')} days ` +
        `(the horizons the model forecasts); got ${windowDays}`
    );
  }
}

export interface BacktestRunOptions {
  /**
   * Evaluation clock: the last fully ingested day (YYYY-MM-DD). Outcomes are
   * resolved only from quotes on or before it. Defaults to yesterday (UTC).
   */
  now?: string;
  /** Seed for the deterministic card sample (only used with `sampleSize`). */
  seed?: number;
  labelPolicy?: LabelPolicy;
  /**
   * `research` (default) never feeds live calibration. Only a run started as a
   * `calibration_harvest` may be passed to `storeBacktestSamples`.
   */
  purpose?: 'research' | 'calibration_harvest';
  /** Record the headline row in the runs table. Default true. */
  persist?: boolean;
}

export interface BacktestSampleInfo {
  seed: number | null;
  requested: number | null;
  /** Cards that had a quote on or before the cutoff and could be drawn. */
  candidates: number | null;
  drawn: number;
}

/** Picks the expected return matching a backtest window from the engine output. */
export function expectedReturnForWindow(
  returns: {
    expected7dReturn: number;
    expected30dReturn: number;
    expected90dReturn: number;
    expected180dReturn: number;
    expected365dReturn: number;
  },
  windowDays: number
): number {
  if (windowDays <= 7) return returns.expected7dReturn;
  if (windowDays <= 30) return returns.expected30dReturn;
  if (windowDays <= 90) return returns.expected90dReturn;
  if (windowDays <= 180) return returns.expected180dReturn;
  return returns.expected365dReturn;
}

export interface CategoryPerformance {
  category: PredictionCategory;
  count: number;
  avgReturn: number;
  avgPredictedReturn: number;
}

export interface BacktestResult {
  backtestDate: string;
  windowDays: number;
  cardsTested: number;
  directionalAccuracy: number | null;
  mape: number | null;
  top10AvgReturn: number | null;
  marketAvgReturn: number | null;
  marketMedianReturn: number | null;
  marketReturnStdDev: number | null;
  strongBuyFalsePositiveRate: number | null;
  avoidAvgReturn: number | null;
  sharpeRatio: number | null;
  maxDrawdown: number | null;
  winRate: number | null;
  profitFactor: number | null;
  categoryPerformance: CategoryPerformance[];
  cardResults: BacktestCardResult[];
  /** Spearman rank correlation between predicted and actual returns. */
  rankIC: number | null;
  /** Median signed bias (predicted - actual); positive = overprediction. */
  meanBias: number | null;
  /** Skill-relative hit rate (direction correct + error < 0.5x actual move). */
  hitRate: number | null;
  /** Average realized return of every tested card (buy-and-hold baseline). */
  baselineAvgReturn: number | null;
  /** top10AvgReturn - baselineAvgReturn: does picking the model's top picks add value? */
  modelAlpha: number | null;
  /** MAE of flat (0-return) baseline on the same samples. */
  flatBaselineMae: number | null;
  /** MAE of SMA baseline on the same samples. */
  smaBaselineMae: number | null;
  /** Model MAE (same as mape when defined as mean abs return error). */
  modelMae: number | null;
  /** Symmetric MAPE on predicted vs actual returns. */
  smape: number | null;
  /** True when modelMae < flatBaselineMae. */
  beatsFlatBaseline: boolean | null;
  /** True when modelMae < smaBaselineMae. */
  beatsSmaBaseline: boolean | null;
  asset: CalibrationAsset;
  purpose: 'research' | 'calibration_harvest';
  labelPolicyVersion: string;
  /** Evaluation clock the outcomes were resolved at. */
  evaluatedAsOf: string;
  /** How many outcomes resolved, were still immature, or are missing (and why). */
  labelCoverage: LabelCoverage;
  /**
   * `retrospective`: prices carry no first-seen time, so history is what the
   * database says today about that date, not provably what was known then.
   */
  knowledge: LabelKnowledge;
  sample: BacktestSampleInfo;
  calibration: Omit<BacktestCalibration, 'models'> & {
    /** Content hash of the model used per horizon; null where the signal was uncalibrated. */
    modelFingerprints: Record<number, string | null>;
  };
  /** Inputs that are present-day values rather than as-of-cutoff values. */
  presentDayInputs: string[];
}

/** Card name, rarity and number come from today's catalog: no history is kept for them. */
export const PRESENT_DAY_METADATA_NOTE =
  'card name, rarity and number are read from the current catalog';

function fetchPriceHistoryUpToDate(
  uniqueIdentifier: string,
  cutoffDate: string
): Promise<SourcedPricePoint[]> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT date, price, marketPrice, volume, source FROM price_history
       WHERE uniqueIdentifier = ? AND source IN (${PREDICTION_SOURCES_SQL})
       AND date < ?
       ORDER BY date ASC`,
      [uniqueIdentifier, addDays(cutoffDate, 1)],
      (err, rows: any[]) => {
        if (err) return reject(err);
        const mapped = rows.map((r) => ({
          date: r.date,
          price: r.price ?? 0,
          marketPrice: r.marketPrice ?? r.price,
          volume: r.volume,
          source: r.source,
        }));
        const sold = mapped.filter((r) => r.source === 'pricecharting_sold');
        const chosen = sold.length >= 8 ? sold : mapped;
        resolve(dedupeSourcedPriceHistory(chosen));
      }
    );
  });
}

interface BacktestCardRow {
  cardId: string;
  cardName: string;
  cardNumber: string | null;
  rarity: string | null;
  uniqueIdentifier: string | null;
}

const CARD_SELECT = `SELECT cm.cardId, cm.cardName, cm.setId, cm.setName, cm.cardNumber,
                      COALESCE(NULLIF(TRIM(cm.rarity), ''), cc.rarity) AS rarity,
                      cm.uniqueIdentifier
               FROM card_mappings cm
               LEFT JOIN catalog_cards cc ON cc.cardId = cm.cardId
               WHERE cm.cardName IS NOT NULL`;

function allRows<T>(sql: string, params: unknown[]): Promise<T[]> {
  return new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows || []) as T[])));
  });
}

async function fetchCardsByIds(cardIds: string[]): Promise<BacktestCardRow[]> {
  const rows: BacktestCardRow[] = [];
  for (let i = 0; i < cardIds.length; i += 400) {
    const chunk = cardIds.slice(i, i + 400);
    rows.push(
      ...(await allRows<BacktestCardRow>(
        `${CARD_SELECT} AND cm.cardId IN (${chunk.map(() => '?').join(',')})`,
        chunk
      ))
    );
  }
  return rows;
}

/**
 * Cards to evaluate. Rarity falls back to catalog_cards — card_mappings often
 * has blank rarity, and without one isRarityInvestmentWorthy() rejects every card.
 *
 * A sampled run draws from cards that already had a quote on or before the
 * cutoff, by seeded hash rank: the same seed and cutoff always give the same
 * cards, and a card that only starts trading later can never be drawn.
 */
async function selectBacktestCards(
  backtestDate: string,
  cardIdFilter: string[] | undefined,
  sampleSize: number | undefined,
  seed: number
): Promise<{ cards: BacktestCardRow[]; sample: BacktestSampleInfo }> {
  let cards: BacktestCardRow[];
  let sample: BacktestSampleInfo = { seed: null, requested: null, candidates: null, drawn: 0 };

  if (cardIdFilter && cardIdFilter.length > 0) {
    cards = await fetchCardsByIds(cardIdFilter);
  } else if (sampleSize && sampleSize > 0) {
    const candidates = await allRows<{ cardId: string }>(
      `SELECT DISTINCT cm.cardId FROM card_mappings cm
       WHERE cm.cardName IS NOT NULL
         AND EXISTS (
           SELECT 1 FROM price_history ph
           WHERE ph.uniqueIdentifier = cm.uniqueIdentifier
             AND ph.source IN (${PREDICTION_SOURCES_SQL})
             AND ph.date < ?
         )`,
      [addDays(backtestDate, 1)]
    );
    const drawn = seededSample(
      candidates.map((c) => c.cardId),
      sampleSize,
      seed
    );
    cards = await fetchCardsByIds(drawn);
    sample = { seed, requested: sampleSize, candidates: candidates.length, drawn: drawn.length };
  } else {
    cards = await allRows<BacktestCardRow>(CARD_SELECT, []);
  }

  cards.sort(
    (a, b) =>
      a.cardName.localeCompare(b.cardName) ||
      (a.uniqueIdentifier ?? '').localeCompare(b.uniqueIdentifier ?? '')
  );
  if (sample.seed === null) sample = { ...sample, drawn: cards.length };
  return { cards, sample };
}

export async function runBacktest(
  backtestDate: string,
  windowDays: number = 90,
  cardIdFilter?: string[],
  filter: CardQualityFilter = DEFAULT_CARD_QUALITY_FILTER,
  sampleSize?: number,
  calibrationModels?: Record<number, CalibrationModel | null>,
  options: BacktestRunOptions = {}
): Promise<BacktestResult> {
  assertSupportedWindow(windowDays);
  const cutoff = toIsoDate(backtestDate);
  const now = toIsoDate(options.now ?? lastCompleteDay());
  const policy = options.labelPolicy ?? DEFAULT_LABEL_POLICY;
  const window = labelWindow(cutoff, windowDays, policy);

  // Today's live curve has seen outcomes from after the cutoff. Only models
  // that are point-in-time for this date are used; the rest are rebuilt as-of.
  const calibration = await calibrationForBacktest(calibrationModels, cutoff, 'raw');
  const models = calibration.models;

  const { cards, sample } = await selectBacktestCards(
    cutoff,
    cardIdFilter,
    sampleSize,
    options.seed ?? DEFAULT_BACKTEST_SEED
  );

  const cardResults: BacktestCardResult[] = [];
  const labels: ForecastLabel[] = [];
  const benchmarkHistories: PricePoint[][] = [];

  for (const card of cards) {
    try {
      const uid = card.uniqueIdentifier;
      if (!uid) continue;

      const priceHistory = await fetchPriceHistoryUpToDate(uid, cutoff);
      if (priceHistory.length >= windowDays + 1) benchmarkHistories.push(priceHistory);
      if (priceHistory.length < filter.minDataPoints) continue;

      const currentPrice = getLatestPrice(priceHistory);
      if (!currentPrice || currentPrice <= 0) continue;

      if (currentPrice < filter.minPrice || currentPrice > filter.maxPrice) continue;

      if (!isRarityInvestmentWorthy(card.rarity ?? undefined)) continue;

      if (filter.excludeStagnant && !hasMeaningfulPriceMovement(priceHistory)) continue;

      const movingAverages = computeMovingAverages(priceHistory);
      const priceChanges = computePriceChanges(priceHistory);
      const volatility = computeVolatility(priceHistory);
      const recoveryMetrics = computeRecoveryMetrics(priceHistory);

      // Recency is measured against the cutoff, not against today.
      const liquidityScore = computeLiquidityScore(
        priceHistory,
        currentPrice,
        volatility,
        undefined,
        cutoff
      );
      const dataQualityScore = computeDataQualityScore(priceHistory);

      const trendScore = computeTrendScore(priceChanges, movingAverages, currentPrice);
      const recoveryScore = computeRecoveryScore(recoveryMetrics, priceChanges);
      const demandScore = computeDemandScore(
        card.rarity ?? undefined,
        card.cardNumber ?? undefined
      );
      const riskScore = computeRiskScore(volatility, priceChanges, movingAverages, 0);

      const scores: ScoringScores = {
        trendScore,
        recoveryScore,
        demandScore,
        riskScore,
        externalSignalScore: 0,
        liquidityScore,
        dataQualityScore,
      };

      const featureReturns = computeExpectedReturns(scores, 0, models);
      const blended = blendFeatureAndStatisticalForecast(
        priceHistory.map((p) => ({
          date: p.date,
          price: p.marketPrice ?? p.price,
          volume: p.volume,
        })),
        featureReturns,
        { asOf: cutoff }
      );
      const expectedReturns = {
        expected7dReturn: blended.expected7dReturn,
        expected30dReturn: blended.expected30dReturn,
        expected90dReturn: blended.expected90dReturn,
        expected180dReturn: blended.expected180dReturn,
        expected365dReturn: blended.expected365dReturn,
        rawSignal: featureReturns.rawSignal,
        residualStd30d: blended.residualStd30d,
      };
      const predictedReturn = expectedReturnForWindow(expectedReturns, windowDays);

      // Outcome: a quote near the target date on the same feed as the entry.
      const entryPoint = priceHistory[priceHistory.length - 1];
      const label = resolveLabel({
        asOf: cutoff,
        horizonDays: windowDays,
        entry: {
          date: entryPoint.date,
          price: currentPrice,
          basis: rawBasis(entryPoint.source),
        },
        observations: await fetchRawLabelObservations(uid, addDays(cutoff, 1), window.windowEnd),
        now,
        policy,
      });
      labels.push(label);

      const category = determineCategory(
        scores,
        expectedReturns.expected90dReturn,
        priceChanges,
        recoveryMetrics,
        strongBuyThresholdForHorizon(90, models)
      );

      cardResults.push(
        scoreCard(
          {
            cardId: card.cardId,
            uniqueIdentifier: uid,
            cardName: card.cardName,
            currentPrice,
            predictedReturn,
            category,
            liquidityScore,
            dataQualityScore,
            riskScore,
            signalScore: expectedReturns.rawSignal,
            statisticalWeight: blended.statisticalWeight,
            forecastApproach: blended.forecast.approach,
            forecastReliability: blended.forecast.reliability,
          },
          label
        )
      );
    } catch (err) {
      logger.warn(`Backtest failed for ${card.cardName}:`, err);
    }
  }

  const result = summarizeBacktest({
    backtestDate: cutoff,
    windowDays,
    cardResults,
    labels,
    benchmark: computeMarketBenchmark(benchmarkHistories, windowDays),
    asset: 'raw',
    purpose: options.purpose ?? 'research',
    evaluatedAsOf: now,
    policy,
    sample,
    calibration,
    presentDayInputs: [PRESENT_DAY_METADATA_NOTE],
  });

  if (options.persist !== false) await saveBacktestRun('backtest_runs', result);

  return result;
}

/** Attaches the resolved outcome (or the reason there is none) to a scored card. */
export function scoreCard(
  scored: Omit<
    BacktestCardResult,
    | 'actualReturn'
    | 'error'
    | 'directionCorrect'
    | 'labelStatus'
    | 'labelReason'
    | 'basis'
    | 'entryDate'
    | 'exitDate'
    | 'realizedLagDays'
  >,
  label: ForecastLabel
): BacktestCardResult {
  const actualReturn = label.status === 'resolved' ? label.realizedReturn : null;
  const { predictedReturn } = scored;
  return {
    ...scored,
    actualReturn,
    error: actualReturn === null ? null : Math.abs(predictedReturn - actualReturn),
    // A flat call or a flat outcome has no direction to get right or wrong.
    directionCorrect:
      actualReturn === null || predictedReturn === 0 || actualReturn === 0
        ? null
        : predictedReturn > 0 === actualReturn > 0,
    labelStatus: label.status,
    labelReason: label.reason,
    basis: label.basis,
    entryDate: label.entryDate,
    exitDate: label.exitDate,
    realizedLagDays: label.realizedLagDays,
  };
}

export interface BacktestSummaryInput {
  backtestDate: string;
  windowDays: number;
  cardResults: BacktestCardResult[];
  labels: ForecastLabel[];
  benchmark: { medianReturn: number; returnStdDev: number; sampleSize: number };
  asset: CalibrationAsset;
  purpose: 'research' | 'calibration_harvest';
  evaluatedAsOf: string;
  policy: LabelPolicy;
  sample: BacktestSampleInfo;
  calibration: BacktestCalibration;
  presentDayInputs: string[];
}

/**
 * Headline metrics for a backtest, shared by the raw and slab engines. Every
 * metric is computed only over cards with a resolved outcome; cards without
 * one stay in `cardResults` and are counted in `labelCoverage`.
 */
export function summarizeBacktest(input: BacktestSummaryInput): BacktestResult {
  const { backtestDate, windowDays, cardResults, benchmark } = input;
  const withActualReturns = cardResults.filter((r) => r.actualReturn !== null);
  const returns = withActualReturns.map((r) => r.actualReturn as number);
  const directional = withActualReturns.filter((r) => r.directionCorrect !== null);
  const totalDirectionalTests = directional.length;
  const totalDirectionalCorrect = directional.filter((r) => r.directionCorrect).length;
  const totalMapeCount = withActualReturns.length;
  const totalMape = withActualReturns.reduce((sum, r) => sum + (r.error as number), 0);

  const cardsTested = cardResults.length;
  const directionalAccuracy =
    totalDirectionalTests > 0 ? totalDirectionalCorrect / totalDirectionalTests : null;
  const mape = totalMapeCount > 0 ? totalMape / totalMapeCount : null;

  const top10 = [...cardResults]
    .filter((r) => r.predictedReturn !== null && r.actualReturn !== null)
    .sort((a, b) => b.predictedReturn - a.predictedReturn)
    .slice(0, 10);
  const top10AvgReturn =
    top10.length > 0
      ? top10.reduce((s, r) => s + (r.actualReturn as number), 0) / top10.length
      : null;

  const marketAvgReturn =
    withActualReturns.length > 0
      ? withActualReturns.reduce((s, r) => s + (r.actualReturn as number), 0) /
        withActualReturns.length
      : null;

  const strongBuyCards = cardResults.filter((r) => r.category === 'strong_buy');
  const strongBuyFalsePositive = strongBuyCards.filter(
    (r) => r.actualReturn !== null && r.actualReturn < 0
  );
  const strongBuyFalsePositiveRate =
    strongBuyCards.length > 0 ? strongBuyFalsePositive.length / strongBuyCards.length : null;

  const avoidCards = cardResults.filter((r) => r.category === 'avoid' && r.actualReturn !== null);
  const avoidAvgReturn =
    avoidCards.length > 0
      ? avoidCards.reduce((s, r) => s + (r.actualReturn ?? 0), 0) / avoidCards.length
      : null;

  const winRate = returns.length > 0 ? returns.filter((r) => r > 0).length / returns.length : null;

  const gains = returns.filter((r) => r > 0);
  const losses = returns.filter((r) => r < 0).map((r) => Math.abs(r));
  const avgGain = gains.length > 0 ? gains.reduce((a, b) => a + b, 0) / gains.length : 0;
  const avgLoss = losses.length > 0 ? losses.reduce((a, b) => a + b, 0) / losses.length : 0;
  const profitFactor = avgLoss > 0 ? avgGain / avgLoss : null;

  let sharpeRatio: number | null = null;
  let maxDrawdown: number | null = null;
  if (returns.length > 1) {
    const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
    const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / returns.length;
    const stdDev = Math.sqrt(variance);
    // Annualize based on the actual window period (default 90 days)
    const annualizationFactor = Math.sqrt(365 / windowDays);
    sharpeRatio = stdDev > 0 ? (mean / stdDev) * annualizationFactor : null;

    // Compounded equal-weight portfolio drawdown.
    let peak = 1;
    let value = 1;
    let maxDd = 0;
    for (const r of returns) {
      value = value * (1 + r);
      if (value > peak) peak = value;
      const drawdown = (peak - value) / peak;
      if (drawdown > maxDd) maxDd = drawdown;
    }
    maxDrawdown = maxDd;
  }

  // Skill metrics: do the model's rankings correlate with outcomes?
  const validationSamples = withActualReturns.map((r) => ({
    predicted: r.predictedReturn,
    actual: r.actualReturn as number,
  }));
  const metrics = computeValidationMetrics(validationSamples);

  const baselineAvgReturn = marketAvgReturn;
  const modelAlpha =
    top10AvgReturn !== null && baselineAvgReturn !== null
      ? top10AvgReturn - baselineAvgReturn
      : null;

  // Explicit baseline MAE comparison (flat = 0 predicted return; SMA ≈ recent move).
  let flatBaselineMae: number | null = null;
  let smaBaselineMae: number | null = null;
  const modelMae: number | null = metrics.mae;
  let smape: number | null = null;
  let beatsFlatBaseline: boolean | null = null;
  let beatsSmaBaseline: boolean | null = null;
  if (withActualReturns.length > 0) {
    const actuals = withActualReturns.map((r) => r.actualReturn as number);
    const preds = withActualReturns.map((r) => r.predictedReturn);
    flatBaselineMae = actuals.reduce((s, a) => s + Math.abs(0 - a), 0) / actuals.length;
    // SMA proxy: use half of actual magnitude sign of recent predicted as weak baseline;
    // better: treat SMA as predicting the same-window historical mean of actuals (market).
    const marketMean = actuals.reduce((s, a) => s + a, 0) / actuals.length;
    smaBaselineMae = actuals.reduce((s, a) => s + Math.abs(marketMean - a), 0) / actuals.length;
    smape = computeSmape(preds, actuals);
    beatsFlatBaseline = modelMae != null ? modelMae < flatBaselineMae : null;
    beatsSmaBaseline = modelMae != null ? modelMae < smaBaselineMae : null;
  }

  const categories: PredictionCategory[] = [
    'strong_buy',
    'watch_dip',
    'recovery',
    'momentum',
    'stagnant',
    'avoid',
    'downtrend',
  ];
  const categoryPerformance: CategoryPerformance[] = categories.map((cat) => {
    const catCards = cardResults.filter((r) => r.category === cat && r.actualReturn !== null);
    const count = catCards.length;
    const avgReturn =
      count > 0 ? catCards.reduce((s, r) => s + (r.actualReturn ?? 0), 0) / count : 0;
    const predictedCards = catCards.filter((r) => r.predictedReturn !== null);
    const avgPredictedReturn =
      predictedCards.length > 0
        ? predictedCards.reduce((s, r) => s + r.predictedReturn, 0) / predictedCards.length
        : 0;
    return { category: cat, count, avgReturn, avgPredictedReturn };
  });

  const { models, ...calibrationBasis } = input.calibration;
  const modelFingerprints: Record<number, string | null> = {};
  for (const horizon of SUPPORTED_BACKTEST_WINDOWS) {
    const model = models?.[horizon];
    if (!model) {
      modelFingerprints[horizon] = null;
      continue;
    }
    // The build timestamp says when the model was computed, not what it is.
    const { builtAt: _builtAt, ...content } = model;
    modelFingerprints[horizon] = fingerprint(content);
  }
  const calibration = { ...calibrationBasis, modelFingerprints };
  const labelCoverage = summarizeLabels(input.labels, input.policy);

  return {
    backtestDate,
    windowDays,
    cardsTested,
    directionalAccuracy,
    mape,
    top10AvgReturn,
    marketAvgReturn,
    marketMedianReturn: benchmark.medianReturn,
    marketReturnStdDev: benchmark.returnStdDev,
    strongBuyFalsePositiveRate,
    avoidAvgReturn,
    sharpeRatio,
    maxDrawdown,
    winRate,
    profitFactor,
    categoryPerformance,
    cardResults,
    rankIC: metrics.rankIC,
    meanBias: metrics.meanBias,
    hitRate: metrics.hitRate,
    baselineAvgReturn,
    modelAlpha,
    flatBaselineMae,
    smaBaselineMae,
    modelMae,
    smape,
    beatsFlatBaseline,
    beatsSmaBaseline,
    asset: input.asset,
    purpose: input.purpose,
    labelPolicyVersion: input.policy.version,
    evaluatedAsOf: input.evaluatedAsOf,
    labelCoverage,
    knowledge: labelCoverage.retrospective > 0 ? 'retrospective' : 'as_known',
    sample: input.sample,
    calibration,
    presentDayInputs: input.presentDayInputs,
  };
}

/** Run-level evaluation metadata stored next to the headline metrics. */
function evaluationJson(result: BacktestResult): string {
  return JSON.stringify({
    asset: result.asset,
    purpose: result.purpose,
    labelPolicyVersion: result.labelPolicyVersion,
    evaluatedAsOf: result.evaluatedAsOf,
    knowledge: result.knowledge,
    labelCoverage: result.labelCoverage,
    sample: result.sample,
    calibration: result.calibration,
    presentDayInputs: result.presentDayInputs,
  });
}

export async function saveBacktestRun(
  table: 'backtest_runs' | 'slab_backtest_runs',
  result: BacktestResult
): Promise<void> {
  const db = getDb();
  await new Promise<void>((resolve, reject) => {
    db.run(
      `INSERT INTO ${table}
       (backtest_date, window_days, cards_tested, directional_accuracy, mape,
        top10_avg_return, market_avg_return, strong_buy_false_positive_rate,
        avoid_avg_return, sharpe_ratio, max_drawdown, win_rate, profit_factor,
        category_performance, market_median_return, market_return_std_dev,
        rank_ic, mean_bias, baseline_avg_return, hit_rate, evaluation_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        result.backtestDate,
        result.windowDays,
        result.cardsTested,
        result.directionalAccuracy,
        result.mape,
        result.top10AvgReturn,
        result.marketAvgReturn,
        result.strongBuyFalsePositiveRate,
        result.avoidAvgReturn,
        result.sharpeRatio,
        result.maxDrawdown,
        result.winRate,
        result.profitFactor,
        JSON.stringify(result.categoryPerformance),
        result.marketMedianReturn,
        result.marketReturnStdDev,
        result.rankIC,
        result.meanBias,
        result.baselineAvgReturn,
        result.hitRate,
        evaluationJson(result),
      ],
      function (err) {
        if (err) reject(err);
        else resolve();
      }
    );
  });
}

/** Parses the stored evaluation metadata; null for runs recorded before it existed. */
export function parseEvaluationJson(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function getBacktestResults(): Promise<any[]> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT * FROM backtest_runs ORDER BY created_at DESC LIMIT 20`,
      [],
      (err, rows: any[]) => {
        if (err) return reject(err);
        resolve(
          rows.map((r) => ({
            id: r.id,
            backtestDate: r.backtest_date,
            windowDays: r.window_days,
            cardsTested: r.cards_tested,
            directionalAccuracy: r.directional_accuracy,
            mape: r.mape,
            top10AvgReturn: r.top10_avg_return,
            marketAvgReturn: r.market_avg_return,
            marketMedianReturn: r.market_median_return,
            marketReturnStdDev: r.market_return_std_dev,
            strongBuyFalsePositiveRate: r.strong_buy_false_positive_rate,
            avoidAvgReturn: r.avoid_avg_return,
            sharpeRatio: r.sharpe_ratio,
            maxDrawdown: r.max_drawdown,
            winRate: r.win_rate,
            profitFactor: r.profit_factor,
            rankIC: r.rank_ic ?? null,
            meanBias: r.mean_bias ?? null,
            hitRate: r.hit_rate ?? null,
            baselineAvgReturn: r.baseline_avg_return ?? null,
            modelAlpha:
              r.baseline_avg_return != null && r.top10_avg_return != null
                ? r.top10_avg_return - r.baseline_avg_return
                : null,
            categoryPerformance: (() => {
              try {
                return r.category_performance ? JSON.parse(r.category_performance) : [];
              } catch {
                return [];
              }
            })(),
            // Label policy, coverage, sample and calibration basis; null on older runs.
            evaluation: parseEvaluationJson(r.evaluation_json),
          }))
        );
      }
    );
  });
}

export interface WalkForwardResult {
  windows: Array<{
    cutoffDate: string;
    directionalAccuracy: number | null;
    mape: number | null;
    top10AvgReturn: number | null;
    marketAvgReturn: number | null;
    cardsTested: number;
  }>;
  aggregateMetrics: {
    avgDirectionalAccuracy: number | null;
    avgMape: number | null;
    avgTop10Return: number | null;
    consistencyScore: number | null; // % of windows with positive directional accuracy
  };
}

/**
 * Walk-forward validation: runs backtests at multiple historical cutoff dates
 * to measure model consistency across different market regimes.
 * Returns rolling metrics for each window and aggregate statistics.
 *
 * The newest cutoff is the latest one whose outcome window has fully closed in
 * the stored history, so no window is scored on labels that can still change.
 */
export async function runWalkForwardValidation(
  windowDays: number = 90,
  numWindows: number = 6,
  windowSpacingDays: number = 30,
  filter: CardQualityFilter = DEFAULT_CARD_QUALITY_FILTER,
  options: BacktestRunOptions = {}
): Promise<WalkForwardResult> {
  assertSupportedWindow(windowDays);
  const range = await allRows<{ minDate: string | null; maxDate: string | null }>(
    `SELECT MIN(date) as minDate, MAX(date) as maxDate FROM price_history
       WHERE source IN (${PREDICTION_SOURCES_SQL})`,
    []
  );
  const minDate = range[0]?.minDate ? toIsoDate(range[0].minDate) : null;
  const maxDate = range[0]?.maxDate ? toIsoDate(range[0].maxDate) : null;
  const cutoffDates: string[] = [];

  if (minDate && maxDate) {
    const now = options.now ?? maxDate;
    const newest = latestMatureAsOf(now, windowDays, options.labelPolicy);
    // Need a full window of history plus a month before the first cutoff.
    const earliest = addDays(minDate, windowDays + 30);
    for (let i = 0; i < numWindows; i++) {
      const cutoff = addDays(newest, -i * windowSpacingDays);
      if (cutoff < earliest) break;
      cutoffDates.push(cutoff);
    }
    options = { ...options, now };
  }

  const windows: WalkForwardResult['windows'] = [];

  for (const cutoffDate of cutoffDates) {
    try {
      const backtestResult = await runBacktest(
        cutoffDate,
        windowDays,
        undefined,
        filter,
        undefined,
        undefined,
        options
      );
      windows.push({
        cutoffDate,
        directionalAccuracy: backtestResult.directionalAccuracy,
        mape: backtestResult.mape,
        top10AvgReturn: backtestResult.top10AvgReturn,
        marketAvgReturn: backtestResult.marketAvgReturn,
        cardsTested: backtestResult.cardsTested,
      });
    } catch (err) {
      logger.warn(`Walk-forward window ${cutoffDate} failed:`, err);
      windows.push({
        cutoffDate,
        directionalAccuracy: null,
        mape: null,
        top10AvgReturn: null,
        marketAvgReturn: null,
        cardsTested: 0,
      });
    }
  }

  // Compute aggregate metrics
  const validWindows = windows.filter((w) => w.directionalAccuracy !== null);
  const avgDirectionalAccuracy =
    validWindows.length > 0
      ? validWindows.reduce((s, w) => s + w.directionalAccuracy!, 0) / validWindows.length
      : null;

  const windowsWithMape = windows.filter((w) => w.mape !== null);
  const avgMape =
    windowsWithMape.length > 0
      ? windowsWithMape.reduce((s, w) => s + w.mape!, 0) / windowsWithMape.length
      : null;

  const windowsWithTop10 = windows.filter((w) => w.top10AvgReturn !== null);
  const avgTop10Return =
    windowsWithTop10.length > 0
      ? windowsWithTop10.reduce((s, w) => s + w.top10AvgReturn!, 0) / windowsWithTop10.length
      : null;

  const consistencyScore =
    validWindows.length > 0
      ? validWindows.filter((w) => w.directionalAccuracy! > 0.5).length / validWindows.length
      : null;

  return {
    windows,
    aggregateMetrics: {
      avgDirectionalAccuracy,
      avgMape,
      avgTop10Return,
      consistencyScore,
    },
  };
}
