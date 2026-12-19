/**
 * Database readers that turn stored price rows into label observations.
 *
 * `price_history`, `onepiece_price_history` and `graded_price_history` record
 * the market date of a quote but not when the row first arrived, so every
 * observation read here has no `firstSeenAt` and labels built from it are
 * `retrospective` (see `LabelKnowledge`).
 */
import { dbAll } from '../../db/promisified';
import { PREDICTION_SOURCES_SQL } from '../../services/predictionSources';
import {
  DEFAULT_LABEL_POLICY,
  ForecastLabel,
  LabelEntry,
  LabelObservation,
  LabelPolicy,
  addDays,
  labelWindow,
  resolveLabel,
  toIsoDate,
} from './policy';

export const SLAB_LABEL_GRADER = 'psa';
export const SLAB_LABEL_GRADE = '10';

/** Basis key for an ungraded quote: one feed, never mixed (sold comps are not asks). */
export function rawBasis(source: string | null | undefined): string {
  return `raw:${source || 'unknown'}`;
}

/** Basis key for a One Piece ungraded quote. */
export function onePieceBasis(source: string | null | undefined): string {
  return `op:${source || 'optcg'}`;
}

/** Basis key for a PSA 10 quote of one finish from one feed. */
export function slabBasis(variantKey: string | null | undefined, source?: string | null): string {
  return `psa10:${variantKey || 'normal'}:${source || 'pricecharting'}`;
}

export function isOnePieceUid(uniqueIdentifier: string): boolean {
  return uniqueIdentifier.startsWith('op:');
}

/**
 * Quotes for one raw printing with `fromDate <= date <= toDate`. Every stored
 * source comes back as its own basis; the label resolver keeps to one.
 */
export async function fetchRawLabelObservations(
  uniqueIdentifier: string,
  fromDate: string,
  toDate: string
): Promise<LabelObservation[]> {
  const from = toIsoDate(fromDate);
  const untilExclusive = addDays(toDate, 1);

  if (isOnePieceUid(uniqueIdentifier)) {
    const rows = await dbAll<{
      date: string;
      marketPrice: number | null;
      inventoryPrice: number | null;
      source: string | null;
    }>(
      `SELECT date, marketPrice, inventoryPrice, source
       FROM onepiece_price_history
       WHERE catalogId = ? AND date >= ? AND date < ?
       ORDER BY date ASC`,
      [uniqueIdentifier.slice(3), from, untilExclusive]
    );
    return rows.map((r) => ({
      date: toIsoDate(r.date),
      price: r.marketPrice ?? r.inventoryPrice ?? 0,
      basis: onePieceBasis(r.source),
    }));
  }

  const rows = await dbAll<{
    date: string;
    price: number | null;
    marketPrice: number | null;
    source: string | null;
  }>(
    `SELECT date, price, marketPrice, source
     FROM price_history
     WHERE uniqueIdentifier = ? AND source IN (${PREDICTION_SOURCES_SQL})
       AND date >= ? AND date < ?
     ORDER BY date ASC`,
    [uniqueIdentifier, from, untilExclusive]
  );
  return rows.map((r) => ({
    date: toIsoDate(r.date),
    price: r.marketPrice ?? r.price ?? 0,
    basis: rawBasis(r.source),
  }));
}

/** PSA 10 quotes for one card with `fromDate <= date <= toDate`, one basis per finish and feed. */
export async function fetchSlabLabelObservations(
  cardId: string,
  fromDate: string,
  toDate: string
): Promise<LabelObservation[]> {
  const rows = await dbAll<{
    date: string;
    price: number | null;
    variantKey: string | null;
    source: string | null;
  }>(
    `SELECT date, price, variantKey, source
     FROM graded_price_history
     WHERE cardId = ? AND LOWER(grader) = ? AND grade = ?
       AND date >= ? AND date < ?
     ORDER BY date ASC`,
    [cardId, SLAB_LABEL_GRADER, SLAB_LABEL_GRADE, toIsoDate(fromDate), addDays(toDate, 1)]
  );
  return rows.map((r) => ({
    date: toIsoDate(r.date),
    price: r.price ?? 0,
    basis: slabBasis(r.variantKey, r.source),
  }));
}

export interface ResolveStoredLabelOptions {
  asOf: string;
  horizonDays: number;
  entry: LabelEntry;
  /** Evaluation clock: the last fully ingested day. */
  now: string;
  policy?: LabelPolicy;
}

/** Label for a raw printing from the entry the forecast was made on. */
export async function resolveRawLabel(
  uniqueIdentifier: string,
  options: ResolveStoredLabelOptions
): Promise<ForecastLabel> {
  const policy = options.policy ?? DEFAULT_LABEL_POLICY;
  const window = labelWindow(options.asOf, options.horizonDays, policy);
  const observations = await fetchRawLabelObservations(
    uniqueIdentifier,
    addDays(options.asOf, 1),
    window.windowEnd
  );
  return resolveLabel({ ...options, observations, policy });
}

/** Label for a PSA 10 slab from the entry the forecast was made on. */
export async function resolveSlabLabel(
  cardId: string,
  options: ResolveStoredLabelOptions
): Promise<ForecastLabel> {
  const policy = options.policy ?? DEFAULT_LABEL_POLICY;
  const window = labelWindow(options.asOf, options.horizonDays, policy);
  const observations = await fetchSlabLabelObservations(
    cardId,
    addDays(options.asOf, 1),
    window.windowEnd
  );
  return resolveLabel({ ...options, observations, policy });
}

/**
 * Default evaluation clock: yesterday (UTC). Today's feeds may still be
 * arriving, so a label is never resolved from a partially ingested day.
 */
export function lastCompleteDay(clock: Date = new Date()): string {
  return addDays(clock.toISOString().slice(0, 10), -1);
}
