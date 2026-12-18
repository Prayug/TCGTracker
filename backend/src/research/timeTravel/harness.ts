/**
 * Time-travel harness: freeze what a forecast run knew and said at a cutoff,
 * let time pass, then prove a re-run at the same cutoff still says the same.
 *
 * A frozen view holds everything that must not move once the cutoff is fixed:
 * the eligible universe, each card's features, prediction, rank, blend weight
 * and stated confidence, the calibration models and the population as of the
 * cutoff. Labels are kept apart, because they are supposed to change as
 * outcomes mature.
 *
 * The price tables keep no first-seen time, so a recomputed view is
 * retrospective: a sale that arrives late with an old date is indistinguishable
 * from one that was always there. The harness therefore fingerprints the rows
 * dated on or before the cutoff with its own queries. When those fingerprints
 * match the freeze, the recomputation saw exactly what was known then and any
 * difference in output is a look-ahead leak. When they differ, the history was
 * revised and the difference is reported as a revision instead.
 */
import { dbAll } from '../../db/promisified';
import { BacktestResult, runBacktest } from '../../services/backtestEngine';
import { PREDICTION_SOURCES_SQL } from '../../services/predictionSources';
import { runSlabBacktest } from '../../services/slabBacktestEngine';
import {
  DEFAULT_LABEL_POLICY,
  LabelPolicy,
  LabelReason,
  LabelStatus,
  addDays,
  labelWindow,
  toIsoDate,
} from '../labels/policy';
import { fingerprint } from './seeded';

export type TimeTravelAsset = 'raw' | 'psa10';

export interface FreezeRequest {
  asset: TimeTravelAsset;
  cutoff: string;
  horizonDays: number;
  /** Score exactly these cards. Omit to draw a seeded sample (or everything). */
  cardIds?: string[];
  sampleSize?: number;
  seed?: number;
  /** Evaluation clock for labels. It must never change the frozen view. */
  now?: string;
  labelPolicy?: LabelPolicy;
}

/** What one card's forecast was made of and what it said. */
export interface FrozenCard {
  id: string;
  cardId: string;
  currentPrice: number;
  predictedReturn: number;
  category: string;
  signalScore: number | null;
  liquidityScore: number;
  dataQualityScore: number;
  riskScore: number;
  /** Weight of the series forecast in the blend; null where the engine does not blend. */
  statisticalWeight: number | null;
  /** Stated reliability of the series forecast; null where there is none. */
  confidence: string | null;
  /** PSA 10 population as of the cutoff; null when none was recorded by then. */
  population: number | null;
}

export interface FrozenInputs {
  /** Fingerprint of the price rows dated on or before the cutoff. */
  history: string;
  /** Fingerprint of present-day metadata the engines still read. */
  metadata: string;
}

export interface FrozenCalibration {
  basis: string;
  eligibleLabelCutoff: string | null;
  /** Content fingerprint per horizon; null where no model could be built. */
  models: Record<string, string | null>;
  /** Fingerprint of the calibration labels that were known at the cutoff. */
  inputFingerprint: string;
}

export interface FrozenView {
  asset: TimeTravelAsset;
  cutoff: string;
  horizonDays: number;
  /**
   * Always `retrospective` for a view computed from the database: without
   * first-seen times the rows are whatever is stored now for those dates.
   */
  knowledge: 'retrospective';
  /** Ids the run scored, ascending. */
  universe: string[];
  cards: Record<string, FrozenCard>;
  /** Scored ids from the highest predicted return to the lowest. */
  ranks: string[];
  calibration: FrozenCalibration;
  sample: BacktestResult['sample'];
  /** Per id with history on or before the cutoff. */
  inputs: Record<string, FrozenInputs>;
  /** One hash over everything above. */
  fingerprint: string;
}

export interface FrozenLabel {
  status: LabelStatus;
  reason: LabelReason;
  realizedReturn: number | null;
  exitDate: string | null;
}

export interface FrozenRun {
  view: FrozenView;
  /** Outcomes as of the evaluation clock. These are expected to change over time. */
  labels: Record<string, FrozenLabel>;
}

/** Latest PSA 10 population recorded on or before `cutoff`. */
export async function fetchPopulationAsOf(cardId: string, cutoff: string): Promise<number | null> {
  const rows = await dbAll<{ psa10: number | null }>(
    `SELECT psa10 FROM population_history
     WHERE cardId = ? AND date < ? AND psa10 IS NOT NULL
     ORDER BY date DESC LIMIT 1`,
    [cardId, addDays(cutoff, 1)]
  );
  return rows[0]?.psa10 ?? null;
}

/** Calibration labels whose outcome was already known at `cutoff`, either asset. */
async function calibrationInputFingerprint(cutoff: string, policy: LabelPolicy): Promise<string> {
  const rows = await dbAll<{
    horizon: number;
    asset: string;
    card_id: string;
    source: string;
    prediction_date: string | null;
    label_observed_on: string | null;
    signal_score: number | null;
    predicted_return: number;
    actual_return: number;
  }>(
    `SELECT horizon, asset, card_id, source, prediction_date, label_observed_on,
            signal_score, predicted_return, actual_return
     FROM calibration_samples
     WHERE prediction_date IS NOT NULL AND prediction_date <= ?
     ORDER BY horizon, asset, prediction_date, card_id, source`,
    [cutoff]
  );
  const known = rows.filter((r) => {
    const knownOn =
      r.label_observed_on ??
      labelWindow(toIsoDate(r.prediction_date as string), r.horizon, policy).windowEnd;
    return toIsoDate(knownOn) <= cutoff;
  });
  return fingerprint(known);
}

async function rawInputs(
  cutoff: string,
  cardIds?: string[]
): Promise<Record<string, FrozenInputs>> {
  const mappings = await dbAll<{
    cardId: string;
    uid: string;
    cardName: string | null;
    cardNumber: string | null;
    rarity: string | null;
  }>(
    `SELECT cardId, uniqueIdentifier AS uid, cardName, cardNumber, rarity
     FROM card_mappings ORDER BY uniqueIdentifier`
  );
  const wanted = cardIds ? new Set(cardIds) : null;
  const inputs: Record<string, FrozenInputs> = {};
  for (const m of mappings) {
    if (wanted && !wanted.has(m.cardId)) continue;
    const history = await dbAll(
      `SELECT date, source, price, marketPrice, volume FROM price_history
       WHERE uniqueIdentifier = ? AND source IN (${PREDICTION_SOURCES_SQL}) AND date < ?
       ORDER BY date, source`,
      [m.uid, addDays(cutoff, 1)]
    );
    if (history.length === 0) continue;
    inputs[m.uid] = {
      history: fingerprint(history),
      metadata: fingerprint([m.cardName, m.cardNumber, m.rarity]),
    };
  }
  return inputs;
}

async function slabInputs(
  cutoff: string,
  cardIds?: string[]
): Promise<Record<string, FrozenInputs>> {
  const rows = await dbAll<{
    cardId: string;
    variantKey: string;
    date: string;
    source: string;
    price: number;
  }>(
    `SELECT cardId, variantKey, date, source, price FROM graded_price_history
     WHERE LOWER(grader) = 'psa' AND grade = '10' AND price > 0 AND date < ?
     ORDER BY cardId, date, variantKey`,
    [addDays(cutoff, 1)]
  );
  const wanted = cardIds ? new Set(cardIds) : null;
  const byCard = new Map<string, unknown[]>();
  for (const r of rows) {
    if (wanted && !wanted.has(r.cardId)) continue;
    const list = byCard.get(r.cardId) ?? [];
    list.push([r.variantKey, r.date, r.source, r.price]);
    byCard.set(r.cardId, list);
  }
  const inputs: Record<string, FrozenInputs> = {};
  for (const [cardId, history] of byCard) {
    const metadata = await dbAll(
      `SELECT gp.verified, cm.cardName, cm.cardNumber, cm.rarity
       FROM graded_prices gp LEFT JOIN card_mappings cm ON cm.cardId = gp.cardId
       WHERE gp.cardId = ? AND LOWER(gp.grader) = 'psa' AND gp.grade = '10'
       ORDER BY gp.variantKey, cm.uniqueIdentifier`,
      [cardId]
    );
    inputs[cardId] = { history: fingerprint(history), metadata: fingerprint(metadata) };
  }
  return inputs;
}

/**
 * Runs the engine at the cutoff without recording anything and returns the
 * frozen view next to the labels the evaluation clock can already resolve.
 */
export async function freezeRun(request: FreezeRequest): Promise<FrozenRun> {
  const cutoff = toIsoDate(request.cutoff);
  const policy = request.labelPolicy ?? DEFAULT_LABEL_POLICY;
  const options = {
    now: request.now,
    seed: request.seed,
    labelPolicy: policy,
    persist: false,
  } as const;
  const result =
    request.asset === 'raw'
      ? await runBacktest(
          cutoff,
          request.horizonDays,
          request.cardIds,
          undefined,
          request.sampleSize,
          {},
          options
        )
      : await runSlabBacktest(cutoff, request.horizonDays, request.cardIds, undefined, {
          ...options,
          sampleSize: request.sampleSize,
        });

  const cards: Record<string, FrozenCard> = {};
  const labels: Record<string, FrozenLabel> = {};
  for (const card of result.cardResults) {
    const id = request.asset === 'raw' ? (card.uniqueIdentifier ?? card.cardId) : card.cardId;
    cards[id] = {
      id,
      cardId: card.cardId,
      currentPrice: card.currentPrice,
      predictedReturn: card.predictedReturn,
      category: card.category,
      signalScore: card.signalScore ?? null,
      liquidityScore: card.liquidityScore,
      dataQualityScore: card.dataQualityScore,
      riskScore: card.riskScore,
      statisticalWeight: card.statisticalWeight ?? null,
      confidence: card.forecastReliability ?? null,
      population: await fetchPopulationAsOf(card.cardId, cutoff),
    };
    labels[id] = {
      status: card.labelStatus,
      reason: card.labelReason,
      realizedReturn: card.actualReturn,
      exitDate: card.exitDate,
    };
  }

  const universe = Object.keys(cards).sort();
  const ranks = [...universe].sort(
    (a, b) => cards[b].predictedReturn - cards[a].predictedReturn || (a < b ? -1 : 1)
  );
  const models: Record<string, string | null> = {};
  for (const [horizon, hash] of Object.entries(result.calibration.modelFingerprints)) {
    models[horizon] = hash;
  }
  const body = {
    asset: request.asset,
    cutoff,
    horizonDays: request.horizonDays,
    knowledge: 'retrospective' as const,
    universe,
    cards,
    ranks,
    calibration: {
      basis: result.calibration.basis,
      eligibleLabelCutoff: result.calibration.eligibleLabelCutoff,
      models,
      inputFingerprint: await calibrationInputFingerprint(cutoff, policy),
    },
    sample: result.sample,
    inputs:
      request.asset === 'raw'
        ? await rawInputs(cutoff, request.cardIds)
        : await slabInputs(cutoff, request.cardIds),
  };
  return { view: { ...body, fingerprint: fingerprint(body) }, labels };
}

export type DriftCause =
  /** Inputs dated on or before the cutoff were identical, yet the output moved. */
  | 'leak'
  /** A price row dated on or before the cutoff was added, changed or removed afterwards. */
  | 'revised_history'
  /** A calibration label that counts as known at the cutoff was added or changed afterwards. */
  | 'revised_calibration_labels'
  /** Present-day metadata the engines still read (name, rarity, verification) changed. */
  | 'present_day_metadata';

export interface Drift {
  cause: DriftCause;
  /** Card id, or null for something that belongs to the whole run. */
  id: string | null;
  field: string;
  before: unknown;
  after: unknown;
}

export interface TimeTravelReport {
  /** The two views are the same in every frozen field. */
  identical: boolean;
  /**
   * `as_known`: the recomputation read exactly the rows the freeze read, so it
   * equals what was known then. `retrospective`: the history itself was
   * revised in between, so it is today's account of that date.
   */
  comparison: 'as_known' | 'retrospective';
  leaks: Drift[];
  revisions: Drift[];
  /** Ids whose pre-cutoff history changed between the two views. */
  revisedIds: string[];
}

const CARD_FIELDS: Array<keyof FrozenCard> = [
  'currentPrice',
  'predictedReturn',
  'category',
  'signalScore',
  'liquidityScore',
  'dataQualityScore',
  'riskScore',
  'statisticalWeight',
  'confidence',
  'population',
];

/** Fields a changed calibration curve is allowed to move. */
const CALIBRATED_FIELDS = new Set<keyof FrozenCard>(['predictedReturn', 'category']);

/**
 * Compares a frozen view with a later recomputation at the same cutoff and
 * says, for every difference, whether it is explained by revised inputs or is
 * a look-ahead leak.
 */
export function compareViews(before: FrozenView, after: FrozenView): TimeTravelReport {
  const drifts: Drift[] = [];
  const ids = new Set([...Object.keys(before.inputs), ...Object.keys(after.inputs)]);
  const historyRevised = new Set<string>();
  const metadataChanged = new Set<string>();
  for (const id of ids) {
    const a = before.inputs[id];
    const b = after.inputs[id];
    if (!a || !b || a.history !== b.history) historyRevised.add(id);
    else if (a.metadata !== b.metadata) metadataChanged.add(id);
  }
  const poolChanged = [...ids].some((id) => !before.inputs[id] || !after.inputs[id]);
  const sampled = before.sample.seed !== null || after.sample.seed !== null;
  const labelsRevised = before.calibration.inputFingerprint !== after.calibration.inputFingerprint;

  const causeFor = (id: string, field?: keyof FrozenCard): DriftCause => {
    if (historyRevised.has(id)) return 'revised_history';
    if (metadataChanged.has(id)) return 'present_day_metadata';
    if (labelsRevised && field && CALIBRATED_FIELDS.has(field)) return 'revised_calibration_labels';
    return 'leak';
  };

  const moved = new Set<string>();
  for (const id of new Set([...before.universe, ...after.universe])) {
    const a = before.cards[id];
    const b = after.cards[id];
    if (!a || !b) {
      moved.add(id);
      // In a seeded sample one card entering the pool can displace another.
      const cause =
        causeFor(id) === 'leak' && sampled && poolChanged ? 'revised_history' : causeFor(id);
      drifts.push({ cause, id, field: 'universe', before: Boolean(a), after: Boolean(b) });
      continue;
    }
    for (const field of CARD_FIELDS) {
      if (a[field] === b[field]) continue;
      moved.add(id);
      drifts.push({ cause: causeFor(id, field), id, field, before: a[field], after: b[field] });
    }
  }

  // Cards that did not move must still be in the same order.
  const steady = (ranks: string[]) => ranks.filter((id) => !moved.has(id));
  const ranksBefore = steady(before.ranks);
  const ranksAfter = steady(after.ranks);
  if (ranksBefore.join('\n') !== ranksAfter.join('\n')) {
    drifts.push({
      cause: 'leak',
      id: null,
      field: 'ranks',
      before: ranksBefore,
      after: ranksAfter,
    });
  }

  const calibrationCause: DriftCause = labelsRevised ? 'revised_calibration_labels' : 'leak';
  if (before.calibration.basis !== after.calibration.basis) {
    drifts.push({
      cause: calibrationCause,
      id: null,
      field: 'calibration.basis',
      before: before.calibration.basis,
      after: after.calibration.basis,
    });
  }
  for (const horizon of new Set([
    ...Object.keys(before.calibration.models),
    ...Object.keys(after.calibration.models),
  ])) {
    const a = before.calibration.models[horizon] ?? null;
    const b = after.calibration.models[horizon] ?? null;
    if (a !== b) {
      drifts.push({
        cause: calibrationCause,
        id: null,
        field: `calibration.models.${horizon}`,
        before: a,
        after: b,
      });
    }
  }
  if (before.sample.candidates !== after.sample.candidates) {
    drifts.push({
      cause: poolChanged ? 'revised_history' : 'leak',
      id: null,
      field: 'sample.candidates',
      before: before.sample.candidates,
      after: after.sample.candidates,
    });
  }

  const leaks = drifts.filter((d) => d.cause === 'leak');
  const revisions = drifts.filter((d) => d.cause !== 'leak');
  const inputsRevised = historyRevised.size > 0 || metadataChanged.size > 0 || labelsRevised;
  return {
    identical: drifts.length === 0 && before.fingerprint === after.fingerprint,
    comparison: inputsRevised ? 'retrospective' : 'as_known',
    leaks,
    revisions,
    revisedIds: [...historyRevised].sort(),
  };
}

/** Recomputes a frozen view at its own cutoff and compares the two. */
export async function verifyFrozen(
  frozen: FrozenView,
  request: FreezeRequest
): Promise<{ report: TimeTravelReport; rerun: FrozenRun }> {
  const rerun = await freezeRun({
    ...request,
    asset: frozen.asset,
    cutoff: frozen.cutoff,
    horizonDays: frozen.horizonDays,
  });
  return { report: compareViews(frozen, rerun.view), rerun };
}
