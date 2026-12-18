import { logger } from '../utils/logger';
import { getDb } from '../db/database';
import {
  PricePoint,
  computeMovingAverages,
  computePriceChanges,
  computeVolatility,
  computeRecoveryMetrics,
  getLatestPrice,
  computeMarketBenchmark,
} from './marketAnalyzer';
import {
  computeTrendScore,
  computeRecoveryScore,
  computeDemandScore,
  computeRiskScore,
  computeExpectedReturns,
  hasMeaningfulPriceMovement,
  determineCategory,
  dedupeSourcedPriceHistory,
  calendarSpanDays,
  ScoringScores,
  computeLiquidityScore,
  computeDataQualityScore,
} from './predictionEngine';
import {
  CALIBRATION_HORIZONS,
  CalibrationModel,
  buildCalibrationModel,
  calibrationForBacktest,
  strongBuyThresholdForHorizon,
} from './returnCalibration';
import {
  BacktestCardResult,
  BacktestResult,
  BacktestRunOptions,
  BacktestSampleInfo,
  DEFAULT_BACKTEST_SEED,
  PRESENT_DAY_METADATA_NOTE,
  assertSupportedWindow,
  expectedReturnForWindow,
  parseEvaluationJson,
  saveBacktestRun,
  scoreCard,
  summarizeBacktest,
} from './backtestEngine';
import {
  SLAB_MIN_DATA_POINTS,
  SLAB_MIN_SPAN_DAYS,
  SLAB_QUALITY_FILTER,
  fetchPsa10HistoryUpTo,
  fetchSlabCandidateIdsAsOf,
  fetchSlabUniverseAsOf,
} from './slabPredictionEngine';
import {
  DEFAULT_LABEL_POLICY,
  ForecastLabel,
  addDays,
  fetchSlabLabelObservations,
  labelWindow,
  lastCompleteDay,
  resolveLabel,
  slabBasis,
  toIsoDate,
} from '../research/labels';
import { seededSample } from '../research/timeTravel/seeded';

export interface SlabBacktestOptions extends BacktestRunOptions {
  /** Draw a seeded sample of this many slabs instead of the whole universe. */
  sampleSize?: number;
}

export const PRESENT_DAY_SLAB_MATCH_NOTE =
  'PSA 10 match verification is read from the current graded_prices row';

/**
 * PSA 10 backtest at `backtestDate`.
 *
 * Everything the forecast sees is as of the cutoff: the universe, one finish's
 * history, feature clocks and calibration. With no models supplied the slab
 * calibration partition is rebuilt from labels known at the cutoff; a horizon
 * with too few slab outcomes borrows the raw-card curve as of the same date
 * and reports it. Outcomes use the same label policy as the raw backtest.
 */
export async function runSlabBacktest(
  backtestDate: string,
  windowDays: number = 90,
  cardIds?: string[],
  calibrationModels?: Record<number, CalibrationModel | null>,
  options: SlabBacktestOptions = {}
): Promise<BacktestResult> {
  assertSupportedWindow(windowDays);
  const cutoff = toIsoDate(backtestDate);
  const now = toIsoDate(options.now ?? lastCompleteDay());
  const policy = options.labelPolicy ?? DEFAULT_LABEL_POLICY;
  const window = labelWindow(cutoff, windowDays, policy);

  const calibration = await calibrationForBacktest(calibrationModels ?? {}, cutoff, 'psa10');
  const models = calibration.models ?? {};
  const crossAssetFallbackHorizons: number[] = [];
  for (const horizon of CALIBRATION_HORIZONS) {
    if (models[horizon]) continue;
    const rawAsOf = await buildCalibrationModel(horizon, cutoff, { asset: 'raw' });
    if (rawAsOf) {
      models[horizon] = rawAsOf;
      crossAssetFallbackHorizons.push(horizon);
    }
  }

  let requestedIds = cardIds && cardIds.length > 0 ? cardIds : undefined;
  let sample: BacktestSampleInfo = { seed: null, requested: null, candidates: null, drawn: 0 };
  if (!requestedIds && options.sampleSize && options.sampleSize > 0) {
    // Draw from slabs that already traded by the cutoff, then load only those.
    const seed = options.seed ?? DEFAULT_BACKTEST_SEED;
    const candidates = await fetchSlabCandidateIdsAsOf(cutoff);
    requestedIds = seededSample(candidates, options.sampleSize, seed);
    sample = {
      seed,
      requested: options.sampleSize,
      candidates: candidates.length,
      drawn: requestedIds.length,
    };
  }
  const universe =
    requestedIds && requestedIds.length === 0
      ? []
      : await fetchSlabUniverseAsOf(cutoff, requestedIds ? { cardIds: requestedIds } : {});
  if (sample.seed === null) sample = { ...sample, drawn: universe.length };

  const cardResults: BacktestCardResult[] = [];
  const labels: ForecastLabel[] = [];
  const allHistories: PricePoint[][] = [];

  for (const card of universe) {
    try {
      const slabHistory = await fetchPsa10HistoryUpTo(card.cardId, cutoff);
      const priceHistory = dedupeSourcedPriceHistory(slabHistory);
      if (priceHistory.length < SLAB_MIN_DATA_POINTS) continue;
      if (calendarSpanDays(priceHistory) < SLAB_MIN_SPAN_DAYS) continue;

      const currentPrice = getLatestPrice(priceHistory);
      if (!currentPrice || currentPrice <= 0) continue;
      if (
        currentPrice < SLAB_QUALITY_FILTER.minPrice ||
        currentPrice > SLAB_QUALITY_FILTER.maxPrice
      )
        continue;
      if (!hasMeaningfulPriceMovement(priceHistory, 3)) continue;

      const movingAverages = computeMovingAverages(priceHistory);
      const priceChanges = computePriceChanges(priceHistory);
      const volatility = computeVolatility(priceHistory);
      const recoveryMetrics = computeRecoveryMetrics(priceHistory);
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
      const demandScore = computeDemandScore(card.rarity, card.cardNumber);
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

      const expectedReturns = computeExpectedReturns(scores, 0, models);
      const predictedReturn = expectedReturnForWindow(expectedReturns, windowDays);

      // Same finish and feed as the entry quote; never another variant's price.
      const entryPoint = slabHistory[slabHistory.length - 1];
      const label = resolveLabel({
        asOf: cutoff,
        horizonDays: windowDays,
        entry: {
          date: toIsoDate(entryPoint.date),
          price: currentPrice,
          basis: slabBasis(entryPoint.variantKey, entryPoint.source),
        },
        observations: await fetchSlabLabelObservations(
          card.cardId,
          addDays(cutoff, 1),
          window.windowEnd
        ),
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
            cardName: card.cardName,
            currentPrice,
            predictedReturn,
            category,
            liquidityScore,
            dataQualityScore,
            riskScore,
            signalScore: expectedReturns.rawSignal,
          },
          label
        )
      );

      if (priceHistory.length >= windowDays + 1) {
        allHistories.push(priceHistory);
      }
    } catch (err) {
      logger.warn(`Slab backtest failed for ${card.cardName}:`, err);
    }
  }

  const presentDayInputs = [PRESENT_DAY_METADATA_NOTE, PRESENT_DAY_SLAB_MATCH_NOTE];
  if (crossAssetFallbackHorizons.length > 0) {
    presentDayInputs.push(
      `raw-card calibration (as of the cutoff) stood in for slab horizons ${crossAssetFallbackHorizons.join(', ')}d`
    );
  }

  const result = summarizeBacktest({
    backtestDate: cutoff,
    windowDays,
    cardResults,
    labels,
    benchmark: computeMarketBenchmark(allHistories, windowDays),
    asset: 'psa10',
    purpose: options.purpose ?? 'research',
    evaluatedAsOf: now,
    policy,
    sample,
    calibration: { ...calibration, models },
    presentDayInputs,
  });

  if (options.persist !== false) await saveBacktestRun('slab_backtest_runs', result);
  return result;
}

export async function getSlabBacktestResults(): Promise<any[]> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT * FROM slab_backtest_runs ORDER BY created_at DESC LIMIT 20`,
      [],
      (err, rows: any[]) => {
        if (err) return reject(err);
        resolve(
          (rows || []).map((r) => ({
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
