/**
 * Data inventory: what the price, graded, population and prediction tables can
 * actually support, measured on a read-only database.
 *
 * Calendar coverage is exact (index-only scans grouped by date). Per-series
 * evidence (price changes, staleness, missing days, non-overlapping forward
 * windows, field gaps) is measured on a deterministic systematic sample of
 * series when a table has more series than the sample target; every such
 * figure is labelled with its stride. Output is aggregates only.
 */

import crypto from 'crypto';
import { ReadOnlyDb } from './db';
import {
  CohortTable,
  LIQUIDITY_PROXIES,
  PRICE_TIERS,
  computeSeriesStats,
  dayNumber,
  isoDate,
  liquidityProxy,
  priceTier,
  systematicSample,
  type CohortRow,
  type Observation,
} from './seriesStats';

export interface InventoryOptions {
  /** Most series to read per table for per-series statistics. 0 reads every series. */
  seriesSampleTarget: number;
  seed: number;
  log?: (message: string) => void;
}

export const DEFAULT_INVENTORY_OPTIONS: InventoryOptions = { seriesSampleTarget: 4000, seed: 1 };

export interface CalendarCoverage {
  key: string;
  rows: number;
  firstDate: string;
  lastDate: string;
  daysWithData: number;
  calendarDays: number;
  /** Calendar days between first and last date with no rows at all. */
  missingDays: number;
  longestGaps: Array<{ after: string; before: string; missingDays: number }>;
  monthly: Array<{ month: string; rows: number; days: number }>;
}

export type PointInTimeVerdict =
  | 'point_in_time'
  | 'observation_date_only'
  | 'rewritten_in_place'
  | 'current_snapshot_only'
  | 'empty';

export interface PointInTime {
  verdict: PointInTimeVerdict;
  /** Columns that say when the fact was true. */
  observationColumns: string[];
  /** Columns that say when the row reached this database. */
  ingestionColumns: string[];
  evidence: string[];
}

export interface PriceTableInventory {
  table: string;
  present: boolean;
  seriesKey: string;
  seriesUniverse: number;
  seriesSampled: number;
  sampleStride: number;
  calendar: CalendarCoverage[];
  /** Field gaps measured on the sampled rows. */
  fieldMissingness: Record<string, { rows: number; missing: number; share: number }>;
  cohorts: Record<string, CohortRow[]>;
  pointInTime: PointInTime;
}

export interface SimpleTableInventory {
  table: string;
  present: boolean;
  rows: number;
  facts: Record<string, string | number | null>;
  breakdown?: Array<Record<string, string | number | null>>;
  pointInTime: PointInTime;
}

export interface DataInventory {
  schemaVersion: 1;
  database: { file: string; sizeBytes: number; fingerprint: string };
  options: { seriesSampleTarget: number; seed: number };
  definitions: Record<string, string>;
  priceTables: PriceTableInventory[];
  otherTables: SimpleTableInventory[];
}

const DEFINITIONS: Record<string, string> = {
  observation: 'A row with a usable price (greater than zero) for one series on one date.',
  independentPriceChange:
    'An observation whose price differs, to the cent, from the previous observation of the same series.',
  nonStaleObservation:
    'An observation whose price changed, or first appeared, within the previous 7 days.',
  missingShare:
    "Share of calendar days between a series' first and last observation that have no observation.",
  resolvedWindow:
    'A decision observation whose forward label resolves under the shared forecast label policy (an outcome quote inside the horizon-relative window around the target day), counted greedily without overlap. The number of non-overlapping forward labels available.',
  movedWindow: 'A resolved window whose two prices differ.',
  dateBlocks:
    'Whole horizons that fit between the first and last date, an upper bound when the calendar has gaps. Cards move together, so the independent sample for a horizon lies between this number and the resolved windows.',
  liquidityProxy:
    'How often the mark changes. No table records sales volume, so this stands in for activity; it is not a count of sales.',
  priceTier: "Bucket of the series' median price.",
  sampling:
    'Per-series figures come from every stride-th series of the sorted id list (deterministic). Estimated totals multiply the sampled figure by the stride.',
};

type Log = (message: string) => void;

function share(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : 0;
}

/** Whole number with thousands separators, for sentences in the report. */
function n(value: unknown): string {
  return Number(value ?? 0).toLocaleString('en-US');
}

/** "12.3%" from a part and a whole, rounded to one decimal place. */
function pct(part: number, whole: number): string {
  return `${whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0}%`;
}

function calendarFromDates(rows: Array<{ k: string; date: string; n: number }>): {
  coverage: CalendarCoverage[];
  datesByKey: Map<string, string[]>;
} {
  const byKey = new Map<string, Array<{ day: number; n: number }>>();
  for (const r of rows) {
    const day = dayNumber(r.date);
    if (day == null) continue;
    const list = byKey.get(r.k) ?? [];
    list.push({ day, n: r.n });
    byKey.set(r.k, list);
  }
  const out: CalendarCoverage[] = [];
  const datesByKey = new Map<string, string[]>();
  for (const [key, unsorted] of byKey) {
    const merged = new Map<number, number>();
    for (const d of unsorted) merged.set(d.day, (merged.get(d.day) ?? 0) + d.n);
    const days = [...merged.entries()]
      .map(([day, n]) => ({ day, n }))
      .sort((a, b) => a.day - b.day);
    datesByKey.set(
      key,
      days.map((d) => isoDate(d.day))
    );
    const gaps: CalendarCoverage['longestGaps'] = [];
    const monthly = new Map<string, { rows: number; days: number }>();
    let total = 0;
    for (let i = 0; i < days.length; i++) {
      total += days[i].n;
      const month = isoDate(days[i].day).slice(0, 7);
      const m = monthly.get(month) ?? { rows: 0, days: 0 };
      m.rows += days[i].n;
      m.days += 1;
      monthly.set(month, m);
      if (i > 0 && days[i].day - days[i - 1].day > 1) {
        gaps.push({
          after: isoDate(days[i - 1].day),
          before: isoDate(days[i].day),
          missingDays: days[i].day - days[i - 1].day - 1,
        });
      }
    }
    const calendarDays = days[days.length - 1].day - days[0].day + 1;
    out.push({
      key,
      rows: total,
      firstDate: isoDate(days[0].day),
      lastDate: isoDate(days[days.length - 1].day),
      daysWithData: days.length,
      calendarDays,
      missingDays: calendarDays - days.length,
      longestGaps: gaps
        .sort((a, b) => b.missingDays - a.missingDays || a.after.localeCompare(b.after))
        .slice(0, 3),
      monthly: [...monthly.entries()]
        .map(([month, m]) => ({ month, ...m }))
        .sort((a, b) => a.month.localeCompare(b.month)),
    });
  }
  return { coverage: out.sort((a, b) => a.key.localeCompare(b.key)), datesByKey };
}

/** Distinct values of an indexed leading column without scanning every row. */
async function distinctIds(db: ReadOnlyDb, table: string, column: string): Promise<string[]> {
  const rows = await db.all<{ x: string | null }>(
    `WITH RECURSIVE t(x) AS (
       SELECT MIN("${column}") FROM "${table}"
       UNION ALL
       SELECT (SELECT MIN("${column}") FROM "${table}" WHERE "${column}" > t.x) FROM t WHERE t.x IS NOT NULL
     ) SELECT x FROM t WHERE x IS NOT NULL`
  );
  return rows.map((r) => String(r.x)).sort();
}

interface PriceTableSpec {
  table: string;
  idColumn: string;
  /** SQL for the rest of the series key (beyond the id), or null when the id is the series. */
  seriesKeySql: string | null;
  seriesKeyLabel: string;
  priceSql: string;
  /** SQL for the key calendar coverage is grouped by; must be answerable from an index. */
  calendarKeySql: string;
  /** Extra columns to count as missing when NULL, on sampled rows. */
  nullableColumns: string[];
  /** Extra per-row flags (0/1 SQL expressions) to report as shares on sampled rows. */
  flags: Record<string, string>;
}

interface SampledRow {
  id: string;
  sk: string | null;
  date: string;
  p: number | null;
  [column: string]: string | number | null;
}

interface SeriesLabeler {
  /** Dimension name → cohort key for one series. */
  (id: string, seriesKey: string | null): Record<string, string>;
}

const CHUNK = 200;

async function inventoryPriceTable(
  db: ReadOnlyDb,
  spec: PriceTableSpec,
  labeler: SeriesLabeler,
  dimensionOrder: Record<string, readonly string[] | undefined>,
  options: InventoryOptions,
  log: Log
): Promise<
  Omit<PriceTableInventory, 'pointInTime'> & {
    sampledExtras: Map<string, number>;
    datesByKey: Map<string, string[]>;
  }
> {
  const empty = {
    table: spec.table,
    seriesKey: spec.seriesKeyLabel,
    seriesUniverse: 0,
    seriesSampled: 0,
    sampleStride: 1,
    calendar: [],
    fieldMissingness: {},
    cohorts: {},
    sampledExtras: new Map<string, number>(),
    datesByKey: new Map<string, string[]>(),
  };
  if (!(await db.hasTable(spec.table))) return { ...empty, present: false };

  log(`${spec.table}: calendar coverage`);
  // Rows carrying a time of day collapse onto their calendar day.
  const { coverage: calendar, datesByKey } = calendarFromDates(
    await db.all<{ k: string; date: string; n: number }>(
      `SELECT ${spec.calendarKeySql} AS k, date, COUNT(*) AS n FROM "${spec.table}" GROUP BY 1, 2`
    )
  );

  log(`${spec.table}: series universe`);
  const universe = await distinctIds(db, spec.table, spec.idColumn);
  const { ids, stride } = systematicSample(universe, options.seriesSampleTarget, options.seed);
  log(`${spec.table}: reading ${ids.length} of ${universe.length} ids (stride ${stride})`);

  const extraColumns = [
    ...spec.nullableColumns.map((c) => `("${c}" IS NULL) AS "null_${c}"`),
    ...Object.entries(spec.flags).map(([name, sql]) => `(${sql}) AS "flag_${name}"`),
  ];
  const select =
    `SELECT "${spec.idColumn}" AS id, ${spec.seriesKeySql ?? 'NULL'} AS sk, date, ${spec.priceSql} AS p` +
    (extraColumns.length ? `, ${extraColumns.join(', ')}` : '') +
    ` FROM "${spec.table}" WHERE "${spec.idColumn}" IN `;

  const tables = new Map<string, CohortTable>();
  const counters = new Map<string, number>();
  const bump = (name: string, by = 1) => counters.set(name, (counters.get(name) ?? 0) + by);
  let sampledRows = 0;
  let seriesSampled = 0;

  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const series = new Map<string, { id: string; sk: string | null; byDay: Map<number, number> }>();
    await db.each<SampledRow>(`${select}(${chunk.map(() => '?').join(',')})`, chunk, (row) => {
      sampledRows += 1;
      for (const c of spec.nullableColumns) if (row[`null_${c}`]) bump(`null_${c}`);
      for (const name of Object.keys(spec.flags)) if (row[`flag_${name}`]) bump(`flag_${name}`);
      const day = dayNumber(String(row.date));
      const price = typeof row.p === 'number' ? row.p : null;
      if (day == null || price == null || !(price > 0)) {
        bump('unusablePrice');
        return;
      }
      const key = `${row.id}\u0000${row.sk ?? ''}`;
      let s = series.get(key);
      if (!s) {
        s = { id: String(row.id), sk: row.sk == null ? null : String(row.sk), byDay: new Map() };
        series.set(key, s);
      }
      s.byDay.set(day, Math.round(price * 100));
    });
    for (const s of series.values()) {
      const observations: Observation[] = [...s.byDay.entries()]
        .map(([day, cents]) => ({ day, cents }))
        .sort((a, b) => a.day - b.day);
      const stats = computeSeriesStats(observations);
      if (!stats) continue;
      seriesSampled += 1;
      const labels: Record<string, string> = {
        overall: 'all series',
        ...labeler(s.id, s.sk),
        priceTier: priceTier(stats.medianCents),
        liquidityProxy: liquidityProxy(stats),
      };
      for (const [dimension, key] of Object.entries(labels)) {
        let table = tables.get(dimension);
        if (!table) {
          table = new CohortTable();
          tables.set(dimension, table);
        }
        table.add(key, stats);
      }
    }
  }

  const fieldMissingness: PriceTableInventory['fieldMissingness'] = {
    usablePrice: {
      rows: sampledRows,
      missing: counters.get('unusablePrice') ?? 0,
      share: share(counters.get('unusablePrice') ?? 0, sampledRows),
    },
  };
  for (const c of spec.nullableColumns) {
    const missing = counters.get(`null_${c}`) ?? 0;
    fieldMissingness[c] = { rows: sampledRows, missing, share: share(missing, sampledRows) };
  }
  const sampledExtras = new Map<string, number>([['rows', sampledRows]]);
  for (const name of Object.keys(spec.flags)) {
    sampledExtras.set(name, counters.get(`flag_${name}`) ?? 0);
  }

  const cohorts: Record<string, CohortRow[]> = {};
  const order: Record<string, readonly string[] | undefined> = {
    priceTier: PRICE_TIERS,
    liquidityProxy: LIQUIDITY_PROXIES,
    ...dimensionOrder,
  };
  for (const [dimension, table] of tables)
    cohorts[dimension] = table.rows(stride, order[dimension]);

  return {
    table: spec.table,
    present: true,
    seriesKey: spec.seriesKeyLabel,
    seriesUniverse: universe.length,
    seriesSampled,
    sampleStride: stride,
    calendar,
    fieldMissingness,
    cohorts,
    sampledExtras,
    datesByKey,
  };
}

async function loadMap(
  db: ReadOnlyDb,
  table: string,
  keyColumn: string,
  valueSql: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!(await db.hasTable(table))) return map;
  await db.each<{ k: string; v: string | null }>(
    `SELECT "${keyColumn}" AS k, ${valueSql} AS v FROM "${table}"`,
    [],
    (row) => {
      if (row.k != null && !map.has(String(row.k))) map.set(String(row.k), String(row.v ?? ''));
    }
  );
  return map;
}

const LANGUAGE_LABEL: Record<string, string> = {
  en: 'Pokemon, English',
  ja: 'Pokemon, Japanese',
};

function languageLabel(code: string | undefined): string {
  if (code == null) return 'not in the card catalogue';
  return LANGUAGE_LABEL[code] ?? `Pokemon, ${code || 'language not recorded'}`;
}

async function timestampColumns(
  db: ReadOnlyDb,
  table: string,
  observation: string[],
  ingestion: string[]
): Promise<{ observationColumns: string[]; ingestionColumns: string[] }> {
  const columns = new Set(await db.columns(table));
  return {
    observationColumns: observation.filter((c) => columns.has(c)),
    ingestionColumns: ingestion.filter((c) => columns.has(c)),
  };
}

async function simpleTable(
  db: ReadOnlyDb,
  table: string,
  build: () => Promise<Omit<SimpleTableInventory, 'table' | 'present'>>
): Promise<SimpleTableInventory> {
  if (!(await db.hasTable(table))) {
    return {
      table,
      present: false,
      rows: 0,
      facts: {},
      pointInTime: {
        verdict: 'empty',
        observationColumns: [],
        ingestionColumns: [],
        evidence: ['Table is not present in this database.'],
      },
    };
  }
  return { table, present: true, ...(await build()) };
}

type Row = Record<string, string | number | null>;

async function predictionTables(
  db: ReadOnlyDb,
  names: { runs: string; predictions: string; results: string },
  horizons: number[]
): Promise<SimpleTableInventory[]> {
  const out: SimpleTableInventory[] = [];

  out.push(
    await simpleTable(db, names.predictions, async () => {
      const hasRuns = await db.hasTable(names.runs);
      const totals = (await db.get<Row>(
        `SELECT COUNT(*) AS predictions, COUNT(DISTINCT run_id) AS runsRetained,
                COUNT(DISTINCT card_id) AS cards, MIN(prediction_date) AS firstPredictionDate,
                MAX(prediction_date) AS lastPredictionDate,
                COUNT(DISTINCT prediction_date) AS predictionDates, MAX(id) AS highestId
         FROM "${names.predictions}"`
      )) as Row;
      const runs = hasRuns
        ? ((await db.get<Row>(
            `SELECT COUNT(*) AS runs, MIN(created_at) AS firstRunAt, MAX(created_at) AS lastRunAt,
                    MAX(id) AS highestRunId FROM "${names.runs}"`
          )) as Row)
        : null;
      const sameDay = hasRuns
        ? ((await db.get<Row>(
            `SELECT SUM(substr(r.created_at, 1, 10) = substr(p.prediction_date, 1, 10)) AS sameDay,
                    COUNT(*) AS n
             FROM "${names.predictions}" p JOIN "${names.runs}" r ON r.id = p.run_id`
          )) as Row)
        : null;
      const predictions = Number(totals.predictions ?? 0);
      const evidence = [
        `${n(predictions)} predictions across ${n(totals.runsRetained)} retained runs, dated ${totals.firstPredictionDate} to ${totals.lastPredictionDate}.`,
      ];
      if (runs && Number(runs.highestRunId ?? 0) > Number(runs.runs ?? 0)) {
        evidence.push(
          `Run ids reach ${n(runs.highestRunId)} but only ${n(runs.runs)} runs remain: earlier runs and their predictions were deleted, so they cannot be re-scored.`
        );
      }
      if (sameDay && Number(sameDay.n) > 0) {
        evidence.push(
          `${pct(Number(sameDay.sameDay ?? 0), Number(sameDay.n))} of predictions carry the same date as their run's creation time, so the prediction date is when it was made.`
        );
      }
      return {
        rows: predictions,
        facts: { ...totals, ...(runs ?? {}) },
        pointInTime: {
          verdict: predictions > 0 ? 'point_in_time' : 'empty',
          ...(await timestampColumns(db, names.predictions, ['prediction_date'], [])),
          ingestionColumns: hasRuns ? [`${names.runs}.created_at`] : [],
          evidence,
        },
      };
    })
  );

  out.push(
    await simpleTable(db, names.results, async () => {
      const columns = new Set(await db.columns(names.results));
      const usable = horizons.filter((h) => columns.has(`actual_${h}d_return`));
      const byStatus = await db.all<Row>(
        `SELECT status, COUNT(*) AS results FROM "${names.results}" GROUP BY status ORDER BY status`
      );
      const breakdown: Row[] = [];
      for (const h of usable) {
        const row = (await db.get<Row>(
          `SELECT COUNT(*) AS resolved, COUNT(DISTINCT p.card_id) AS cards,
                  COUNT(DISTINCT p.prediction_date) AS predictionDates,
                  MIN(p.prediction_date) AS firstPredictionDate,
                  MAX(p.prediction_date) AS lastPredictionDate
           FROM "${names.results}" r JOIN "${names.predictions}" p ON p.id = r.prediction_id
           WHERE r."actual_${h}d_return" IS NOT NULL`
        )) as Row;
        const first =
          row.firstPredictionDate == null ? null : dayNumber(String(row.firstPredictionDate));
        const last =
          row.lastPredictionDate == null ? null : dayNumber(String(row.lastPredictionDate));
        breakdown.push({
          horizonDays: h,
          ...row,
          // Daily predictions with an h-day label overlap; whole horizons between
          // the first and last prediction date bound the independent periods.
          nonOverlappingPeriods:
            first != null && last != null ? Math.floor((last - first) / h) + 1 : 0,
        });
      }
      const rows = byStatus.reduce((sum, r) => sum + Number(r.results ?? 0), 0);
      const facts: Row = { results: rows };
      for (const r of byStatus) facts[`status:${r.status ?? 'none'}`] = r.results;
      return {
        rows,
        facts,
        breakdown,
        pointInTime: {
          verdict: rows > 0 ? 'observation_date_only' : 'empty',
          observationColumns: [`${names.predictions}.prediction_date`],
          ingestionColumns: [],
          evidence: [
            'No column records when an outcome was resolved or which price row resolved it, so a result cannot be audited against the label policy after the fact.',
          ],
        },
      };
    })
  );
  return out;
}

export async function buildDataInventory(
  db: ReadOnlyDb,
  database: { file: string; sizeBytes: number },
  options: InventoryOptions = DEFAULT_INVENTORY_OPTIONS
): Promise<DataInventory> {
  const log: Log = options.log ?? (() => undefined);

  const languageByIdentifier = await loadMap(db, 'card_mappings', 'uniqueIdentifier', 'language');
  const languageByCard = await loadMap(db, 'catalog_cards', 'cardId', 'language');
  for (const [cardId, language] of await loadMap(db, 'card_mappings', 'cardId', 'language')) {
    if (!languageByCard.has(cardId)) languageByCard.set(cardId, language);
  }
  const onePieceIds = await loadMap(db, 'onepiece_catalog', 'catalogId', "'onepiece'");
  const gameOfCard = (cardId: string): string => {
    const language = languageByCard.get(cardId);
    if (language != null) return languageLabel(language);
    // One Piece ids are SET::CODE::Name; graded rows can carry a variant suffix the catalogue lacks.
    if (onePieceIds.has(cardId) || /^[A-Z]{1,4}-?\d*[A-Z]*::/.test(cardId)) return 'One Piece';
    return 'not in the card catalogue';
  };

  const priceTables: PriceTableInventory[] = [];

  // --- price_history -------------------------------------------------------
  {
    const t = await inventoryPriceTable(
      db,
      {
        table: 'price_history',
        idColumn: 'uniqueIdentifier',
        seriesKeySql: 'source',
        seriesKeyLabel: 'uniqueIdentifier + source',
        priceSql: 'COALESCE(marketPrice, price)',
        calendarKeySql: 'source',
        nullableColumns: ['marketPrice', 'lowPrice', 'highPrice', 'volume'],
        flags: {},
      },
      (id, source) => ({
        source: source ?? 'unknown',
        gameLanguage: languageLabel(languageByIdentifier.get(id)),
      }),
      {},
      options,
      log
    );
    const evidence: string[] = [
      'Rows carry the market date only; nothing records when a row was first written.',
    ];
    if (t.present && (await db.hasTable('sync_runs'))) {
      const runs = await db.all<{ runDate: string; lag: number }>(
        `SELECT runDate, MIN(CAST(julianday(substr(startedAt, 1, 10)) - julianday(runDate) AS INTEGER)) AS lag
         FROM sync_runs WHERE runType = 'price_update' AND status = 'completed' AND runDate IS NOT NULL
         GROUP BY runDate`
      );
      const lagByDate = new Map(runs.map((r) => [r.runDate, r.lag]));
      const dates = new Set<string>(t.datesByKey.get('tcgcsv') ?? []);
      let sameDay = 0;
      let late = 0;
      let none = 0;
      for (const d of dates) {
        const lag = lagByDate.get(d);
        if (lag == null) none += 1;
        else if (lag <= 1) sameDay += 1;
        else late += 1;
      }
      if (dates.size > 0) {
        evidence.push(
          `Of ${dates.size} tcgcsv market dates, ${sameDay} have a completed price sync started within a day of that date, ${late} were synced two or more days late, and ${none} have no sync run at all (loaded from the dated archive afterwards).`
        );
        evidence.push(
          'The archive files are dated snapshots, so a backfilled date still shows the mark as published that day; what is unknown is whether a row was later corrected.'
        );
      }
    }
    priceTables.push({
      ...stripExtras(t),
      pointInTime: {
        verdict: t.present ? 'observation_date_only' : 'empty',
        ...(t.present
          ? await timestampColumns(db, 'price_history', ['date'], ['createdAt', 'fetchedAt'])
          : { observationColumns: [], ingestionColumns: [] }),
        evidence,
      },
    });
  }

  // --- canonical_price_history --------------------------------------------
  {
    const t = await inventoryPriceTable(
      db,
      {
        table: 'canonical_price_history',
        idColumn: 'uniqueIdentifier',
        seriesKeySql: null,
        seriesKeyLabel: 'uniqueIdentifier (one chosen source per day)',
        priceSql: 'COALESCE(marketPrice, price)',
        calendarKeySql: "'all sources'",
        nullableColumns: ['marketPrice', 'lowPrice', 'highPrice', 'volume'],
        flags: {
          rewrittenLater: 'substr(updatedAt, 1, 10) > substr(date, 1, 10)',
          rewrittenOverThreeDaysLater:
            'julianday(substr(updatedAt, 1, 10)) - julianday(substr(date, 1, 10)) > 3',
          'source:tcgcsv': "source = 'tcgcsv'",
          'source:tcgdex': "source = 'tcgdex'",
          'source:catalog_fallback': "source = 'catalog_fallback'",
        },
      },
      (id) => ({ gameLanguage: languageLabel(languageByIdentifier.get(id)) }),
      {},
      options,
      log
    );
    const rows = t.sampledExtras.get('rows') ?? 0;
    const evidence = [
      'updatedAt is the time of the last rebuild of the row, not when the price was first known.',
    ];
    if (rows > 0) {
      evidence.push(
        `On ${n(rows)} sampled rows, ${pct(t.sampledExtras.get('rewrittenLater') ?? 0, rows)} were last written after their market date and ${pct(t.sampledExtras.get('rewrittenOverThreeDaysLater') ?? 0, rows)} more than three days after it: the series is rebuilt in place, so a past cutoff cannot be reconstructed from it.`
      );
      const sources = ['tcgcsv', 'tcgdex', 'catalog_fallback']
        .map((s) => `${s} ${pct(t.sampledExtras.get(`source:${s}`) ?? 0, rows)}`)
        .join(', ');
      evidence.push(`Chosen source on sampled rows: ${sources}.`);
    }
    priceTables.push({
      ...stripExtras(t),
      pointInTime: {
        verdict: t.present ? 'rewritten_in_place' : 'empty',
        ...(t.present
          ? await timestampColumns(db, 'canonical_price_history', ['date'], ['updatedAt'])
          : { observationColumns: [], ingestionColumns: [] }),
        evidence,
      },
    });
  }

  // --- onepiece_price_history ---------------------------------------------
  {
    const t = await inventoryPriceTable(
      db,
      {
        table: 'onepiece_price_history',
        idColumn: 'catalogId',
        seriesKeySql: 'source',
        seriesKeyLabel: 'catalogId + source',
        priceSql: 'marketPrice',
        calendarKeySql: 'source',
        nullableColumns: ['marketPrice', 'inventoryPrice'],
        flags: {},
      },
      (_id, source) => ({ source: source ?? 'unknown', gameLanguage: 'One Piece' }),
      {},
      options,
      log
    );
    const evidence = ['Rows carry the snapshot date only; there is no first-seen column.'];
    if (t.present && (await db.hasTable('sync_runs'))) {
      const sync = await db.get<Row>(
        `SELECT COUNT(*) AS runs, SUM(substr(startedAt, 1, 10) = runDate) AS sameDay
         FROM sync_runs WHERE runType = 'onepiece_sync' AND status = 'completed'`
      );
      if (sync && Number(sync.runs) > 0) {
        evidence.push(
          `${sync.sameDay} of ${sync.runs} completed One Piece syncs started on the date they are filed under, so the snapshot date is the day it was observed.`
        );
      }
    }
    priceTables.push({
      ...stripExtras(t),
      pointInTime: {
        verdict: t.present ? 'observation_date_only' : 'empty',
        ...(t.present
          ? await timestampColumns(
              db,
              'onepiece_price_history',
              ['date'],
              ['createdAt', 'syncedAt']
            )
          : { observationColumns: [], ingestionColumns: [] }),
        evidence,
      },
    });
  }

  // --- graded_price_history -----------------------------------------------
  {
    const t = await inventoryPriceTable(
      db,
      {
        table: 'graded_price_history',
        idColumn: 'cardId',
        seriesKeySql: "variantKey || '|' || grader || ' ' || grade",
        seriesKeyLabel: 'cardId + variantKey + grader + grade',
        priceSql: 'price',
        calendarKeySql: "grader || ' ' || grade",
        nullableColumns: ['price', 'listedCount'],
        flags: {
          verified: 'verified = 1',
          hasSoldListings: 'soldListings > 0',
          unpriced: 'price IS NULL OR price <= 0',
        },
      },
      (id, key) => ({
        grade: key ? key.slice(key.indexOf('|') + 1) : 'unknown',
        gameLanguage: gameOfCard(id),
      }),
      {},
      options,
      log
    );
    const evidence = ['Rows carry the guide date only; there is no first-seen column.'];
    if (t.present) {
      const rows = t.sampledExtras.get('rows') ?? 0;
      if (rows > 0) {
        evidence.push(
          `On ${n(rows)} sampled rows, ${pct(t.sampledExtras.get('unpriced') ?? 0, rows)} have no price, ${pct(t.sampledExtras.get('hasSoldListings') ?? 0, rows)} record at least one sold listing and ${pct(t.sampledExtras.get('verified') ?? 0, rows)} are marked verified.`
        );
      }
      const firstFetch = (await db.hasTable('graded_prices'))
        ? await db.get<{ first: string | null }>(
            `SELECT MIN(fetchedAt) AS first FROM graded_prices`
          )
        : null;
      const firstFetchDay = firstFetch?.first ? String(firstFetch.first).slice(0, 10) : null;
      if (firstFetchDay) {
        let before = 0;
        let total = 0;
        for (const c of t.calendar) {
          total += c.rows;
          for (const m of c.monthly) if (m.month < firstFetchDay.slice(0, 7)) before += m.rows;
        }
        evidence.push(
          `${n(before)} of ${n(total)} rows are dated in months before the first graded fetch on ${firstFetchDay}: that older history was back-filled from the provider's chart, so it is the provider's later view of those dates. Rows from ${firstFetchDay} on were written as daily snapshots.`
        );
      }
    }
    priceTables.push({
      ...stripExtras(t),
      pointInTime: {
        verdict: t.present ? 'observation_date_only' : 'empty',
        ...(t.present
          ? await timestampColumns(db, 'graded_price_history', ['date'], ['fetchedAt', 'createdAt'])
          : { observationColumns: [], ingestionColumns: [] }),
        evidence,
      },
    });
  }

  // --- other tables --------------------------------------------------------
  const otherTables: SimpleTableInventory[] = [];
  log('snapshot and prediction tables');

  otherTables.push(
    await simpleTable(db, 'graded_prices', async () => {
      const breakdown = await db.all<Row>(
        `SELECT grader || ' ' || grade AS grade, COUNT(*) AS rows, SUM(verified = 1) AS verified,
                SUM(price > 0) AS priced, SUM(soldListings > 0) AS withSoldListings,
                SUM(listedCount IS NOT NULL) AS withListingCount,
                SUM(lastSoldDate IS NOT NULL) AS withLastSoldDate
         FROM graded_prices GROUP BY 1 ORDER BY 2 DESC, 1`
      );
      const totals = (await db.get<Row>(
        `SELECT COUNT(*) AS rows, COUNT(DISTINCT cardId) AS cards, MIN(fetchedAt) AS firstFetchedAt,
                MAX(fetchedAt) AS lastFetchedAt FROM graded_prices`
      )) as Row;
      return {
        rows: Number(totals.rows ?? 0),
        facts: totals,
        breakdown,
        pointInTime: {
          verdict: Number(totals.rows ?? 0) > 0 ? 'current_snapshot_only' : 'empty',
          ...(await timestampColumns(
            db,
            'graded_prices',
            ['lastSoldDate'],
            ['fetchedAt', 'listedFetchedAt']
          )),
          evidence: [
            'One row per card, variant and grade, overwritten on every refresh: fetchedAt says how old the current value is, and earlier values survive only in graded_price_history.',
          ],
        },
      };
    })
  );

  otherTables.push(
    await simpleTable(db, 'population_history', async () => {
      const totals = (await db.get<Row>(
        `SELECT COUNT(*) AS rows, COUNT(DISTINCT cardId) AS cards, COUNT(DISTINCT date) AS dates,
                MIN(date) AS firstDate, MAX(date) AS lastDate, SUM(verified = 1) AS verified,
                SUM(psa10 IS NULL) AS missingPsa10, SUM(psaTotal IS NULL) AS missingPsaTotal,
                SUM(cgcTotal IS NULL) AS missingCgcTotal
         FROM population_history`
      )) as Row;
      const perCard = await db.all<{ n: number; cards: number }>(
        `SELECT n, COUNT(*) AS cards FROM (SELECT COUNT(*) AS n FROM population_history GROUP BY cardId) GROUP BY n ORDER BY n`
      );
      const cards = perCard.reduce((s, r) => s + r.cards, 0);
      let seen = 0;
      let medianSnapshots = 0;
      for (const r of perCard) {
        seen += r.cards;
        if (seen * 2 >= cards) {
          medianSnapshots = r.n;
          break;
        }
      }
      const changes = (await db.get<Row>(
        `SELECT COUNT(*) AS pairs, SUM(psa10 IS NOT prev) AS psa10Changes,
                COUNT(DISTINCT CASE WHEN psa10 IS NOT prev THEN cardId END) AS cardsWithChange
         FROM (SELECT cardId, psa10, LAG(psa10) OVER (PARTITION BY cardId ORDER BY date) AS prev,
                      LAG(date) OVER (PARTITION BY cardId ORDER BY date) AS prevDate
               FROM population_history)
         WHERE prevDate IS NOT NULL`
      )) as Row;
      return {
        rows: Number(totals.rows ?? 0),
        facts: {
          ...totals,
          medianSnapshotsPerCard: medianSnapshots,
          cardsWithTwoOrMoreSnapshots: perCard
            .filter((r) => r.n >= 2)
            .reduce((s, r) => s + r.cards, 0),
          consecutiveSnapshotPairs: changes.pairs,
          psa10Changes: changes.psa10Changes,
          cardsWithAnyPsa10Change: changes.cardsWithChange,
        },
        pointInTime: {
          verdict: Number(totals.rows ?? 0) > 0 ? 'observation_date_only' : 'empty',
          ...(await timestampColumns(
            db,
            'population_history',
            ['date'],
            ['fetchedAt', 'createdAt']
          )),
          evidence: [
            'One row per card per day a population report was fetched; the date is the fetch day, so each row is the count as seen that day. No row exists for days without a fetch.',
          ],
        },
      };
    })
  );

  otherTables.push(
    ...(await predictionTables(
      db,
      { runs: 'prediction_runs', predictions: 'card_predictions', results: 'prediction_results' },
      [7, 30, 90, 180, 365]
    )),
    ...(await predictionTables(
      db,
      {
        runs: 'slab_prediction_runs',
        predictions: 'slab_predictions',
        results: 'slab_prediction_results',
      },
      [7, 30, 90, 180, 365]
    ))
  );

  for (const table of ['backtest_runs', 'slab_backtest_runs']) {
    otherTables.push(
      await simpleTable(db, table, async () => {
        const breakdown = await db.all<Row>(
          `SELECT window_days AS windowDays, COUNT(*) AS runs, MIN(backtest_date) AS firstBacktestDate,
                  MAX(backtest_date) AS lastBacktestDate, MIN(created_at) AS firstCreatedAt,
                  MAX(created_at) AS lastCreatedAt, ROUND(AVG(cards_tested), 1) AS meanCardsTested,
                  SUM(rank_ic IS NOT NULL) AS runsWithRankIc
           FROM "${table}" GROUP BY window_days ORDER BY window_days`
        );
        const rows = breakdown.reduce((s, r) => s + Number(r.runs ?? 0), 0);
        return {
          rows,
          facts: { runs: rows },
          breakdown,
          pointInTime: {
            verdict: rows > 0 ? 'point_in_time' : 'empty',
            ...(await timestampColumns(db, table, ['backtest_date'], ['created_at'])),
            evidence: [
              rows > 0
                ? 'Each row is a summary written when the backtest ran. It records the as-of date and aggregate scores, not the per-card inputs, so a run can be compared but not recomputed.'
                : 'No backtest summaries are stored.',
            ],
          },
        };
      })
    );
  }

  otherTables.push(
    await simpleTable(db, 'calibration_samples', async () => {
      const breakdown = await db.all<Row>(
        `SELECT horizon AS horizonDays, source, COUNT(*) AS samples,
                COUNT(DISTINCT card_id) AS cards, COUNT(DISTINCT prediction_date) AS predictionDates,
                MIN(prediction_date) AS firstPredictionDate, MAX(prediction_date) AS lastPredictionDate,
                MIN(created_at) AS firstCreatedAt, MAX(created_at) AS lastCreatedAt,
                SUM(julianday(substr(created_at, 1, 10)) - julianday(prediction_date) < horizon) AS createdBeforeLabelMatured
         FROM calibration_samples GROUP BY horizon, source ORDER BY horizon, source`
      );
      const rows = breakdown.reduce((s, r) => s + Number(r.samples ?? 0), 0);
      const early = breakdown.reduce((s, r) => s + Number(r.createdBeforeLabelMatured ?? 0), 0);
      return {
        rows,
        facts: { samples: rows, createdBeforeLabelMatured: early },
        breakdown,
        pointInTime: {
          verdict: rows > 0 ? 'point_in_time' : 'empty',
          ...(await timestampColumns(
            db,
            'calibration_samples',
            ['prediction_date'],
            ['created_at']
          )),
          evidence: [
            `${n(early)} of ${n(rows)} samples were written fewer days after their prediction date than their horizon, which would mean an outcome was recorded before it could have matured.`,
            'created_at shows when each outcome entered the calibration set, so a training cutoff can be enforced on it.',
          ],
        },
      };
    })
  );

  otherTables.push(
    await simpleTable(db, 'calibration_model', async () => {
      const breakdown = await db.all<Row>(
        `SELECT horizon AS horizonDays, sample_count AS sampleCount, built_at AS builtAt FROM calibration_model ORDER BY horizon`
      );
      return {
        rows: breakdown.length,
        facts: { models: breakdown.length },
        breakdown,
        pointInTime: {
          verdict: breakdown.length > 0 ? 'current_snapshot_only' : 'empty',
          ...(await timestampColumns(db, 'calibration_model', [], ['built_at'])),
          evidence: [
            'One row per horizon, replaced on every rebuild. Earlier models and the label cutoff they were trained to are not kept, so a past prediction cannot be re-calibrated with the model it used.',
          ],
        },
      };
    })
  );

  otherTables.push(
    await simpleTable(db, 'external_market_signals', async () => {
      const breakdown = await db.all<Row>(
        `SELECT source_type AS sourceType, COUNT(*) AS signals, SUM(card_id IS NOT NULL) AS linkedToCard,
                COUNT(DISTINCT substr(created_at, 1, 10)) AS createdDays,
                MIN(created_at) AS firstCreatedAt, MAX(created_at) AS lastCreatedAt,
                MIN(expires_at) AS firstExpiresAt, MAX(expires_at) AS lastExpiresAt
         FROM external_market_signals GROUP BY source_type ORDER BY source_type`
      );
      const rows = breakdown.reduce((s, r) => s + Number(r.signals ?? 0), 0);
      const days = breakdown.reduce((s, r) => Math.max(s, Number(r.createdDays ?? 0)), 0);
      return {
        rows,
        facts: { signals: rows, mostCreatedDaysForOneSource: days },
        breakdown,
        pointInTime: {
          verdict: rows > 0 ? 'current_snapshot_only' : 'empty',
          ...(await timestampColumns(
            db,
            'external_market_signals',
            [],
            ['created_at', 'expires_at']
          )),
          evidence: [
            rows > 0
              ? `Rows carry created_at, but only ${days} creation day(s) are present: expired signals are deleted, so there is no history of what was known on a past date.`
              : 'No signals are stored.',
          ],
        },
      };
    })
  );

  otherTables.push(
    await simpleTable(db, 'buy_thesis_backtests', async () => {
      const totals = (await db.get<Row>(
        `SELECT COUNT(*) AS rows, COUNT(DISTINCT card_id) AS cards, MIN(created_at) AS firstCreatedAt,
                MAX(created_at) AS lastCreatedAt FROM buy_thesis_backtests`
      )) as Row;
      const rows = Number(totals.rows ?? 0);
      return {
        rows,
        facts: totals,
        pointInTime: {
          verdict: rows > 0 ? 'point_in_time' : 'empty',
          ...(await timestampColumns(db, 'buy_thesis_backtests', [], ['created_at'])),
          evidence: [
            rows > 0
              ? 'Each row is a per-card backtest summary written when it ran.'
              : 'No buy-thesis backtests have been stored.',
          ],
        },
      };
    })
  );

  const fingerprintInput = JSON.stringify({
    sizeBytes: database.sizeBytes,
    priceTables: priceTables.map((t) => [
      t.table,
      t.seriesUniverse,
      t.calendar.map((c) => [c.key, c.rows, c.firstDate, c.lastDate]),
    ]),
    otherTables: otherTables.map((t) => [t.table, t.rows]),
  });

  return {
    schemaVersion: 1,
    database: {
      file: database.file,
      sizeBytes: database.sizeBytes,
      fingerprint: crypto.createHash('sha256').update(fingerprintInput).digest('hex').slice(0, 16),
    },
    options: { seriesSampleTarget: options.seriesSampleTarget, seed: options.seed },
    definitions: DEFINITIONS,
    priceTables,
    otherTables,
  };
}

function stripExtras<
  T extends { sampledExtras: Map<string, number>; datesByKey: Map<string, string[]> },
>(t: T): Omit<T, 'sampledExtras' | 'datesByKey'> {
  const { sampledExtras: _extras, datesByKey: _dates, ...rest } = t;
  void _extras;
  void _dates;
  return rest;
}
