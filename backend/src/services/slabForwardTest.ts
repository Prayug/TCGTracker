import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import { computeValidationMetrics } from './validationMetrics';
import {
  CategoryAccuracy,
  ForwardPrediction,
  ForwardTestStatus,
  WindowAccuracy,
  forwardLabels,
  pendingWindowSql,
  scoreForwardPrediction,
  upsertForwardScore,
} from './forwardTestTracker';
import { SLAB_GRADE, SLAB_GRADER, primarySlabVariant } from './slabPredictionEngine';
import {
  DEFAULT_LABEL_POLICY,
  LabelEntry,
  LabelPolicy,
  addDays,
  fetchSlabLabelObservations,
  lastCompleteDay,
  slabBasis,
  toIsoDate,
  toleranceDaysForHorizon,
} from '../research/labels';

const WINDOW_DAYS = [7, 30, 90, 180, 365] as const;
const TRACKING_LOOKBACK_DAYS = 180;

const WINDOW_COLS: Record<
  number,
  { price: string; dir: string; expected: string; actual: string }
> = {
  7: {
    price: 'actual_7d_price',
    dir: 'direction_correct_7d',
    expected: 'expected_7d_return',
    actual: 'actual_7d_return',
  },
  30: {
    price: 'actual_30d_price',
    dir: 'direction_correct_30d',
    expected: 'expected_30d_return',
    actual: 'actual_30d_return',
  },
  90: {
    price: 'actual_90d_price',
    dir: 'direction_correct_90d',
    expected: 'expected_90d_return',
    actual: 'actual_90d_return',
  },
  180: {
    price: 'actual_180d_price',
    dir: 'direction_correct_180d',
    expected: 'expected_180d_return',
    actual: 'actual_180d_return',
  },
  365: {
    price: 'actual_365d_price',
    dir: 'direction_correct_365d',
    expected: 'expected_365d_return',
    actual: 'actual_365d_return',
  },
};

function all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows || []) as T[])));
  });
}

function get<T>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row as T | undefined)));
  });
}

function trackingScopeSql(alias: string): string {
  return `julianday('now') - julianday(${alias}.prediction_date) <= ${TRACKING_LOOKBACK_DAYS}`;
}

/**
 * The finish and feed a slab forecast was made on, as of its prediction date.
 * A card can carry several PSA 10 finishes at very different prices; the entry
 * is the one whose newest quote equals the recorded price, else the primary
 * finish at that date. The outcome is then read from that finish only.
 */
export async function resolveSlabEntry(
  cardId: string,
  predictionDate: string,
  currentPrice: number
): Promise<LabelEntry | null> {
  const rows = await all<{ variantKey: string; date: string; price: number; source: string }>(
    `SELECT COALESCE(variantKey, 'normal') AS variantKey, date, price, source
     FROM graded_price_history
     WHERE cardId = ? AND LOWER(grader) = ? AND grade = ? AND price > 0 AND date < ?
     ORDER BY date ASC, variantKey ASC`,
    [cardId, SLAB_GRADER, SLAB_GRADE, addDays(predictionDate, 1)]
  );
  if (rows.length === 0) return null;
  const newest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) newest.set(r.variantKey, r);
  const cents = Math.round(currentPrice * 100);
  const matching = [...newest.values()].filter((r) => Math.round(r.price * 100) === cents);
  const primary = primarySlabVariant(rows);
  const chosen =
    matching.find((r) => r.variantKey === primary) ??
    matching[0] ??
    (primary ? newest.get(primary) : undefined);
  if (!chosen) return null;
  return {
    date: toIsoDate(chosen.date),
    price: currentPrice,
    basis: slabBasis(chosen.variantKey, chosen.source),
  };
}

export async function updateSlabActualResults(
  options: { now?: string; policy?: LabelPolicy } = {}
): Promise<{ updated: number }> {
  const now = toIsoDate(options.now ?? lastCompleteDay());
  const policy = options.policy ?? DEFAULT_LABEL_POLICY;
  const pending = await all<ForwardPrediction & { card_id: string }>(
    `SELECT sp.id, sp.card_id, sp.prediction_date, sp.current_price,
            sp.expected_7d_return, sp.expected_30d_return, sp.expected_90d_return,
            sp.expected_180d_return, sp.expected_365d_return,
            pr.actual_7d_price, pr.actual_30d_price, pr.actual_90d_price,
            pr.actual_180d_price, pr.actual_365d_price
     FROM slab_predictions sp
     LEFT JOIN slab_prediction_results pr ON pr.prediction_id = sp.id
     WHERE ${pendingWindowSql('sp', 'pr', now, policy)}
     ORDER BY CASE WHEN pr.actual_7d_price IS NULL THEN 0 ELSE 1 END,
              sp.prediction_date ASC
     LIMIT 20000`
  );

  const longestWindow = WINDOW_DAYS[WINDOW_DAYS.length - 1];
  const spanDays = longestWindow + toleranceDaysForHorizon(longestWindow, policy);
  let updated = 0;
  for (const pred of pending) {
    try {
      const currentPrice = pred.current_price || 0;
      const entry =
        currentPrice > 0
          ? await resolveSlabEntry(pred.card_id, pred.prediction_date, currentPrice)
          : null;
      const observations = entry
        ? await fetchSlabLabelObservations(
            pred.card_id,
            addDays(pred.prediction_date, 1),
            addDays(pred.prediction_date, spanDays)
          )
        : [];
      const labels = forwardLabels(pred, entry, observations, now, policy);
      await upsertForwardScore(
        'slab_prediction_results',
        pred.id,
        scoreForwardPrediction(pred, labels),
        now
      );
      updated++;
    } catch (err) {
      logger.warn(`Slab forward test update failed for prediction ${pred.id}:`, err);
    }
  }

  return { updated };
}

export async function getSlabForwardTestStatus(): Promise<ForwardTestStatus> {
  const latestRun = await get<{ id: number; created_at: string }>(
    `SELECT id, created_at FROM slab_prediction_runs ORDER BY id DESC LIMIT 1`
  );

  const totalRow = await get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM slab_predictions sp WHERE ${trackingScopeSql('sp')}`
  );
  const totalPredictions = totalRow?.count || 0;

  const statusCounts = await get<any>(
    `SELECT
       SUM(CASE WHEN pr.status = 'hit' THEN 1 ELSE 0 END) AS hit,
       SUM(CASE WHEN pr.status = 'missed' THEN 1 ELSE 0 END) AS missed,
       SUM(CASE WHEN pr.status = 'partially_correct' THEN 1 ELSE 0 END) AS partial,
       SUM(CASE WHEN pr.id IS NULL OR pr.status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN pr.status = 'no_outcome' THEN 1 ELSE 0 END) AS unscorable
     FROM slab_predictions sp
     LEFT JOIN slab_prediction_results pr ON pr.prediction_id = sp.id
     WHERE ${trackingScopeSql('sp')}`
  );

  const hit = statusCounts?.hit || 0;
  const missed = statusCounts?.missed || 0;
  const partiallyCorrect = statusCounts?.partial || 0;
  const pending = statusCounts?.pending || 0;
  const totalResolved = hit + missed + partiallyCorrect;
  const overallAccuracy = totalResolved > 0 ? (hit + partiallyCorrect * 0.5) / totalResolved : null;

  const getWindowStats = async (days: number): Promise<WindowAccuracy> => {
    const cols = WINDOW_COLS[days];
    const stats = await get<any>(
      `SELECT
         COUNT(*) AS eligible,
         SUM(CASE WHEN pr.${cols.price} IS NOT NULL THEN 1 ELSE 0 END) AS scored,
         SUM(CASE WHEN pr.${cols.dir} = 1 THEN 1 ELSE 0 END) AS correct
       FROM slab_predictions sp
       LEFT JOIN slab_prediction_results pr ON pr.prediction_id = sp.id
       WHERE ${trackingScopeSql('sp')}
         AND julianday('now') - julianday(sp.prediction_date) >= ?`,
      [days]
    );
    const eligible = stats?.eligible || 0;
    const scored = stats?.scored || 0;
    const correct = stats?.correct || 0;

    const immatureRow = await get<{ count: number }>(
      `SELECT COUNT(*) AS count FROM slab_predictions sp
       WHERE ${trackingScopeSql('sp')}
         AND julianday('now') - julianday(sp.prediction_date) < ?`,
      [days]
    );

    const samples = await all<{ predicted: number; actual: number | null }>(
      `SELECT sp.${cols.expected} AS predicted, pr.${cols.actual} AS actual
       FROM slab_prediction_results pr
       JOIN slab_predictions sp ON sp.id = pr.prediction_id
       WHERE ${trackingScopeSql('sp')}
         AND pr.${cols.actual} IS NOT NULL
         AND sp.${cols.expected} IS NOT NULL
       LIMIT 20000`
    );
    const metrics = computeValidationMetrics(
      samples.map((r) => ({
        predicted: Number(r.predicted),
        actual: r.actual != null ? Number(r.actual) : null,
      }))
    );

    return {
      pending: Math.max(eligible - scored, 0) + (immatureRow?.count || 0),
      hit: correct,
      missed: Math.max(scored - correct, 0),
      accuracy: scored > 0 ? correct / scored : null,
      rankIC: metrics.rankIC,
      meanBias: metrics.meanBias,
      hitRate: metrics.hitRate,
    };
  };

  const [_7d, _30d, _90d, _180d, _365d] = await Promise.all(
    WINDOW_DAYS.map((d) => getWindowStats(d))
  );

  const categories = [
    'strong_buy',
    'watch_dip',
    'recovery',
    'momentum',
    'stagnant',
    'avoid',
    'downtrend',
  ];
  const byCategory: CategoryAccuracy[] = [];
  for (const cat of categories) {
    const stats = await get<any>(
      `SELECT
        COUNT(*) as total,
        COUNT(CASE WHEN pr.status = 'hit' THEN 1 END) as hit,
        COUNT(CASE WHEN pr.status = 'missed' THEN 1 END) as missed,
        COUNT(CASE WHEN pr.status = 'partially_correct' THEN 1 END) as partial,
        AVG(CASE WHEN pr.error_90d IS NOT NULL THEN pr.error_90d END) as avgError
       FROM slab_predictions sp
       LEFT JOIN slab_prediction_results pr ON pr.prediction_id = sp.id
       WHERE ${trackingScopeSql('sp')} AND sp.category = ?`,
      [cat]
    );
    const total = stats?.total || 0;
    const catHit = stats?.hit || 0;
    const catMissed = stats?.missed || 0;
    const catPartial = stats?.partial || 0;
    const resolved = catHit + catMissed + catPartial;
    byCategory.push({
      category: cat,
      total,
      hit: catHit,
      missed: catMissed,
      partiallyCorrect: catPartial,
      accuracy: resolved > 0 ? (catHit + catPartial * 0.5) / resolved : null,
      avgError: stats?.avgError ?? null,
    });
  }

  const priceBand = async (min: number, max: number | null) => {
    const stats = await get<any>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN pr.status = 'hit' THEN 1 ELSE 0 END) AS hit
       FROM slab_predictions sp
       LEFT JOIN slab_prediction_results pr ON pr.prediction_id = sp.id
       WHERE ${trackingScopeSql('sp')}
         AND sp.current_price >= ?
         ${max != null ? 'AND sp.current_price < ?' : ''}`,
      max != null ? [min, max] : [min]
    );
    const total = stats?.total || 0;
    const bandHit = stats?.hit || 0;
    return { total, hit: bandHit, accuracy: total > 0 ? bandHit / total : null };
  };

  const matureEnough = await get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM slab_predictions sp
     WHERE ${trackingScopeSql('sp')}
       AND julianday('now') - julianday(sp.prediction_date) >= 7`
  );

  return {
    totalPredictions,
    pending,
    hit,
    missed,
    partiallyCorrect,
    overallAccuracy,
    latestRunId: latestRun?.id ?? null,
    latestRunDate: latestRun?.created_at ?? null,
    matureEnoughFor7d: matureEnough?.count || 0,
    unscorable: statusCounts?.unscorable || 0,
    byWindow: { _7d, _30d, _90d, _180d, _365d },
    byCategory,
    byPriceRange: {
      under5: await priceBand(0, 5),
      fiveToFifty: await priceBand(5, 50),
      overFifty: await priceBand(50, null),
    },
  };
}
