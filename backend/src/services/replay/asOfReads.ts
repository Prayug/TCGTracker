/**
 * Every database read the replay engine makes, in one place, and every one of
 * them takes the day it is bounded by. Reads before the replay date end at
 * that date; reads for an outcome start after it and end at the label window.
 *
 * Price rows come through the wave 1 label sources and the population through
 * the time-travel harness. What those do not offer (the set cohort, stored
 * predictions, the knowable-row filter over the quote observations) is added
 * here with the same bound, so nothing else in the engine touches SQL.
 */
import { journal, pricing } from '@tcgtracker/shared';
import { dbAll } from '../../db/promisified';
import {
  loadOnePieceObservations,
  loadPokemonObservations,
  type CardObservations,
} from '../../pricing/observationStore';
import { addDays, toIsoDate, type LabelObservation } from '../../research/labels/policy';
import {
  fetchRawLabelObservations,
  fetchSlabLabelObservations,
} from '../../research/labels/sources';
import { fetchPopulationAsOf } from '../../research/timeTravel/harness';

/** Tables that are overwritten in place and keep no dated history. */
const CURRENT_STATE_PREFIXES = ['catalog_cards:', 'graded_prices:'];

export const isCurrentState = (observation: pricing.PriceObservation): boolean =>
  CURRENT_STATE_PREFIXES.some((prefix) => observation.id.startsWith(prefix));

function knowableOn(observation: pricing.PriceObservation, asOf: string): boolean {
  if (observation.asOfDay > asOf) return false;
  if (!observation.firstAvailableAt) return true;
  const arrived =
    pricing.marketDayOfInstant(observation.firstAvailableAt) ??
    observation.firstAvailableAt.slice(0, 10);
  return arrived <= asOf;
}

/** A missing optional table reads as "nothing recorded", never as an error. */
async function optional<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return fallback;
    throw error;
  }
}

export interface KnowableObservations {
  loaded: CardObservations;
  /** At least one usable row has no recorded arrival time. */
  missingFirstSeen: boolean;
}

/**
 * Quote observations for one print that existed on `asOf`. With
 * `includeCurrentState` (a freeze made today) the in-place tables count too,
 * so the result is exactly what the live quote reads. For a past date they are
 * left out: their rows were overwritten since and say nothing about that day.
 */
export async function loadKnowableObservations(
  print: journal.PrintRef,
  asOf: string,
  includeCurrentState: boolean
): Promise<KnowableObservations | null> {
  const day = toIsoDate(asOf);
  const rows =
    print.game === 'onepiece'
      ? await loadOnePieceObservations([print.cardId], day)
      : await loadPokemonObservations([print.cardId], day);
  const loaded = rows.get(print.cardId);
  if (!loaded) return null;
  const observations = loaded.observations.filter(
    (o) => knowableOn(o, day) && (includeCurrentState || !isCurrentState(o))
  );
  return {
    loaded: { ...loaded, observations },
    missingFirstSeen: observations.some((o) => !o.firstAvailableAt),
  };
}

/** The latest completed ingestion run filed on or before `asOf`. */
export async function snapshotIdAsOf(asOf: string): Promise<string | null> {
  const rows = await optional(
    () =>
      dbAll<{ id: number; runDate: string | null }>(
        `SELECT id, runDate FROM sync_runs
         WHERE status = 'completed' AND runDate IS NOT NULL AND runDate < ?
         ORDER BY runDate DESC, id DESC LIMIT 1`,
        [addDays(asOf, 1)]
      ),
    []
  );
  return rows[0] ? `sync_runs:${rows[0].id}:${rows[0].runDate ?? ''}` : null;
}

export interface SeriesRef {
  /** `price_history.uniqueIdentifier`, or `op:<catalogId>` for One Piece. */
  seriesId: string;
  variantKey: string;
  setId: string | null;
}

/** The stored price series of a print's finish. Catalog metadata: present-day. */
export async function seriesRefFor(
  print: journal.PrintRef,
  edition: string,
  finish: string
): Promise<SeriesRef | null> {
  if (print.game === 'onepiece') {
    const rows = await optional(
      () =>
        dbAll<{ setId: string }>(`SELECT setId FROM onepiece_catalog WHERE catalogId = ?`, [
          print.cardId,
        ]),
      []
    );
    return rows[0]
      ? { seriesId: `op:${print.cardId}`, variantKey: 'normal', setId: rows[0].setId }
      : null;
  }
  const rows = await dbAll<{ uid: string; variantKey: string | null; setId: string }>(
    `SELECT uniqueIdentifier AS uid, variantKey, setId FROM card_mappings
     WHERE cardId = ? ORDER BY uniqueIdentifier ASC`,
    [print.cardId]
  );
  const matching = rows.filter((row) => {
    const parsed = pricing.parseVariantKey(row.variantKey || 'normal');
    return parsed.edition === edition && parsed.finish === finish;
  });
  const isChannel = (key: string | null): boolean => /^cardmarket/i.test(key ?? '');
  const chosen = matching.find((row) => !isChannel(row.variantKey)) ?? matching[0];
  return chosen
    ? { seriesId: chosen.uid, variantKey: chosen.variantKey || 'normal', setId: chosen.setId }
    : null;
}

/** Raw price rows with `asOf - lookbackDays <= date <= asOf`. */
export function rawSeriesAsOf(
  seriesId: string,
  asOf: string,
  lookbackDays: number
): Promise<LabelObservation[]> {
  return fetchRawLabelObservations(seriesId, addDays(asOf, -lookbackDays), asOf);
}

/** PSA 10 rows with `asOf - lookbackDays <= date <= asOf`. */
export function slabSeriesAsOf(
  cardId: string,
  asOf: string,
  lookbackDays: number
): Promise<LabelObservation[]> {
  return optional(() => fetchSlabLabelObservations(cardId, addDays(asOf, -lookbackDays), asOf), []);
}

/** PSA 10 population recorded on or before `asOf`. */
export function populationAsOf(cardId: string, asOf: string): Promise<number | null> {
  return optional(() => fetchPopulationAsOf(cardId, asOf), null);
}

/**
 * Raw price rows strictly after `asOf`, up to `until`. Only the outcome reads
 * this, and only for a window the label policy says has closed.
 */
export function rawSeriesAfter(
  seriesId: string,
  asOf: string,
  until: string
): Promise<LabelObservation[]> {
  return fetchRawLabelObservations(seriesId, addDays(asOf, 1), until);
}

export interface CohortRow {
  cardId: string;
  seriesId: string;
  name: string | null;
  number: string | null;
  finish: string | null;
  day: string;
  price: number;
}

/**
 * The newest price of every other print in the same set, on one feed, filed
 * inside `[asOf - windowDays, asOf]`. One row per series, ordered by series id.
 */
export async function setCohortAsOf(
  print: journal.PrintRef,
  ref: SeriesRef,
  feed: string,
  asOf: string,
  windowDays: number
): Promise<CohortRow[]> {
  if (!ref.setId) return [];
  const from = addDays(asOf, -windowDays);
  const until = addDays(asOf, 1);
  const rows =
    print.game === 'onepiece'
      ? await optional(
          () =>
            dbAll<CohortRow & { marketPrice: number | null; inventoryPrice: number | null }>(
              `SELECT c.catalogId AS cardId, 'op:' || c.catalogId AS seriesId, c.cardName AS name,
                      c.cardImageId AS number, 'normal' AS finish, h.date AS day,
                      h.marketPrice, h.inventoryPrice
               FROM onepiece_catalog c
               JOIN onepiece_price_history h ON h.catalogId = c.catalogId
               WHERE c.setId = ? AND c.catalogId <> ? AND h.source = ?
                 AND h.date >= ? AND h.date < ?
               ORDER BY c.catalogId ASC, h.date ASC`,
              [ref.setId, print.cardId, feed, from, until]
            ),
          []
        )
      : await dbAll<CohortRow & { marketPrice: number | null; rawPrice: number | null }>(
          `SELECT m.cardId AS cardId, m.uniqueIdentifier AS seriesId, m.cardName AS name,
                  m.cardNumber AS number, m.variantKey AS finish, h.date AS day,
                  h.marketPrice, h.price AS rawPrice
           FROM card_mappings m
           JOIN price_history h ON h.uniqueIdentifier = m.uniqueIdentifier
           WHERE m.setId = ? AND m.cardId <> ? AND h.source = ?
             AND h.date >= ? AND h.date < ?
           ORDER BY m.uniqueIdentifier ASC, h.date ASC`,
          [ref.setId, print.cardId, feed, from, until]
        );
  const newest = new Map<string, CohortRow>();
  for (const row of rows) {
    const record = row as unknown as Record<string, number | null>;
    const price = record.marketPrice ?? record.rawPrice ?? record.inventoryPrice ?? null;
    if (typeof price !== 'number' || !(price > 0)) continue;
    newest.set(row.seriesId, {
      cardId: row.cardId,
      seriesId: row.seriesId,
      name: row.name,
      number: row.number,
      finish: row.finish,
      day: toIsoDate(row.day),
      price,
    });
  }
  return Array.from(newest.values()).sort((a, b) => (a.seriesId < b.seriesId ? -1 : 1));
}

const PREDICTION_HORIZONS = [7, 30, 90, 180, 365];

interface PredictionRow {
  prediction_date: string;
  created_at: string | null;
  model_version: string | null;
  current_price: number | null;
  low: number | null;
  mid: number | null;
  high: number | null;
  category: string | null;
  suggested_action: string | null;
}

/** The newest stored model prediction for the series dated on or before `asOf`. */
export async function storedPredictionAsOf(
  cardId: string,
  seriesId: string | null,
  asOf: string,
  horizonDays: number
): Promise<PredictionRow | null> {
  if (PREDICTION_HORIZONS.indexOf(horizonDays) < 0) return null;
  const column = `predicted_${horizonDays}d`;
  const until = addDays(asOf, 1);
  const rows = await optional(
    () =>
      dbAll<PredictionRow>(
        `SELECT p.prediction_date, r.created_at, p.model_version, p.current_price,
                p.${column}_low AS low, p.${column}_mid AS mid, p.${column}_high AS high,
                p.category, p.suggested_action
         FROM card_predictions p
         LEFT JOIN prediction_runs r ON r.id = p.run_id
         WHERE p.card_id = ? AND (p.unique_identifier = ? OR p.unique_identifier IS NULL)
           AND p.prediction_date < ? AND (r.created_at IS NULL OR r.created_at < ?)
         ORDER BY p.prediction_date DESC, p.id DESC LIMIT 1`,
        [cardId, seriesId, until, until]
      ),
    []
  );
  return rows[0] ?? null;
}

/** Frozen records for the print that describe a day on or before `asOf`, newest first. */
export async function frozenRefsAsOf(
  print: journal.PrintRef,
  asOf: string,
  limit = 5
): Promise<journal.FrozenRecordRef[]> {
  const rows = await optional(
    () =>
      dbAll<{ id: string; created_at: string; as_of_day: string; source: journal.FreezeSource }>(
        `SELECT id, created_at, as_of_day, source FROM replay_frozen_records
         WHERE game = ? AND card_id = ? AND as_of_day < ?
           AND (? IS NULL OR finish IS NULL OR finish = ?)
         ORDER BY created_at DESC, id ASC LIMIT ?`,
        [print.game, print.cardId, addDays(asOf, 1), print.finish, print.finish, limit]
      ),
    []
  );
  return rows.map((row) => ({
    kind: 'frozen_record',
    id: row.id,
    createdAt: row.created_at,
    asOfDay: row.as_of_day,
    source: row.source,
  }));
}
