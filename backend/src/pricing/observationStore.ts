import { pricing } from '@tcgtracker/shared';
import { getDb } from '../db/database';
import { allDbRows } from '../utils/dbAsync';
import {
  annotateDailyRows,
  rowEvidenceKey,
  type CompletedRun,
  type DailyRow,
} from './carryForward';
import { loadQuarantinedIdentifiers } from './mappingQuarantine';

/**
 * Reads the existing tables and turns their rows into observations for the
 * resolver. Read-only. Column and source mappings are documented in README.md.
 */

/** Days of history loaded per card. Covers the longest freshness window (sold guides, 120 days). */
export const OBSERVATION_HISTORY_DAYS = 120;

export interface FinishOption {
  /** Variant key as stored on the mapping ("holofoil", "1stEditionHolofoil"). */
  variantKey: string;
  edition: pricing.Edition;
  finish: string;
  label: string;
}

export interface CardObservations {
  card: pricing.LegacyCardContext;
  /** Finishes the catalog maps for this card, in a fixed order. */
  finishes: FinishOption[];
  observations: pricing.PriceObservation[];
}

interface MappingRow {
  cardId: string;
  uniqueIdentifier: string;
  variantKey: string | null;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string | null;
  language: string | null;
}

interface CatalogRow {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string | null;
  language: string | null;
  tcgplayerPrices: string | null;
  syncedAt: string | null;
}

interface HistoryRow extends DailyRow {
  productId: number | null;
  subTypeName: string | null;
}

type GradedRow = pricing.LegacyGradedRow;

const CHUNK = 200;

function chunked<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

const placeholders = (count: number): string => new Array(count).fill('?').join(',');

function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

/** Market days with a completed price update, from `sinceDay` on. */
export async function loadCompletedRuns(sinceDay: string): Promise<Map<string, CompletedRun>> {
  const rows = await allDbRows<{ id: number; runDate: string; completedAt: string | null }>(
    getDb(),
    `SELECT id, runDate, completedAt FROM sync_runs
     WHERE runType = 'price_update' AND status = 'completed' AND runDate >= ?
     ORDER BY id ASC`,
    [sinceDay]
  ).catch(() => []);
  const runs = new Map<string, CompletedRun>();
  // The first completed run for a day is when that day's figures became available.
  for (const row of rows) {
    if (!runs.has(row.runDate)) runs.set(row.runDate, { id: row.id, completedAt: row.completedAt });
  }
  return runs;
}

/** Names the data the observations came from: the latest completed ingestion run. */
export async function loadSnapshotId(): Promise<string | null> {
  const rows = await allDbRows<{ id: number; runDate: string | null }>(
    getDb(),
    `SELECT id, runDate FROM sync_runs WHERE status = 'completed' ORDER BY id DESC LIMIT 1`
  ).catch(() => []);
  return rows[0] ? `sync_runs:${rows[0].id}:${rows[0].runDate ?? ''}` : null;
}

const FINISH_ORDER = ['holofoil', 'normal', 'reverseholofoil'];

function finishRank(option: FinishOption): number {
  const index = FINISH_ORDER.indexOf(option.finish);
  return (option.edition === 'unlimited' ? 0 : 100) + (index < 0 ? FINISH_ORDER.length : index);
}

/**
 * Finishes in a fixed, price-independent order: unlimited before first
 * edition, holofoil before normal before reverse. The first one is the default
 * when a caller does not name a finish, so the default never depends on which
 * finish happens to be most expensive today.
 */
export function orderFinishes(variantKeys: readonly string[]): FinishOption[] {
  const byKey = new Map<string, FinishOption>();
  for (const variantKey of variantKeys) {
    const { edition, finish } = pricing.parseVariantKey(variantKey);
    const key = `${edition}|${finish}`;
    if (byKey.has(key)) continue;
    const editionPrefix = edition === 'unlimited' ? '' : `${pricing.editionLabel(edition)} `;
    byKey.set(key, {
      variantKey,
      edition,
      finish,
      label: `${editionPrefix}${pricing.finishLabel(finish)}`,
    });
  }
  return Array.from(byKey.values()).sort(
    (a, b) => finishRank(a) - finishRank(b) || (a.variantKey < b.variantKey ? -1 : 1)
  );
}

const isChannelLabel = (variantKey: string): boolean =>
  variantKey
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .startsWith('cardmarket');

/** Two rows that describe the same observation keep the first, in a fixed order. */
function uniqueById(observations: pricing.PriceObservation[]): pricing.PriceObservation[] {
  const seen = new Set<string>();
  const out: pricing.PriceObservation[] = [];
  for (const observation of observations) {
    if (seen.has(observation.id)) continue;
    seen.add(observation.id);
    out.push(observation);
  }
  return out;
}

function parsePrices(raw: string | null): Record<string, pricing.LegacyListingFields> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Observations for Pokémon catalog cards (English and Japanese), by card id.
 * Cards with no catalog row and no mapping are absent from the result.
 */
export async function loadPokemonObservations(
  cardIds: readonly string[],
  cutoffDay: string
): Promise<Map<string, CardObservations>> {
  const ids = Array.from(new Set(cardIds.filter(Boolean)));
  const out = new Map<string, CardObservations>();
  if (ids.length === 0) return out;
  const db = getDb();
  const sinceDay = shiftDay(cutoffDay, -OBSERVATION_HISTORY_DAYS);

  const catalog = new Map<string, CatalogRow>();
  const mappings = new Map<string, MappingRow[]>();
  const graded = new Map<string, GradedRow[]>();
  for (const batch of chunked(ids)) {
    const marks = placeholders(batch.length);
    const [catalogRows, mappingRows, gradedRows] = await Promise.all([
      allDbRows<CatalogRow>(
        db,
        `SELECT cardId, cardName, setId, setName, cardNumber, language, tcgplayerPrices, syncedAt
         FROM catalog_cards WHERE cardId IN (${marks})`,
        batch
      ),
      allDbRows<MappingRow>(
        db,
        `SELECT cardId, uniqueIdentifier, variantKey, cardName, setId, setName, cardNumber, language
         FROM card_mappings WHERE cardId IN (${marks})
         ORDER BY uniqueIdentifier ASC`,
        batch
      ),
      allDbRows<GradedRow>(
        db,
        `SELECT cardId, variantKey, grader, grade, price, soldListings, fetchedAt, productId,
                verified, sourceUrl, lastSoldDate, lastSoldPrice, listedLow, listedAvg,
                listedCount, listedFetchedAt
         FROM graded_prices WHERE cardId IN (${marks})
         ORDER BY variantKey ASC, grader ASC, grade ASC`,
        batch
      ),
    ]);
    for (const row of catalogRows) catalog.set(row.cardId, row);
    for (const row of mappingRows) {
      const list = mappings.get(row.cardId);
      if (list) list.push(row);
      else mappings.set(row.cardId, [row]);
    }
    for (const row of gradedRows) {
      const list = graded.get(row.cardId);
      if (list) list.push(row);
      else graded.set(row.cardId, [row]);
    }
  }

  const identifiers: string[] = [];
  mappings.forEach((rows) => rows.forEach((row) => identifiers.push(row.uniqueIdentifier)));
  const history: HistoryRow[] = [];
  for (const batch of chunked(identifiers)) {
    const rows = await allDbRows<HistoryRow>(
      db,
      `SELECT uniqueIdentifier, date, source, productId, price, marketPrice, lowPrice, highPrice,
              subTypeName
       FROM price_history
       WHERE uniqueIdentifier IN (${placeholders(batch.length)}) AND date >= ? AND date <= ?`,
      [...batch, sinceDay, cutoffDay]
    );
    for (const row of rows) history.push({ ...row, date: row.date.slice(0, 10) });
  }
  const [runs, quarantined] = await Promise.all([
    loadCompletedRuns(sinceDay),
    loadQuarantinedIdentifiers(identifiers),
  ]);
  const evidence = annotateDailyRows(history, runs);
  const historyByIdentifier = new Map<string, HistoryRow[]>();
  for (const row of history) {
    const list = historyByIdentifier.get(row.uniqueIdentifier);
    if (list) list.push(row);
    else historyByIdentifier.set(row.uniqueIdentifier, [row]);
  }

  for (const cardId of ids) {
    const catalogRow = catalog.get(cardId);
    const cardMappings = mappings.get(cardId) ?? [];
    const lead = cardMappings[0];
    if (!catalogRow && !lead) continue;
    const card: pricing.LegacyCardContext = {
      game: 'pokemon',
      language: (catalogRow?.language ?? lead?.language ?? 'en').toLowerCase(),
      setId: catalogRow?.setId ?? lead.setId,
      setName: catalogRow?.setName ?? lead?.setName ?? null,
      catalogId: cardId,
      name: catalogRow?.cardName ?? lead?.cardName ?? null,
      number: catalogRow?.cardNumber ?? lead?.cardNumber ?? null,
    };

    const observations: pricing.PriceObservation[] = [];
    const variantKeys: string[] = [];
    const finishKey = (variantKey: string): string => {
      const parsed = pricing.parseVariantKey(variantKey);
      return `${parsed.edition}|${parsed.finish}`;
    };
    const realFinishes = new Set(
      cardMappings
        .map((mapping) => mapping.variantKey || 'normal')
        .filter((variantKey) => !isChannelLabel(variantKey))
        .map(finishKey)
    );
    for (const mapping of cardMappings) {
      const variantKey = mapping.variantKey || 'normal';
      variantKeys.push(variantKey);
      // A mapping keyed by a marketplace channel ("cardmarket") is the older
      // identifier scheme. Once the same finish has a mapping under its real
      // key, the channel-keyed series is frozen and must not price anything.
      const superseded = isChannelLabel(variantKey) && realFinishes.has(finishKey(variantKey));
      for (const row of historyByIdentifier.get(mapping.uniqueIdentifier) ?? []) {
        const rowEvidence = evidence.get(rowEvidenceKey(row));
        observations.push(
          ...pricing.observationsFromPriceHistoryRow(row, card, {
            variantKey,
            carriedForward: rowEvidence?.carriedForward,
            observedDay: rowEvidence?.observedDay,
            valueSinceDay: rowEvidence?.valueSinceDay,
            ingestionRun: rowEvidence?.ingestionRun,
            firstAvailableAt: rowEvidence?.firstAvailableAt,
            quarantined: superseded || quarantined.has(mapping.uniqueIdentifier),
          })
        );
      }
    }
    const prices = parsePrices(catalogRow?.tcgplayerPrices ?? null);
    if (prices) {
      variantKeys.push(...Object.keys(prices));
      observations.push(
        ...pricing.observationsFromCatalogPrices(prices, card, catalogRow?.syncedAt ?? null)
      );
    }
    for (const row of graded.get(cardId) ?? []) {
      observations.push(...pricing.observationsFromGradedRow(row, card));
    }
    out.set(cardId, {
      card,
      finishes: orderFinishes(variantKeys),
      observations: uniqueById(observations),
    });
  }
  return out;
}

interface OnePieceCatalogRow {
  catalogId: string;
  cardSetId: string;
  cardImageId: string;
  cardName: string;
  setId: string;
  setName: string;
}

/**
 * Observations for One Piece printings, by catalog id. The catalog id names
 * one printing (base, parallel, manga, reprint); printings that share a card
 * number never share observations.
 */
export async function loadOnePieceObservations(
  catalogIds: readonly string[],
  cutoffDay: string
): Promise<Map<string, CardObservations>> {
  const ids = Array.from(new Set(catalogIds.filter(Boolean)));
  const out = new Map<string, CardObservations>();
  if (ids.length === 0) return out;
  const db = getDb();
  const sinceDay = shiftDay(cutoffDay, -OBSERVATION_HISTORY_DAYS);

  for (const batch of chunked(ids)) {
    const marks = placeholders(batch.length);
    const [catalogRows, historyRows, gradedRows] = await Promise.all([
      allDbRows<OnePieceCatalogRow>(
        db,
        `SELECT catalogId, cardSetId, cardImageId, cardName, setId, setName
         FROM onepiece_catalog WHERE catalogId IN (${marks})`,
        batch
      ),
      allDbRows<pricing.LegacyOnePieceHistoryRow>(
        db,
        `SELECT catalogId, date, marketPrice, inventoryPrice, source
         FROM onepiece_price_history
         WHERE catalogId IN (${marks}) AND date >= ? AND date <= ?
         ORDER BY catalogId ASC, date ASC, source ASC`,
        [...batch, sinceDay, cutoffDay]
      ),
      allDbRows<GradedRow>(
        db,
        `SELECT cardId, variantKey, grader, grade, price, soldListings, fetchedAt, productId,
                verified, sourceUrl, lastSoldDate, lastSoldPrice, listedLow, listedAvg,
                listedCount, listedFetchedAt
         FROM graded_prices WHERE cardId IN (${marks})
         ORDER BY variantKey ASC, grader ASC, grade ASC`,
        batch
      ),
    ]);
    for (const row of catalogRows) {
      const parallel = /_([pr]\d+)$/i.exec(row.cardImageId);
      const card: pricing.LegacyCardContext = {
        game: 'onepiece',
        language: 'en',
        setId: row.setId,
        setName: row.setName,
        catalogId: row.catalogId,
        name: row.cardName,
        number: row.cardImageId,
        art: parallel ? parallel[1].toLowerCase() : null,
      };
      const observations: pricing.PriceObservation[] = [];
      for (const history of historyRows) {
        if (history.catalogId !== row.catalogId) continue;
        observations.push(
          ...pricing.observationsFromOnePieceHistoryRow(
            { ...history, date: history.date.slice(0, 10) },
            card
          )
        );
      }
      for (const gradedRow of gradedRows) {
        if (gradedRow.cardId !== row.catalogId) continue;
        // One Piece has a single finish; slab rows filed under other variant keys are the same print.
        observations.push(
          ...pricing.observationsFromGradedRow({ ...gradedRow, variantKey: 'normal' }, card)
        );
      }
      out.set(row.catalogId, {
        card,
        finishes: orderFinishes(['normal']),
        observations: uniqueById(observations),
      });
    }
  }
  return out;
}

/** One printing, as shown to a caller who has to choose between printings. */
export interface OnePiecePrintRef {
  catalogId: string;
  cardImageId: string;
  cardSetId: string;
  cardName: string;
  setId: string;
  setName: string;
}

export type OnePieceIdMatch =
  | { kind: 'print'; catalogId: string; matchedBy: 'catalog_id' | 'image_id' }
  | { kind: 'ambiguous'; candidates: OnePiecePrintRef[] };

/**
 * Settles which printing a One Piece id names. The catalog id is the only key
 * that is unique per printing; an image id (OP05-119, OP05-119_p1) can be
 * carried by several (a reprint in another set, a serial-numbered copy), so it
 * names a printing only when exactly one carries it. Otherwise every candidate
 * is returned, ordered by catalog id, and nothing is chosen: never by price.
 * Ids that match nothing are absent from the result.
 */
export async function matchOnePieceIds(
  ids: readonly string[]
): Promise<Map<string, OnePieceIdMatch>> {
  const wanted = Array.from(new Set(ids.filter(Boolean)));
  const out = new Map<string, OnePieceIdMatch>();
  if (wanted.length === 0) return out;
  const db = getDb();
  const byImage = new Map<string, OnePiecePrintRef[]>();
  for (const batch of chunked(wanted)) {
    const marks = placeholders(batch.length);
    const rows = await allDbRows<OnePiecePrintRef>(
      db,
      `SELECT catalogId, cardImageId, cardSetId, cardName, setId, setName
       FROM onepiece_catalog
       WHERE catalogId IN (${marks}) OR cardImageId IN (${marks})
       ORDER BY catalogId ASC`,
      [...batch, ...batch]
    );
    for (const row of rows) {
      if (batch.indexOf(row.catalogId) >= 0) {
        out.set(row.catalogId, {
          kind: 'print',
          catalogId: row.catalogId,
          matchedBy: 'catalog_id',
        });
      }
      const sharing = byImage.get(row.cardImageId) ?? [];
      if (!sharing.some((print) => print.catalogId === row.catalogId)) sharing.push(row);
      byImage.set(row.cardImageId, sharing);
    }
  }
  for (const id of wanted) {
    if (out.has(id)) continue;
    const prints = byImage.get(id);
    if (!prints || prints.length === 0) continue;
    out.set(
      id,
      prints.length === 1
        ? { kind: 'print', catalogId: prints[0].catalogId, matchedBy: 'image_id' }
        : { kind: 'ambiguous', candidates: prints }
    );
  }
  return out;
}
