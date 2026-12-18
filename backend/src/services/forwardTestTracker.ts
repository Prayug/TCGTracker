import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import { computeValidationMetrics } from './validationMetrics';
import { historySourceRank } from './predictionEngine';
import { PREDICTION_SOURCES_SQL } from './predictionSources';
import {
  DEFAULT_LABEL_POLICY,
  ForecastLabel,
  LabelEntry,
  LabelObservation,
  LabelPolicy,
  addDays,
  fetchRawLabelObservations,
  isOnePieceUid,
  labelWindow,
  lastCompleteDay,
  onePieceBasis,
  rawBasis,
  resolveLabel,
  toIsoDate,
  toleranceDaysForHorizon,
} from '../research/labels';

const WINDOW_DAYS = [7, 30, 90, 180, 365] as const;

/** Windows that decide a prediction's overall hit / missed status. */
const STATUS_WINDOWS = [7, 30, 90] as const;

/**
 * Days after a window closes during which a missing outcome is still retried
 * (covers a tracker that was down or a feed that backfilled late). After that
 * the window stays unresolved instead of being re-queried forever.
 */
const RETRY_GRACE_DAYS = 45;

const WINDOW_COLS: Record<number, { price: string; dir: string }> = {
  7: { price: 'actual_7d_price', dir: 'direction_correct_7d' },
  30: { price: 'actual_30d_price', dir: 'direction_correct_30d' },
  90: { price: 'actual_90d_price', dir: 'direction_correct_90d' },
  180: { price: 'actual_180d_price', dir: 'direction_correct_180d' },
  365: { price: 'actual_365d_price', dir: 'direction_correct_365d' },
};

/** Look back this far when aggregating forward-test accuracy. */
const TRACKING_LOOKBACK_DAYS = 180;

export interface WindowAccuracy {
  pending: number;
  hit: number;
  missed: number;
  accuracy: number | null;
  rankIC: number | null;
  meanBias: number | null;
  hitRate: number | null;
}

export interface CategoryAccuracy {
  category: string;
  total: number;
  hit: number;
  missed: number;
  partiallyCorrect: number;
  accuracy: number | null;
  avgError: number | null;
}

export interface ForwardTestStatus {
  totalPredictions: number;
  pending: number;
  hit: number;
  missed: number;
  partiallyCorrect: number;
  overallAccuracy: number | null;
  latestRunId: number | null;
  latestRunDate: string | null;
  matureEnoughFor7d: number;
  /** Predictions whose 7/30/90 day windows all closed without a usable outcome quote. */
  unscorable?: number;
  byWindow: {
    _7d: WindowAccuracy;
    _30d: WindowAccuracy;
    _90d: WindowAccuracy;
    _180d: WindowAccuracy;
    _365d: WindowAccuracy;
  };
  byCategory: CategoryAccuracy[];
  byPriceRange: {
    under5: { total: number; hit: number; accuracy: number | null };
    fiveToFifty: { total: number; hit: number; accuracy: number | null };
    overFifty: { total: number; hit: number; accuracy: number | null };
  };
}

function computeError(
  expected: number | null | undefined,
  actualReturn: number | null
): number | null {
  return actualReturn !== null && expected != null ? Math.abs(expected - actualReturn) : null;
}

function computeDirection(
  expected: number | null | undefined,
  actualReturn: number | null
): number | null {
  if (expected == null || actualReturn == null) return null;
  return expected > 0 === actualReturn > 0 ? 1 : 0;
}

/**
 * A window counts as a hit only when the prediction added real information:
 * direction was correct AND the error is small relative to the actual move
 * (with a floor so tiny flat moves don't produce free hits).
 */
export function windowIsHit(
  direction: number | null,
  error: number | null,
  actualReturn: number | null
): boolean {
  if (direction !== 1 || error == null || actualReturn == null) return false;
  return error < 0.5 * Math.max(Math.abs(actualReturn), 0.03);
}

export function resolveStatus(windows: Array<{ has: boolean; hit: boolean }>): string {
  // Resolve against the longest matured window only — never invent later windows.
  const matured = windows.filter((w) => w.has);
  if (matured.length === 0) return 'pending';
  const hits = matured.filter((w) => w.hit);
  if (hits.length === matured.length) return 'hit';
  if (hits.length > 0) return 'partially_correct';
  return 'missed';
}

export interface ForwardPrediction {
  id: number;
  prediction_date: string;
  current_price: number | null;
  expected_7d_return: number | null;
  expected_30d_return: number | null;
  expected_90d_return: number | null;
  expected_180d_return: number | null;
  expected_365d_return: number | null;
  actual_7d_price: number | null;
  actual_30d_price: number | null;
  actual_90d_price: number | null;
  actual_180d_price: number | null;
  actual_365d_price: number | null;
}

type WindowDays = (typeof WINDOW_DAYS)[number];

export interface ForwardWindowScore {
  price: number | null;
  actualReturn: number | null;
  error: number | null;
  direction: number | null;
}

export interface ForwardScore {
  windows: Record<WindowDays, ForwardWindowScore>;
  status: string;
}

/**
 * Scores one forward prediction from its labels. A window gets an outcome only
 * when its label is resolved; an immature or missing label leaves it empty.
 * When the 7/30/90 day windows have all closed without an outcome the
 * prediction is `no_outcome` rather than pending forever.
 */
export function scoreForwardPrediction(
  prediction: ForwardPrediction,
  labels: Partial<Record<WindowDays, ForecastLabel>>
): ForwardScore {
  const windows = {} as Record<WindowDays, ForwardWindowScore>;
  for (const days of WINDOW_DAYS) {
    const label = labels[days];
    const resolved = label?.status === 'resolved' ? label : null;
    const actualReturn = resolved?.realizedReturn ?? null;
    const expected = prediction[`expected_${days}d_return` as keyof ForwardPrediction] as
      | number
      | null;
    windows[days] = {
      price: resolved?.exitPrice ?? null,
      actualReturn,
      error: computeError(expected, actualReturn),
      direction: computeDirection(expected, actualReturn),
    };
  }

  const statusWindows = STATUS_WINDOWS.map((days) => {
    const w = windows[days];
    return {
      has: w.price !== null,
      hit: windowIsHit(w.direction, w.error, w.actualReturn),
      closedWithoutOutcome: labels[days]?.status === 'missing',
    };
  });
  let status = resolveStatus(statusWindows);
  if (status === 'pending' && statusWindows.every((w) => w.closedWithoutOutcome)) {
    status = 'no_outcome';
  }
  return { windows, status };
}

/**
 * Labels for every window of one prediction. Resolution is deterministic, so a
 * window scored on an earlier run resolves to the same outcome again.
 * `observations` must cover (prediction date, prediction date + 365 + tolerance].
 */
export function forwardLabels(
  prediction: ForwardPrediction,
  entry: LabelEntry | null,
  observations: readonly LabelObservation[],
  now: string,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): Partial<Record<WindowDays, ForecastLabel>> {
  const labels: Partial<Record<WindowDays, ForecastLabel>> = {};
  if (!entry) return labels;
  for (const days of WINDOW_DAYS) {
    labels[days] = resolveLabel({
      asOf: prediction.prediction_date,
      horizonDays: days,
      entry,
      observations,
      now,
      policy,
    });
  }
  return labels;
}

/** SQL predicate: this prediction has a window that can still be resolved at `now`. */
export function pendingWindowSql(
  predictionAlias: string,
  resultAlias: string,
  now: string,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): string {
  const age = `julianday('${toIsoDate(now)}') - julianday(${predictionAlias}.prediction_date)`;
  const open = WINDOW_DAYS.map((days) => {
    const closes = days + toleranceDaysForHorizon(days, policy) + RETRY_GRACE_DAYS;
    return `(${resultAlias}.actual_${days}d_price IS NULL AND ${age} >= ${days} AND ${age} <= ${closes})`;
  });
  return `${age} >= ${WINDOW_DAYS[0]} AND (${resultAlias}.id IS NULL OR ${open.join(' OR ')})`;
}

/**
 * Writes a forward score. Outcomes already stored are never overwritten, and
 * the row remembers the evaluation date the label policy first scored it.
 */
export async function upsertForwardScore(
  table: 'prediction_results' | 'slab_prediction_results',
  predictionId: number,
  score: ForwardScore,
  now: string
): Promise<void> {
  const columns: string[] = ['prediction_id', 'label_policy_since'];
  const values: unknown[] = [predictionId, toIsoDate(now)];
  const updates: string[] = [
    `label_policy_since = COALESCE(${table}.label_policy_since, excluded.label_policy_since)`,
  ];
  const add = (column: string, value: unknown) => {
    columns.push(column);
    values.push(value);
    updates.push(`${column} = COALESCE(${table}.${column}, excluded.${column})`);
  };
  for (const days of WINDOW_DAYS) {
    const w = score.windows[days];
    add(`actual_${days}d_price`, w.price);
    add(`actual_${days}d_return`, w.actualReturn);
    add(`error_${days}d`, w.error);
    columns.push(`direction_correct_${days}d`);
    values.push(w.direction ?? 0);
    // The direction default is 0, so only a newly scored window may set it.
    updates.push(
      `direction_correct_${days}d = CASE WHEN ${table}.actual_${days}d_price IS NULL
         THEN excluded.direction_correct_${days}d ELSE ${table}.direction_correct_${days}d END`
    );
  }
  columns.push('status');
  values.push(score.status);
  await new Promise<void>((resolve, reject) => {
    getDb().run(
      `INSERT INTO ${table} (${columns.join(', ')})
       VALUES (${columns.map(() => '?').join(', ')})
       ON CONFLICT(prediction_id) DO UPDATE SET
         ${updates.join(',\n         ')},
         status = CASE
           WHEN excluded.status IN ('pending', 'no_outcome')
             AND ${table}.status NOT IN ('pending', 'no_outcome') THEN ${table}.status
           ELSE excluded.status
         END`,
      values,
      (err) => (err ? reject(err) : resolve())
    );
  });
}

function allRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => (err ? reject(err) : resolve((rows || []) as T[])));
  });
}

/**
 * Clear actuals that were written before their window matured (legacy bug:
 * fetchActualPrice used "latest price ≤ future target date" = today's price).
 */
async function scrubPrematureActuals(now: string): Promise<number> {
  const db = getDb();
  const age = `julianday('${toIsoDate(now)}') - julianday(cp.prediction_date)`;
  const clear = (days: number) => `
         actual_${days}d_price = CASE WHEN ${age} < ${days} THEN NULL ELSE actual_${days}d_price END,
         actual_${days}d_return = CASE WHEN ${age} < ${days} THEN NULL ELSE actual_${days}d_return END,
         error_${days}d = CASE WHEN ${age} < ${days} THEN NULL ELSE error_${days}d END,
         direction_correct_${days}d = CASE WHEN ${age} < ${days} THEN 0 ELSE direction_correct_${days}d END`;
  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE prediction_results
       SET ${[30, 90, 180, 365].map(clear).join(',')},
         status = CASE WHEN ${age} < 7 THEN 'pending' ELSE status END
       FROM card_predictions cp
       WHERE cp.id = prediction_results.prediction_id
         AND ${age} < 90
         AND (
           (${age} < 30 AND prediction_results.actual_30d_price IS NOT NULL)
           OR (${age} < 90 AND prediction_results.actual_90d_price IS NOT NULL)
         )`,
      function (this: { changes: number }, err) {
        if (err) return reject(err);
        resolve(this.changes || 0);
      }
    );
  });
}

/**
 * The price basis a raw forecast was made on, reconstructed as of the
 * prediction date with the series rule the engine uses: sold comps alone once
 * there are eight of them, otherwise the newest day's preferred feed. When
 * several feeds quoted that day, the one matching the recorded price wins.
 */
export async function resolveRawEntry(
  uniqueIdentifier: string,
  predictionDate: string,
  currentPrice: number,
  lastHistoryDate?: string | null
): Promise<LabelEntry | null> {
  const untilExclusive = addDays(predictionDate, 1);
  const onePiece = isOnePieceUid(uniqueIdentifier);
  const rows = onePiece
    ? await allRows<{ date: string; price: number | null; source: string | null }>(
        `SELECT date, COALESCE(marketPrice, inventoryPrice) AS price, source
         FROM onepiece_price_history
         WHERE catalogId = ? AND date < ?
         ORDER BY date DESC LIMIT 400`,
        [uniqueIdentifier.slice(3), untilExclusive]
      )
    : await allRows<{ date: string; price: number | null; source: string | null }>(
        `SELECT date, COALESCE(marketPrice, price) AS price, source
         FROM price_history
         WHERE uniqueIdentifier = ? AND source IN (${PREDICTION_SOURCES_SQL}) AND date < ?
         ORDER BY date DESC LIMIT 400`,
        [uniqueIdentifier, untilExclusive]
      );
  const usable = rows.filter((r) => r.price != null && r.price > 0);
  if (usable.length === 0) return null;

  const sold = usable.filter((r) => r.source === 'pricecharting_sold');
  const series = sold.length >= 8 ? sold : usable;
  const newestDay = toIsoDate(series[0].date);
  const cents = Math.round(currentPrice * 100);
  const sameDay = series
    .filter((r) => toIsoDate(r.date) === newestDay)
    .sort(
      (a, b) =>
        Number(Math.round((b.price as number) * 100) === cents) -
          Number(Math.round((a.price as number) * 100) === cents) ||
        historySourceRank(a.source) - historySourceRank(b.source) ||
        String(a.source).localeCompare(String(b.source))
    );
  const basisOf = onePiece ? onePieceBasis : rawBasis;
  return {
    date: lastHistoryDate ? toIsoDate(lastHistoryDate) : newestDay,
    price: currentPrice,
    basis: basisOf(sameDay[0].source),
  };
}

export async function updateActualResults(
  options: { now?: string; policy?: LabelPolicy } = {}
): Promise<{ updated: number }> {
  const now = toIsoDate(options.now ?? lastCompleteDay());
  const policy = options.policy ?? DEFAULT_LABEL_POLICY;

  try {
    const scrubbed = await scrubPrematureActuals(now);
    if (scrubbed > 0) {
      logger.info(`Scrubbed premature forward-test actuals on ${scrubbed} rows`);
    }
  } catch (err) {
    logger.warn('Failed to scrub premature forward-test actuals:', err);
  }

  // Only predictions with a window that can still be resolved.
  const pendingPredictions = await allRows<
    ForwardPrediction & {
      card_id: string;
      unique_identifier: string | null;
      last_history_date: string | null;
    }
  >(
    `SELECT cp.id, cp.card_id, cp.unique_identifier, cp.prediction_date, cp.current_price,
            cp.last_history_date,
            cp.expected_7d_return, cp.expected_30d_return, cp.expected_90d_return,
            cp.expected_180d_return, cp.expected_365d_return,
            pr.actual_7d_price, pr.actual_30d_price, pr.actual_90d_price,
            pr.actual_180d_price, pr.actual_365d_price
     FROM card_predictions cp
     LEFT JOIN prediction_results pr ON pr.prediction_id = cp.id
     WHERE ${pendingWindowSql('cp', 'pr', now, policy)}
     ORDER BY CASE WHEN pr.actual_7d_price IS NULL THEN 0 ELSE 1 END,
              cp.prediction_date ASC
     LIMIT 20000`
  );

  let updated = 0;
  const longest = labelWindow('2000-01-01', WINDOW_DAYS[WINDOW_DAYS.length - 1], policy);
  const spanDays = WINDOW_DAYS[WINDOW_DAYS.length - 1] + longest.toleranceDays;

  for (const pred of pendingPredictions) {
    try {
      // The outcome must be the same printing and feed the forecast was made on.
      const uid = pred.unique_identifier || (await soleMappingFor(pred.card_id));
      const currentPrice = pred.current_price || 0;
      const entry =
        uid && currentPrice > 0
          ? await resolveRawEntry(uid, pred.prediction_date, currentPrice, pred.last_history_date)
          : null;
      const observations =
        uid && entry
          ? await fetchRawLabelObservations(
              uid,
              addDays(pred.prediction_date, 1),
              addDays(pred.prediction_date, spanDays)
            )
          : [];
      const labels = forwardLabels(pred, entry, observations, now, policy);
      await upsertForwardScore(
        'prediction_results',
        pred.id,
        scoreForwardPrediction(pred, labels),
        now
      );
      updated++;
    } catch (err) {
      logger.warn(`Forward test update failed for prediction ${pred.id}:`, err);
    }
  }

  // Bulk-refresh status for rows that already have mature actuals but were left pending
  // (e.g. after scrubbing premature 30d/90d fills).
  try {
    const refreshed = await bulkRefreshStatuses();
    if (refreshed > 0) {
      logger.info(`Bulk-refreshed forward-test status on ${refreshed} rows`);
    }
  } catch (err) {
    logger.warn('Bulk forward-test status refresh failed:', err);
  }

  return { updated };
}

/**
 * Older predictions stored only a card id. They can be scored only when the
 * card has exactly one printing; guessing among finishes would mix bases.
 */
async function soleMappingFor(cardId: string): Promise<string | null> {
  const rows = await allRows<{ uniqueIdentifier: string }>(
    `SELECT uniqueIdentifier FROM card_mappings WHERE cardId = ? LIMIT 2`,
    [cardId]
  );
  return rows.length === 1 ? rows[0].uniqueIdentifier : null;
}

/**
 * Recomputes status for every row with resolved actuals using the
 * information-adding hit definition. Run after outcome updates so legacy rows
 * scored under the old lenient threshold are re-evaluated honestly.
 */
async function bulkRefreshStatuses(): Promise<number> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.run(
      `UPDATE prediction_results SET status = CASE
         WHEN actual_90d_price IS NOT NULL THEN
           CASE
             WHEN
               IFNULL(error_7d, 1) < 0.5 * MAX(ABS(IFNULL(actual_7d_return, 0)), 0.03)
                 AND IFNULL(direction_correct_7d, 0) = 1
                 AND IFNULL(error_30d, 1) < 0.5 * MAX(ABS(IFNULL(actual_30d_return, 0)), 0.03)
                 AND IFNULL(direction_correct_30d, 0) = 1
                 AND error_90d < 0.5 * MAX(ABS(actual_90d_return), 0.03)
                 AND direction_correct_90d = 1
               THEN 'hit'
             WHEN
               (IFNULL(error_7d, 1) < 0.5 * MAX(ABS(IFNULL(actual_7d_return, 0)), 0.03)
                  AND IFNULL(direction_correct_7d, 0) = 1)
               OR (IFNULL(error_30d, 1) < 0.5 * MAX(ABS(IFNULL(actual_30d_return, 0)), 0.03)
                  AND IFNULL(direction_correct_30d, 0) = 1)
               OR (error_90d < 0.5 * MAX(ABS(actual_90d_return), 0.03)
                  AND direction_correct_90d = 1)
               THEN 'partially_correct'
             ELSE 'missed'
           END
         WHEN actual_30d_price IS NOT NULL THEN
           CASE
             WHEN
               IFNULL(error_7d, 1) < 0.5 * MAX(ABS(IFNULL(actual_7d_return, 0)), 0.03)
                 AND IFNULL(direction_correct_7d, 0) = 1
                 AND error_30d < 0.5 * MAX(ABS(actual_30d_return), 0.03)
                 AND direction_correct_30d = 1
               THEN 'hit'
             WHEN
               (IFNULL(error_7d, 1) < 0.5 * MAX(ABS(IFNULL(actual_7d_return, 0)), 0.03)
                  AND IFNULL(direction_correct_7d, 0) = 1)
               OR (error_30d < 0.5 * MAX(ABS(actual_30d_return), 0.03)
                  AND direction_correct_30d = 1)
               THEN 'partially_correct'
             ELSE 'missed'
           END
         WHEN actual_7d_price IS NOT NULL THEN
           CASE
             WHEN error_7d < 0.5 * MAX(ABS(actual_7d_return), 0.03)
                  AND direction_correct_7d = 1 THEN 'hit'
             ELSE 'missed'
           END
         ELSE 'pending'
       END
       WHERE actual_7d_price IS NOT NULL OR actual_30d_price IS NOT NULL OR actual_90d_price IS NOT NULL`,
      function (this: { changes: number }, err) {
        if (err) return reject(err);
        resolve(this.changes || 0);
      }
    );
  });
}

function trackingScopeSql(alias = 'cp'): string {
  return `${alias}.prediction_date >= date('now', '-${TRACKING_LOOKBACK_DAYS} days')`;
}

export async function getForwardTestStatus(): Promise<ForwardTestStatus> {
  const db = getDb();

  const latestRun: { id: number; prediction_date: string } | null = await new Promise(
    (resolve, reject) => {
      db.get(
        `SELECT pr.id, (
         SELECT prediction_date FROM card_predictions WHERE run_id = pr.id LIMIT 1
       ) AS prediction_date
       FROM prediction_runs pr
       ORDER BY pr.id DESC LIMIT 1`,
        [],
        (err, row: any) => {
          if (err) return reject(err);
          resolve(row ? { id: row.id, prediction_date: row.prediction_date } : null);
        }
      );
    }
  );

  const totalPredictions: number = await new Promise((resolve, reject) => {
    db.get(
      `SELECT COUNT(*) as count FROM card_predictions cp WHERE ${trackingScopeSql('cp')}`,
      [],
      (err, row: any) => {
        if (err) return reject(err);
        resolve(row?.count || 0);
      }
    );
  });

  const matureEnoughFor7d: number = await new Promise((resolve, reject) => {
    db.get(
      `SELECT COUNT(*) as count FROM card_predictions cp
       WHERE ${trackingScopeSql('cp')}
         AND julianday('now') - julianday(cp.prediction_date) >= 7`,
      [],
      (err, row: any) => {
        if (err) return reject(err);
        resolve(row?.count || 0);
      }
    );
  });

  const statusCounts: any = await new Promise((resolve, reject) => {
    db.get(
      `SELECT
         SUM(CASE WHEN pr.status = 'hit' THEN 1 ELSE 0 END) AS hit,
         SUM(CASE WHEN pr.status = 'missed' THEN 1 ELSE 0 END) AS missed,
         SUM(CASE WHEN pr.status = 'partially_correct' THEN 1 ELSE 0 END) AS partial,
         SUM(CASE WHEN pr.id IS NULL OR pr.status = 'pending' THEN 1 ELSE 0 END) AS pending,
         SUM(CASE WHEN pr.status = 'no_outcome' THEN 1 ELSE 0 END) AS unscorable
       FROM card_predictions cp
       LEFT JOIN prediction_results pr ON pr.prediction_id = cp.id
       WHERE ${trackingScopeSql('cp')}`,
      [],
      (err, row: any) => {
        if (err) return reject(err);
        resolve(row || { hit: 0, missed: 0, partial: 0, pending: 0, unscorable: 0 });
      }
    );
  });

  const hit = statusCounts.hit || 0;
  const missed = statusCounts.missed || 0;
  const partiallyCorrect = statusCounts.partial || 0;
  const pending = statusCounts.pending || 0;
  const totalResolved = hit + missed + partiallyCorrect;
  const overallAccuracy = totalResolved > 0 ? (hit + partiallyCorrect * 0.5) / totalResolved : null;

  const getWindowStats = async (days: number): Promise<WindowAccuracy> => {
    const cols = WINDOW_COLS[days];
    if (!cols) {
      return {
        pending: totalPredictions,
        hit: 0,
        missed: 0,
        accuracy: null,
        rankIC: null,
        meanBias: null,
        hitRate: null,
      };
    }

    const stats: any = await new Promise((resolve, reject) => {
      db.get(
        `SELECT
           COUNT(*) AS eligible,
           SUM(CASE WHEN pr.${cols.price} IS NOT NULL THEN 1 ELSE 0 END) AS scored,
           SUM(CASE WHEN pr.${cols.dir} = 1 THEN 1 ELSE 0 END) AS correct
         FROM card_predictions cp
         LEFT JOIN prediction_results pr ON pr.prediction_id = cp.id
         WHERE ${trackingScopeSql('cp')}
           AND julianday('now') - julianday(cp.prediction_date) >= ?`,
        [days],
        (err, row: any) => {
          if (err) return reject(err);
          resolve(row || { eligible: 0, scored: 0, correct: 0 });
        }
      );
    });

    const eligible = stats.eligible || 0;
    const scored = stats.scored || 0;
    const correct = stats.correct || 0;
    const pendingCount = Math.max(eligible - scored, 0);

    // Also count immature predictions in this lookback as pending for the window
    const immature: number = await new Promise((resolve, reject) => {
      db.get(
        `SELECT COUNT(*) as count FROM card_predictions cp
         WHERE ${trackingScopeSql('cp')}
           AND julianday('now') - julianday(cp.prediction_date) < ?`,
        [days],
        (err, row: any) => {
          if (err) return reject(err);
          resolve(row?.count || 0);
        }
      );
    });

    // Skill metrics from a deterministic stride sample of resolved outcomes.
    const expectedCol = `expected_${days}d_return`;
    const samples: Array<{ predicted: number; actual: number | null }> = await new Promise(
      (resolve, reject) => {
        db.all(
          `SELECT cp.${expectedCol} AS predicted, pr.${days === 7 ? 'actual_7d_return' : days === 30 ? 'actual_30d_return' : days === 90 ? 'actual_90d_return' : days === 180 ? 'actual_180d_return' : 'actual_365d_return'} AS actual
         FROM prediction_results pr
         JOIN card_predictions cp ON cp.id = pr.prediction_id
         WHERE ${trackingScopeSql('cp')}
           AND pr.${days === 7 ? 'actual_7d_return' : days === 30 ? 'actual_30d_return' : days === 90 ? 'actual_90d_return' : days === 180 ? 'actual_180d_return' : 'actual_365d_return'} IS NOT NULL
           AND cp.${expectedCol} IS NOT NULL
           AND pr.prediction_id % 20 = 0
         LIMIT 20000`,
          [],
          (err, rows: any[]) => {
            if (err) return reject(err);
            resolve(
              (rows || []).map((r) => ({
                predicted: Number(r.predicted),
                actual: r.actual != null ? Number(r.actual) : null,
              }))
            );
          }
        );
      }
    );

    const metrics = computeValidationMetrics(samples);

    return {
      pending: pendingCount + immature,
      hit: correct,
      missed: Math.max(scored - correct, 0),
      accuracy: scored > 0 ? correct / scored : null,
      rankIC: metrics.rankIC,
      meanBias: metrics.meanBias,
      hitRate: metrics.hitRate,
    };
  };

  const [_7d, _30d, _90d, _180d, _365d] = (await Promise.all(
    WINDOW_DAYS.map((d) => getWindowStats(d))
  )) as [
    Awaited<ReturnType<typeof getWindowStats>>,
    Awaited<ReturnType<typeof getWindowStats>>,
    Awaited<ReturnType<typeof getWindowStats>>,
    Awaited<ReturnType<typeof getWindowStats>>,
    Awaited<ReturnType<typeof getWindowStats>>,
  ];

  const getCategoryStats = async (): Promise<CategoryAccuracy[]> => {
    const categories = [
      'strong_buy',
      'watch_dip',
      'recovery',
      'momentum',
      'stagnant',
      'avoid',
      'downtrend',
    ];
    const results: CategoryAccuracy[] = [];

    for (const cat of categories) {
      const stats: any = await new Promise((resolve, reject) => {
        db.get(
          `SELECT
            COUNT(*) as total,
            COUNT(CASE WHEN pr.status = 'hit' THEN 1 END) as hit,
            COUNT(CASE WHEN pr.status = 'missed' THEN 1 END) as missed,
            COUNT(CASE WHEN pr.status = 'partially_correct' THEN 1 END) as partial,
            AVG(CASE WHEN pr.error_90d IS NOT NULL THEN pr.error_90d END) as avg_error
          FROM card_predictions cp
          LEFT JOIN prediction_results pr ON pr.prediction_id = cp.id
          WHERE ${trackingScopeSql('cp')}
          AND cp.category = ?`,
          [cat],
          (err, row: any) => {
            if (err) return reject(err);
            resolve(row || { total: 0, hit: 0, missed: 0, partial: 0, avg_error: null });
          }
        );
      });

      const resolved = (stats.hit || 0) + (stats.missed || 0) + (stats.partial || 0);
      results.push({
        category: cat,
        total: stats.total || 0,
        hit: stats.hit || 0,
        missed: stats.missed || 0,
        partiallyCorrect: stats.partial || 0,
        accuracy: resolved > 0 ? (stats.hit + stats.partial * 0.5) / resolved : null,
        avgError: stats.avg_error,
      });
    }

    return results;
  };

  const getPriceRangeStats = async () => {
    const getStatsForRange = (minPrice: number, maxPrice: number | null) => {
      return new Promise<{ total: number; hit: number; accuracy: number | null }>(
        (resolve, reject) => {
          const priceClause =
            maxPrice !== null
              ? 'AND cp.current_price >= ? AND cp.current_price < ?'
              : 'AND cp.current_price >= ?';
          const params = maxPrice !== null ? [minPrice, maxPrice] : [minPrice];

          db.get(
            `SELECT
            COUNT(*) as total,
            COUNT(CASE WHEN pr.status = 'hit' THEN 1 END) as hit,
            COUNT(CASE WHEN pr.status = 'missed' THEN 1 END) as missed,
            COUNT(CASE WHEN pr.status = 'partially_correct' THEN 1 END) as partial
          FROM card_predictions cp
          LEFT JOIN prediction_results pr ON pr.prediction_id = cp.id
          WHERE ${trackingScopeSql('cp')}
          ${priceClause}`,
            params,
            (err, row: any) => {
              if (err) return reject(err);
              const r = row || { total: 0, hit: 0, missed: 0, partial: 0 };
              const resolved = r.hit + r.missed + r.partial;
              const accuracy = resolved > 0 ? (r.hit + r.partial * 0.5) / resolved : null;
              resolve({ total: r.total, hit: r.hit, accuracy });
            }
          );
        }
      );
    };

    const [under5, fiveToFifty, overFifty] = await Promise.all([
      getStatsForRange(0, 5),
      getStatsForRange(5, 50),
      getStatsForRange(50, null),
    ]);

    return { under5, fiveToFifty, overFifty };
  };

  const [byCategory, byPriceRange] = await Promise.all([getCategoryStats(), getPriceRangeStats()]);

  return {
    totalPredictions,
    pending,
    hit,
    missed,
    partiallyCorrect,
    overallAccuracy,
    latestRunId: latestRun?.id ?? null,
    latestRunDate: latestRun?.prediction_date ?? null,
    matureEnoughFor7d,
    unscorable: statusCounts.unscorable || 0,
    byWindow: { _7d, _30d, _90d, _180d, _365d },
    byCategory,
    byPriceRange,
  };
}
