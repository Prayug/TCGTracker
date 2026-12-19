/**
 * Precomputed mover summaries.
 *
 * A request never computes the market. It reads the last complete summary for
 * (game, basis, window) from memory or the `market_summaries` table and, when
 * that summary is due for a check, starts one background job while the
 * previous complete version keeps being served. The data version is a hash of
 * the exact endpoint rows, so a corrected same-day import replaces the summary
 * even though no date changed.
 *
 * A check is graded so an unchanged market costs almost nothing:
 *  1. every 10 minutes, the table signature (newest days, their row counts,
 *     highest row id) from indexes alone;
 *  2. every 30 minutes, the endpoint days re-read and compared with the stored
 *     digests, which catches a correction written in place;
 *  3. a full rebuild when either differs, after an explicit notification, and
 *     at least every 6 hours.
 *
 * Day selection per feed uses a deterministic sample read by primary key
 * (which days are complete, which are copies); the endpoints themselves are
 * read in full, one indexed day at a time.
 */

import crypto from 'crypto';
import { performance } from 'perf_hooks';
import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import { fillMissingMoverImages } from './moneyFlowImages';
import {
  findMoverFeed,
  type FeedCatalogInfo,
  type FeedMeta,
  type FeedPathRow,
  type FeedRow,
  type MoverBasis,
  type MoverFeed,
  type MoverGame,
  type MoverPriceKind,
} from './moverFeeds';
import {
  draftMoverSelection,
  finishMoverSelection,
  outcomeFromCounts,
  pathKey,
  type BaselineObservation,
  type ComparedSeries,
  type CurrentObservation,
  type MoverOutcome,
  type MoverSelectionCounts,
  type PathPoint,
  type SourceIneligibility,
  type SourceWindowRows,
} from './moverSelection';
import {
  calendarDaysBetween,
  chooseWindowSnapshots,
  classifySnapshotDays,
  windowToleranceForPeriod,
  type IndependentObservation,
  type SnapshotDayVerdict,
  type WindowSnapshotChoice,
} from './topMoversQuality';

export const MOVER_ALGO_VERSION = 'movers-1';

/**
 * Series sampled per feed to classify its days. Feeds smaller than this are
 * read whole. At 1,500 a genuine refresh that changes 0.5% of prints is told
 * from a copied day (no changes) 99 times in 100.
 */
const SAMPLE_SIZE = 1500;
const SAMPLE_CHUNK = 400;
/** Recent days considered when picking the fullest day to draw the sample from. */
const REFERENCE_LOOKBACK_DATES = 21;
/** How far back the latest genuine snapshot is searched for before a feed is called empty. */
const AS_OF_SEARCH_DAYS = 45;
/** Series looked up by key on the other band days when the closest baseline day lacks them. */
const MAX_FALLBACK_SERIES = 20000;
/** Movers kept per direction in a stored summary. */
const STORED_PER_SIDE = 400;
const STORED_BY_DOLLARS_PER_SIDE = 150;
/** A stored summary is trusted this long before a background recheck. */
export const MOVER_CHECK_TTL_MS = 10 * 60 * 1000;
/** With an unchanged table signature, the endpoint days are re-read this often. */
export const MOVER_ENDPOINT_CHECK_MS = 30 * 60 * 1000;
/** A stored summary is rebuilt from the price history at least this often. */
export const MOVER_DEEP_CHECK_MS = 6 * 60 * 60 * 1000;
/** A first-ever request waits this long for the computation before answering "computing". */
const FIRST_WAIT_MS = 600;
/** Share of today's prints left unranked (feed problems only) at which coverage is called partial. */
const PARTIAL_SHARE = 0.1;
/** After a failed recheck the previous summary is kept and the next attempt waits this long. */
const REFRESH_RETRY_MS = 60 * 1000;

export type MoverSourceReason =
  /** Its recent rows repeat an earlier day. */
  | 'carried_forward'
  /** Its latest load is partial. */
  | 'incomplete'
  /** Its recent rows report prices on a different basis than its earlier days. */
  | 'basis_break'
  /** It trails the freshest feed by more than the window allows. */
  | 'lagging'
  /** It has no genuine snapshot inside the window band. */
  | 'no_baseline'
  /** It has no recent rows at all. */
  | 'no_snapshot';

export interface MoverSourceSnapshot {
  source: string;
  label: string;
  role: 'used' | 'excluded';
  reason: MoverSourceReason | null;
  asOfDate: string | null;
  baselineDate: string | null;
  elapsedDays: number | null;
  /** Latest day with any rows from this feed, usable or not. */
  latestSeenDate: string | null;
  /** Days after the as-of that only repeat an earlier day. */
  carriedForwardDays: number;
  /** Days after the as-of that are partial loads. */
  incompleteDays: number;
  newestIncompleteCoverage: number | null;
  /** Genuine, complete days after the as-of that this window cannot compare yet. */
  uncomparableDays: number;
  /** First day after the as-of on a different price basis. */
  basisBreakDate: string | null;
  /** Share of the reference sample priced on the as-of day. */
  coverage: number | null;
  /** Exact rows this feed has on its as-of day. */
  rowCount: number | null;
  /** Closest genuine snapshot before the window band, when no baseline fits. */
  nearestEarlierDate: string | null;
}

export interface MoverEntry {
  productName: string;
  currentPrice: number;
  previousPrice: number;
  changePercent: number;
  uniqueIdentifier: string | null;
  subTypeName: string | null;
  groupName: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  cardId: string | null;
  setId: string | null;
  setName: string | null;
  cardNumber: string | null;
  rarity: string | null;
  tcgplayerProductId: string | null;
  tcgplayerPrices: string | null;
  productId: number;
  /** Feed both endpoints came from. */
  source: string;
  asOfDate: string;
  baselineDate: string;
  /** Calendar days actually between the two quotes. */
  elapsedDays: number;
  priceKind: MoverPriceKind;
  /** Second feed that confirmed a sudden move, when one did. */
  confirmedBy: string | null;
  grader?: 'PSA';
  grade?: '10';
}

export type MoverCoverage = 'complete' | 'partial' | 'none';

export interface MoversSummary {
  algoVersion: string;
  game: MoverGame;
  basis: MoverBasis;
  days: number;
  dataVersion: string;
  computedAt: string;
  computeMs: number;
  asOfDate: string | null;
  baselineDate: string | null;
  elapsedDays: number | null;
  outcome: MoverOutcome;
  coverage: MoverCoverage;
  snapshots: MoverSourceSnapshot[];
  counts: MoverSelectionCounts;
  floor: { minPrice: number; minAbsDollar: number };
  movers: MoverEntry[];
  /** When the price history was last read in full and gave this same version. */
  rebuiltAt?: string;
  /** Table signature read just before the computation. */
  changeToken?: string;
  /** Digest of each endpoint day per feed (`source@date`), behind the data version. */
  fingerprints?: Array<[string, string]>;
}

/** A compared series kept for cohort statistics (market overview). */
export interface MoverMember {
  key: string;
  cardId: string | null;
  currentPrice: number;
  previousPrice: number;
  changePercent: number;
  info: FeedCatalogInfo | null;
  meta: FeedMeta;
}

export type MoverStatus =
  | 'healthy'
  | 'partial'
  | 'stale'
  | 'real_zero'
  | 'no_qualifying'
  | 'no_baseline'
  | 'no_data'
  | 'unsupported'
  | 'computing';

export interface MoverMarketStatus {
  status: MoverStatus;
  outcome: MoverOutcome | 'unsupported' | 'computing';
  freshness: {
    state: 'current' | 'stale' | 'unknown';
    asOfDate: string | null;
    /** Calendar days between the as-of and today's market day. */
    ageDays: number | null;
    staleAfterDays: number | null;
    marketDay: string;
  };
  coverage: MoverCoverage;
  window: {
    requestedDays: number;
    minElapsedDays: number;
    maxElapsedDays: number;
    baselineDate: string | null;
    elapsedDays: number | null;
  };
  snapshots: MoverSourceSnapshot[];
  counts: MoverSelectionCounts | null;
  floor: {
    minPrice: number | null;
    minAbsDollar: number | null;
    /** Series left out because an endpoint was under the price floor. */
    belowPriceFloor: number | null;
    /** Compared series that moved by less than the dollar floor. */
    belowMoveFloor: number | null;
    requestedMinPrice: number | null;
    /** Qualified movers hidden by a display floor above the server floor. */
    hiddenByRequestedFloor: number;
  };
  dataVersion: string | null;
  computedAt: string | null;
  computeMs: number | null;
  refresh: { inProgress: boolean; retryAfterMs: number | null };
}

export interface MoversResponse {
  date: string | null;
  days: number;
  gainers: MoverEntry[];
  losers: MoverEntry[];
  game: MoverGame | string;
  basis: {
    cohort: 'raw' | 'graded';
    priceKind: MoverPriceKind | null;
    label: string;
    grader: 'PSA' | null;
    grade: '10' | null;
  };
  grader?: 'PSA';
  grade?: '10';
  market: MoverMarketStatus;
}

export interface MoverDeps {
  now: () => Date;
  /** How long a first-ever request may wait for the computation. */
  firstWaitMs?: number;
}

const defaultDeps: MoverDeps = { now: () => new Date() };

/* ------------------------------------------------------------------ helpers */

export function marketDayOf(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function addDays(isoDate: string, delta: number): string {
  const ms = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function sampleKeys(keys: string[], size: number): string[] {
  if (keys.length <= size) return [...keys].sort();
  return keys
    .map((key) => ({ key, rank: fnv1a(key) }))
    .sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key))
    .slice(0, size)
    .map((entry) => entry.key);
}

/** Order-independent digest of one feed's rows on one day. */
function fingerprintRows(
  rows: Iterable<[string, { cents: number; productId?: string | null }]>
): string {
  let count = 0;
  let sum = 0;
  let xor = 0;
  for (const [key, row] of rows) {
    const hash = fnv1a(`${key}|${row.cents}|${row.productId ?? ''}`);
    count += 1;
    sum = (sum + hash) >>> 0;
    xor = (xor ^ hash) >>> 0;
  }
  return `${count}.${sum.toString(36)}.${xor.toString(36)}`;
}

/** Digest of one feed's rows on one day; the last row wins when a series repeats. */
function fingerprintSourceDay(rows: readonly FeedRow[]): string {
  const bySeries = new Map<string, { cents: number; productId: string | null }>();
  for (const row of rows) bySeries.set(row.key, { cents: row.cents, productId: row.productId });
  return fingerprintRows(bySeries.entries());
}

function summaryKey(kind: string, game: string, basis: string, days: number): string {
  return `${kind}:${game}:${basis}:${days}`;
}

/* ------------------------------------------------------------------ storage */

const dbRun = (sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => {
    getDb().run(sql, params, (err) => (err ? reject(err) : resolve()));
  });

const dbGet = <T>(sql: string, params: unknown[] = []): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err, row) => (err ? reject(err) : resolve(row as T | undefined)));
  });

let storageWarned = false;
function warnStorage(action: string, err: unknown): void {
  if (storageWarned) return;
  storageWarned = true;
  logger.warn(`Market summary ${action} skipped; summaries stay in memory`, {
    error: (err as Error)?.message,
  });
}

export interface StoredSummaryRow<T> {
  payload: T;
  dataVersion: string;
}

export async function loadStoredSummary<T>(
  key: string,
  algoVersion: string
): Promise<StoredSummaryRow<T> | null> {
  try {
    const row = await dbGet<{ payload: string; dataVersion: string; algoVersion: string }>(
      'SELECT payload, dataVersion, algoVersion FROM market_summaries WHERE summaryKey = ?',
      [key]
    );
    if (!row || row.algoVersion !== algoVersion) return null;
    return { payload: JSON.parse(row.payload) as T, dataVersion: row.dataVersion };
  } catch (err) {
    warnStorage('read', err);
    return null;
  }
}

export async function saveStoredSummary(input: {
  key: string;
  kind: string;
  game: string;
  basis: string;
  days: number;
  algoVersion: string;
  dataVersion: string;
  asOfDate: string | null;
  computedAt: string;
  computeMs: number;
  payload: unknown;
}): Promise<void> {
  try {
    await dbRun(
      `INSERT INTO market_summaries
         (summaryKey, kind, game, basis, windowDays, algoVersion, dataVersion, asOfDate, payload, computedAt, computeMs)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(summaryKey) DO UPDATE SET
         kind = excluded.kind,
         game = excluded.game,
         basis = excluded.basis,
         windowDays = excluded.windowDays,
         algoVersion = excluded.algoVersion,
         dataVersion = excluded.dataVersion,
         asOfDate = excluded.asOfDate,
         payload = excluded.payload,
         computedAt = excluded.computedAt,
         computeMs = excluded.computeMs`,
      [
        input.key,
        input.kind,
        input.game,
        input.basis,
        input.days,
        input.algoVersion,
        input.dataVersion,
        input.asOfDate,
        JSON.stringify(input.payload),
        input.computedAt,
        input.computeMs,
      ]
    );
  } catch (err) {
    warnStorage('write', err);
  }
}

/* ---------------------------------------------------------------- job queue */

let queueTail: Promise<unknown> = Promise.resolve();
let queued = 0;

/** Summaries are computed one at a time so the database is never hit by several at once. */
export function enqueueMarketJob<T>(job: () => Promise<T>): Promise<T> {
  queued += 1;
  const run = queueTail.then(job, job);
  queueTail = run
    .catch(() => undefined)
    .finally(() => {
      queued -= 1;
      // Day reads are only worth holding while more windows are waiting to reuse them.
      if (queued === 0) {
        probes.clear();
        dayScans.clear();
      }
    });
  return run;
}

/** Resolves once no summary job is queued or running. */
export async function marketJobsIdle(): Promise<void> {
  while (queued > 0) await queueTail.catch(() => undefined);
}

/* -------------------------------------------------------------------- probe */

interface FeedProbe {
  latestDate: string | null;
  horizonStart: string;
  /** Classified days per feed source. */
  verdicts: Map<string, SnapshotDayVerdict[]>;
}

const probes = new Map<string, FeedProbe>();
/** As-of and reference day reads per feed, kept while the queue is busy. */
const dayScans = new Map<string, Map<string, FeedRow[]>>();

const feedKeyOf = (feed: MoverFeed) => `${feed.game}:${feed.basis}`;

async function scanDay(feed: MoverFeed, date: string): Promise<FeedRow[]> {
  let scans = dayScans.get(feedKeyOf(feed));
  if (!scans) {
    scans = new Map();
    dayScans.set(feedKeyOf(feed), scans);
  }
  const hit = scans.get(date);
  if (hit) return hit;
  const rows = await feed.scanDate(date);
  scans.set(date, rows);
  return rows;
}

async function probeFeed(feed: MoverFeed, days: number): Promise<FeedProbe> {
  const probeKey = feedKeyOf(feed);
  const [latestDate] = await feed.latestDates(1, '0000-00-00');
  // Classify far enough back for the longest window, so every window of a feed shares one probe.
  const tolerance = windowToleranceForPeriod(Math.max(days, ...MOVER_WINDOWS));
  const horizonDays = AS_OF_SEARCH_DAYS + tolerance.maxElapsedDays + 14;
  const horizonStart = latestDate ? addDays(latestDate, -horizonDays) : '0000-00-00';

  const cached = probes.get(probeKey);
  if (cached && cached.latestDate === (latestDate ?? null) && cached.horizonStart <= horizonStart) {
    return cached;
  }

  const probe: FeedProbe = {
    latestDate: latestDate ?? null,
    horizonStart,
    verdicts: new Map(),
  };
  if (!latestDate) {
    probes.set(probeKey, probe);
    return probe;
  }

  const recent = await feed.latestDates(REFERENCE_LOOKBACK_DATES, horizonStart);
  // The fullest recent day, taking the newest of near-equal days so it can double as the as-of read.
  const counts: Array<{ date: string; count: number }> = [];
  for (const date of recent) counts.push({ date, count: await feed.countOnDate(date) });
  const fullest = counts.reduce((max, c) => Math.max(max, c.count), 0);
  const referenceDate = counts.find((c) => c.count >= fullest * 0.98)?.date ?? latestDate;

  const keysBySource = new Map<string, string[]>();
  const collect = (rows: FeedRow[]) => {
    const seen = new Map<string, Set<string>>();
    for (const row of rows) {
      if (keysBySource.has(row.source)) continue;
      let set = seen.get(row.source);
      if (!set) {
        set = new Set();
        seen.set(row.source, set);
      }
      set.add(row.key);
    }
    for (const [source, set] of seen) keysBySource.set(source, [...set]);
  };
  collect(await scanDay(feed, referenceDate));
  // A feed that started after the fullest day is sampled from the newest day instead.
  if (referenceDate !== latestDate && feed.sources.some((s) => !keysBySource.has(s))) {
    collect(await scanDay(feed, latestDate));
  }

  for (const source of feed.sources) {
    const sample = sampleKeys(keysBySource.get(source) ?? [], SAMPLE_SIZE);
    const byDate = new Map<string, Map<string, number>>();
    for (let i = 0; i < sample.length; i += SAMPLE_CHUNK) {
      const rows = await feed.paths(
        sample.slice(i, i + SAMPLE_CHUNK),
        horizonStart,
        latestDate,
        source
      );
      for (const row of rows) {
        if (row.source !== source) continue;
        let day = byDate.get(row.date);
        if (!day) {
          day = new Map();
          byDate.set(row.date, day);
        }
        day.set(row.key, row.cents);
      }
    }
    probe.verdicts.set(source, classifySnapshotDays(byDate, sample.length));
  }

  probes.set(probeKey, probe);
  return probe;
}

/* ------------------------------------------------------------------ compute */

interface SourcePlan {
  source: string;
  choice: WindowSnapshotChoice;
  ineligible: SourceIneligibility | null;
  reason: MoverSourceReason | null;
  coverage: number | null;
}

function planSources(feed: MoverFeed, probe: FeedProbe, days: number): SourcePlan[] {
  const tolerance = windowToleranceForPeriod(days);
  const plans: SourcePlan[] = feed.sources.map((source) => {
    const verdicts = probe.verdicts.get(source) ?? [];
    const choice = chooseWindowSnapshots(verdicts, days);
    const asOf = verdicts.find((v) => v.date === choice.asOfDate);
    return { source, choice, ineligible: null, reason: null, coverage: asOf?.coverage ?? null };
  });
  const cohortAsOf = plans
    .map((p) => p.choice.asOfDate)
    .filter((d): d is string => Boolean(d))
    .sort()
    .pop();

  for (const plan of plans) {
    const { choice } = plan;
    const issue = choice.latestDayIssue;
    if (!choice.latestSeenDate) {
      plan.reason = 'no_snapshot';
      plan.ineligible = 'lagging';
    } else if (!choice.asOfDate) {
      plan.reason = issue === 'carried_forward' ? 'carried_forward' : 'incomplete';
      plan.ineligible = plan.reason;
    } else if (
      cohortAsOf &&
      calendarDaysBetween(choice.asOfDate, cohortAsOf) > tolerance.asOfLagDays
    ) {
      plan.reason = issue ?? 'lagging';
      plan.ineligible = issue === 'carried_forward' || issue === 'incomplete' ? issue : 'lagging';
    } else if (choice.baselineDates.length === 0) {
      plan.ineligible = 'no_baseline';
      plan.reason = 'no_baseline';
    }
  }
  return plans;
}

interface WindowComputation {
  summary: MoversSummary;
  members: MoverMember[] | null;
}

interface ComputeOptions {
  /** Keep every compared series at or above this price for cohort statistics. */
  memberFloorCents?: number;
}

function splitBySource<T extends { source: string; key: string }>(rows: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.source);
    if (list) list.push(row);
    else out.set(row.source, [row]);
  }
  return out;
}

async function computeWindow(
  feed: MoverFeed,
  days: number,
  deps: MoverDeps,
  options: ComputeOptions = {}
): Promise<WindowComputation> {
  const startedAt = performance.now();
  // Where the time went, for the log line: a slow window is diagnosed from this alone.
  const phases: Record<string, number> = {};
  let phaseStart = startedAt;
  const endPhase = (name: string) => {
    const nowMs = performance.now();
    phases[name] = Math.round(nowMs - phaseStart);
    phaseStart = nowMs;
  };
  const changeToken = await feed.changeToken();
  const probe = await probeFeed(feed, days);
  endPhase('days');
  const plans = planSources(feed, probe, days);
  const eligible = plans.filter((p) => !p.ineligible && p.choice.asOfDate);
  const cohortAsOf =
    plans
      .map((p) => p.choice.asOfDate)
      .filter((d): d is string => Boolean(d))
      .sort()
      .pop() ?? null;

  // Rows on the as-of days: ranked feeds use their own day, the rest are only counted.
  const countDates = new Set<string>(eligible.map((p) => p.choice.asOfDate as string));
  if (countDates.size === 0) {
    if (cohortAsOf) countDates.add(cohortAsOf);
    else if (probe.latestDate) countDates.add(probe.latestDate);
  }
  const currentBySource = new Map<string, Map<string, CurrentObservation<FeedMeta>>>();
  const exactRowCount = new Map<string, number>();
  const fingerprints: Record<string, string> = {};
  for (const date of [...countDates].sort()) {
    const bySource = splitBySource(await scanDay(feed, date));
    for (const plan of plans) {
      const ownDay = plan.ineligible
        ? !currentBySource.has(plan.source)
        : plan.choice.asOfDate === date;
      if (!ownDay) continue;
      const rows = bySource.get(plan.source) ?? [];
      if (plan.ineligible && rows.length === 0) continue;
      const map = new Map<string, CurrentObservation<FeedMeta>>();
      for (const row of rows) {
        map.set(row.key, { cents: row.cents, productId: row.productId, meta: row.meta });
      }
      currentBySource.set(plan.source, map);
      if (!plan.ineligible) {
        exactRowCount.set(plan.source, map.size);
        fingerprints[`${plan.source}@${date}`] = fingerprintSourceDay(rows);
      }
    }
  }

  endPhase('asOf');

  // Baselines: the closest eligible day in full, then, only for the series it does not price,
  // each series' own quote on the other eligible days of the band (read by key, not by day).
  const baselinesBySource = new Map<
    string,
    Array<{ date: string; rows: Map<string, BaselineObservation> }>
  >();
  const baselineScans = new Map<string, FeedRow[]>();
  for (const plan of eligible) {
    const current = currentBySource.get(plan.source) ?? new Map();
    const [primaryDate, ...fallbackDates] = plan.choice.baselineDates;
    const scanned =
      baselineScans.get(primaryDate) ??
      dayScans.get(feedKeyOf(feed))?.get(primaryDate) ??
      (await feed.scanDate(primaryDate));
    baselineScans.set(primaryDate, scanned);
    const primary = new Map<string, BaselineObservation>();
    const ownRows: FeedRow[] = [];
    for (const row of scanned) {
      if (row.source !== plan.source) continue;
      primary.set(row.key, { cents: row.cents, productId: row.productId });
      ownRows.push(row);
    }
    fingerprints[`${plan.source}@${primaryDate}`] = fingerprintSourceDay(ownRows);
    const list = [{ date: primaryDate, rows: primary }];

    const unmatched: string[] = [];
    for (const key of current.keys()) if (!primary.has(key)) unmatched.push(key);
    if (unmatched.length > 0 && fallbackDates.length > 0) {
      const wanted = new Map(
        fallbackDates.map((date) => [date, new Map<string, BaselineObservation>()])
      );
      const sortedDates = [...fallbackDates].sort();
      const rows = await feed.paths(
        unmatched.sort().slice(0, MAX_FALLBACK_SERIES),
        sortedDates[0],
        sortedDates[sortedDates.length - 1],
        plan.source
      );
      for (const row of rows) {
        if (row.source !== plan.source) continue;
        wanted.get(row.date)?.set(row.key, { cents: row.cents, productId: row.productId });
      }
      for (const date of fallbackDates) {
        const dayRows = wanted.get(date)!;
        if (dayRows.size === 0) continue;
        list.push({ date, rows: dayRows });
        fingerprints[`${plan.source}@${date}+`] = fingerprintRows(dayRows.entries());
      }
    }
    baselinesBySource.set(plan.source, list);
  }

  endPhase('baseline');

  const sources: SourceWindowRows<FeedMeta>[] = plans
    .filter((plan) => plan.reason !== 'no_snapshot')
    .map((plan) => ({
      source: plan.source,
      ineligible: plan.ineligible,
      asOfDate: plan.ineligible ? null : plan.choice.asOfDate,
      current: currentBySource.get(plan.source) ?? new Map(),
      baselines: baselinesBySource.get(plan.source) ?? [],
    }));

  const draft = draftMoverSelection<FeedMeta>({
    days,
    sources,
    minPriceCents: feed.minPriceCents,
    minAbsCents: feed.minAbsCents,
    isComparable: (key, meta) => feed.isComparable(key, meta),
  });

  // Path check: genuine observations only, plus what the other feeds saw over the same days.
  const paths = new Map<string, PathPoint[]>();
  const independent = new Map<string, IndependentObservation[]>();
  if (draft.candidates.length > 0) {
    const from = draft.candidates.reduce(
      (min, c) => (c.baselineDate < min ? c.baselineDate : min),
      draft.candidates[0].baselineDate
    );
    const to = draft.candidates.reduce(
      (max, c) => (c.asOfDate > max ? c.asOfDate : max),
      draft.candidates[0].asOfDate
    );
    // Day -> price basis, for genuine days only. A copied day is not an observation.
    const regimes = new Map<string, Map<string, number>>();
    for (const source of feed.sources) {
      const byDay = new Map<string, number>();
      for (const verdict of probe.verdicts.get(source) ?? []) {
        if (!verdict.carriedForward) byDay.set(verdict.date, verdict.regime);
      }
      regimes.set(source, byDay);
    }
    const candidateKeys = [...new Set(draft.candidates.map((c) => c.key))];
    const rows: FeedPathRow[] = await feed.paths(candidateKeys, from, to);
    const bySeries = new Map<string, Map<string, FeedPathRow[]>>();
    for (const row of rows) {
      if (!regimes.get(row.source)?.has(row.date)) continue;
      let perSource = bySeries.get(row.key);
      if (!perSource) {
        perSource = new Map();
        bySeries.set(row.key, perSource);
      }
      const sourceRows = perSource.get(row.source);
      if (sourceRows) sourceRows.push(row);
      else perSource.set(row.source, [row]);
    }
    for (const candidate of draft.candidates) {
      const perSource = bySeries.get(candidate.key);
      if (!perSource) continue;
      const ownRegimes = regimes.get(candidate.source);
      const regime = ownRegimes?.get(candidate.asOfDate);
      paths.set(
        pathKey(candidate.key, candidate.source),
        (perSource.get(candidate.source) ?? [])
          .filter((r) => ownRegimes?.get(r.date) === regime)
          .map((r) => ({ date: r.date, cents: r.cents, productId: r.productId }))
      );
      const seen: IndependentObservation[] = [];
      for (const [source, sourceRows] of perSource) {
        if (source === candidate.source) continue;
        const theirRegimes = regimes.get(source);
        const latest = sourceRows.find((r) => r.date === candidate.asOfDate);
        const earlier = sourceRows.find((r) => r.date === candidate.baselineDate);
        if (!latest || !earlier || !(earlier.cents > 0)) continue;
        if (theirRegimes?.get(latest.date) !== theirRegimes?.get(earlier.date)) continue;
        seen.push({
          source,
          changePercent: ((latest.cents - earlier.cents) / earlier.cents) * 100,
        });
      }
      if (seen.length) independent.set(candidate.key, seen);
    }
  }

  const result = finishMoverSelection<FeedMeta>({ days, draft, paths, independent });
  endPhase('paths');

  // Keep the head of each direction by percent, plus the largest dollar moves.
  const gainers = result.movers.filter((m) => m.changePercent > 0);
  const losers = result.movers.filter((m) => m.changePercent < 0).reverse();
  const byDollars = (list: ComparedSeries<FeedMeta>[]) =>
    [...list]
      .sort(
        (a, b) =>
          Math.abs(b.currentCents - b.previousCents) - Math.abs(a.currentCents - a.previousCents)
      )
      .slice(0, STORED_BY_DOLLARS_PER_SIDE);
  const keep = new Map<string, ComparedSeries<FeedMeta>>();
  for (const list of [
    gainers.slice(0, STORED_PER_SIDE),
    losers.slice(0, STORED_PER_SIDE),
    byDollars(gainers),
    byDollars(losers),
  ]) {
    for (const mover of list) keep.set(mover.key, mover);
  }
  const stored = [...keep.values()].sort(
    (a, b) => b.changePercent - a.changePercent || a.key.localeCompare(b.key)
  );

  let memberSeries: ComparedSeries<FeedMeta>[] = [];
  if (options.memberFloorCents != null) {
    const floor = options.memberFloorCents;
    memberSeries = [...result.quiet, ...result.movers].filter(
      (m) => m.currentCents >= floor && m.previousCents >= floor
    );
  }

  const enrichKeys = new Set<string>(stored.map((m) => m.key));
  for (const member of memberSeries) enrichKeys.add(member.key);
  const catalog = enrichKeys.size ? await feed.enrich([...enrichKeys]) : new Map();

  const toEntry = (mover: ComparedSeries<FeedMeta>): MoverEntry => {
    const info = catalog.get(mover.key);
    const productIdNum = Number.parseInt(String(mover.meta.productId ?? ''), 10);
    return {
      productName: info?.productName || mover.meta.productName || info?.cardId || mover.key,
      currentPrice: mover.currentCents / 100,
      previousPrice: mover.previousCents / 100,
      changePercent: mover.changePercent,
      uniqueIdentifier: mover.key,
      subTypeName: mover.meta.subTypeName ?? null,
      groupName: info?.setName || mover.meta.groupName || null,
      imageSmall: info?.imageSmall || info?.imageLarge || null,
      imageLarge: info?.imageLarge || info?.imageSmall || null,
      cardId: info?.cardId ?? null,
      setId: info?.setId ?? null,
      setName: info?.setName || mover.meta.groupName || null,
      cardNumber: info?.cardNumber ?? null,
      rarity: info?.rarity ?? null,
      tcgplayerProductId: info?.tcgplayerProductId ?? null,
      tcgplayerPrices: info?.tcgplayerPrices ?? null,
      productId: Number.isFinite(productIdNum) ? productIdNum : 0,
      source: mover.source,
      asOfDate: mover.asOfDate,
      baselineDate: mover.baselineDate,
      elapsedDays: mover.elapsedDays,
      priceKind: feed.priceKind,
      confirmedBy: mover.confirmedBy,
      ...(feed.basis === 'psa10' ? { grader: 'PSA' as const, grade: '10' as const } : {}),
    };
  };
  let movers = stored.map(toEntry);
  if (feed.game === 'pokemon' && movers.some((m) => !m.imageSmall)) {
    // Missing art never drops a mover; this only borrows the English print's picture when it exists.
    movers = await fillMissingMoverImages(movers);
  }

  endPhase('catalog');

  const snapshots: MoverSourceSnapshot[] = plans.map((plan) => {
    const used = !plan.ineligible;
    const baseline = baselinesBySource.get(plan.source)?.[0]?.date ?? null;
    return {
      source: plan.source,
      label: feed.sourceLabels[plan.source] ?? plan.source,
      role: used ? 'used' : 'excluded',
      reason: plan.reason,
      asOfDate: plan.choice.asOfDate,
      baselineDate: used ? baseline : null,
      elapsedDays:
        used && baseline && plan.choice.asOfDate
          ? calendarDaysBetween(baseline, plan.choice.asOfDate)
          : null,
      latestSeenDate: plan.choice.latestSeenDate,
      carriedForwardDays: plan.choice.carriedForwardDays,
      incompleteDays: plan.choice.incompleteDays,
      newestIncompleteCoverage: plan.choice.newestIncompleteCoverage,
      uncomparableDays: plan.choice.uncomparableDays,
      basisBreakDate: plan.choice.basisBreakDate,
      coverage: plan.coverage,
      rowCount: exactRowCount.get(plan.source) ?? null,
      nearestEarlierDate: plan.choice.nearestEarlierDate,
    };
  });

  const lead = snapshots.find((s) => s.role === 'used') ?? null;
  const asOfDate = eligible.length
    ? (eligible
        .map((p) => p.choice.asOfDate as string)
        .sort()
        .pop() as string)
    : cohortAsOf;
  const hasBaseline = eligible.length > 0;
  const outcome = outcomeFromCounts(result.counts, { hasAsOf: Boolean(cohortAsOf), hasBaseline });
  // Partial: at least a tenth of the prints priced today sit only in feeds that could not be ranked.
  const sidelined =
    result.counts.excluded.source_carried_forward +
    result.counts.excluded.source_incomplete +
    result.counts.excluded.source_lagging +
    result.counts.excluded.source_no_baseline;
  const coverage: MoverCoverage =
    eligible.length === 0
      ? 'none'
      : result.counts.universe > 0 && sidelined / result.counts.universe >= PARTIAL_SHARE
        ? 'partial'
        : 'complete';

  const sortedFingerprints: Array<[string, string]> = Object.keys(fingerprints)
    .sort()
    .map((k) => [k, fingerprints[k]]);
  const dataVersion = crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        algo: MOVER_ALGO_VERSION,
        game: feed.game,
        basis: feed.basis,
        days,
        floors: [feed.minPriceCents, feed.minAbsCents],
        plans: plans.map((p) => [p.source, p.reason, p.choice.asOfDate, p.choice.baselineDates]),
        fingerprints: sortedFingerprints,
      })
    )
    .digest('hex')
    .slice(0, 16);

  logger.info(
    `Movers ${feed.game}/${feed.basis} ${days}d: as of ${asOfDate ?? 'n/a'}, ${result.counts.qualified} of ${result.counts.denominator} compared in ${Math.round(performance.now() - startedAt)}ms (${Object.entries(
      phases
    )
      .map(([name, ms]) => `${name} ${ms}`)
      .join(', ')})`
  );
  const summary: MoversSummary = {
    algoVersion: MOVER_ALGO_VERSION,
    game: feed.game,
    basis: feed.basis,
    days,
    dataVersion,
    computedAt: deps.now().toISOString(),
    computeMs: Math.round(performance.now() - startedAt),
    asOfDate,
    baselineDate: lead?.baselineDate ?? null,
    elapsedDays: lead?.elapsedDays ?? null,
    outcome,
    coverage,
    snapshots,
    counts: result.counts,
    floor: { minPrice: feed.minPriceCents / 100, minAbsDollar: feed.minAbsCents / 100 },
    movers,
    changeToken,
    fingerprints: sortedFingerprints,
  };

  const members: MoverMember[] | null =
    options.memberFloorCents != null
      ? memberSeries.map((m) => ({
          key: m.key,
          cardId: catalog.get(m.key)?.cardId ?? feed.cardIdOf(m.key),
          currentPrice: m.currentCents / 100,
          previousPrice: m.previousCents / 100,
          changePercent: m.changePercent,
          info: catalog.get(m.key) ?? null,
          meta: m.meta,
        }))
      : null;

  return { summary, members };
}

/* -------------------------------------------------------------------- state */

interface MemoryEntry {
  summary: MoversSummary;
  /** Clock ms of the last successful computation or verification. */
  checkedAtMs: number;
  /** Invalidation sequence the summary was last verified against. */
  seq: number;
  /** Clock ms of the last time the endpoint days were re-read (or computed). */
  endpointsCheckedAtMs: number;
}

const memory = new Map<string, MemoryEntry>();
/** Keys the table is known not to hold, so polling a first computation never waits on the database. */
const knownMissing = new Set<string>();
const refreshing = new Map<string, Promise<WindowComputation>>();
let invalidationSeq = 1;

/**
 * Tell the summaries that price rows changed (after an import, a backfill or
 * a repair). Every stored summary is rechecked on its next request; the
 * previous version is served until the new one is complete.
 */
export function notifyMarketDataChanged(): void {
  invalidationSeq += 1;
  probes.clear();
  dayScans.clear();
}

export function marketInvalidationSeq(): number {
  return invalidationSeq;
}

export function resetMoverSummariesForTests(): void {
  memory.clear();
  knownMissing.clear();
  refreshing.clear();
  probes.clear();
  dayScans.clear();
  invalidationSeq = 1;
  storageWarned = false;
  queueTail = Promise.resolve();
  queued = 0;
}

/** True when a summary verified at `checkedAtMs` under `seq` should be recomputed in the background. */
export function isMarketCheckDue(checkedAtMs: number, seq: number, nowMs: number): boolean {
  return seq < invalidationSeq || nowMs - checkedAtMs >= MOVER_CHECK_TTL_MS;
}

function needsCheck(entry: MemoryEntry, nowMs: number): boolean {
  return isMarketCheckDue(entry.checkedAtMs, entry.seq, nowMs);
}

/** Re-read the endpoint days and compare them with the digests stored with the summary. */
async function endpointsUnchanged(
  feed: MoverFeed,
  stored: ReadonlyArray<[string, string]>
): Promise<boolean> {
  // Entries ending in "+" are per-series fallback reads; the full days around them are what is checked.
  const wanted = stored.filter(([key]) => !key.endsWith('+'));
  const dates = [...new Set(wanted.map(([key]) => key.slice(key.lastIndexOf('@') + 1)))].sort();
  for (const date of dates) {
    const rows = dayScans.get(feedKeyOf(feed))?.get(date) ?? (await feed.scanDate(date));
    const bySource = splitBySource(rows);
    for (const [key, digest] of wanted) {
      const cut = key.lastIndexOf('@');
      if (key.slice(cut + 1) !== date) continue;
      if (fingerprintSourceDay(bySource.get(key.slice(0, cut)) ?? []) !== digest) return false;
    }
  }
  return true;
}

/**
 * Whether a stored summary still describes the price history, by the cheapest
 * check that can tell: table signature first, endpoint days when they are due.
 */
async function storedStillValid(
  feed: MoverFeed,
  entry: MemoryEntry,
  nowMs: number
): Promise<boolean> {
  const { summary } = entry;
  if (entry.seq < invalidationSeq) return false;
  if (!summary.changeToken || !summary.fingerprints) return false;
  const rebuiltMs = Date.parse(summary.rebuiltAt ?? summary.computedAt);
  if (!Number.isFinite(rebuiltMs)) return false;
  if (nowMs < rebuiltMs || nowMs - rebuiltMs >= MOVER_DEEP_CHECK_MS) return false;
  if ((await feed.changeToken()) !== summary.changeToken) return false;
  if (nowMs - entry.endpointsCheckedAtMs < MOVER_ENDPOINT_CHECK_MS) return true;
  if (!(await endpointsUnchanged(feed, summary.fingerprints))) return false;
  entry.endpointsCheckedAtMs = nowMs;
  return true;
}

/**
 * The data version of the stored summary once it has been checked against the
 * price history, or null when it is missing or out of date. Never computes.
 */
export async function verifiedDataVersion(
  feed: MoverFeed,
  days: number,
  deps: MoverDeps = defaultDeps
): Promise<string | null> {
  const entry = await currentEntry(feed, days);
  if (!entry) return null;
  const nowMs = deps.now().getTime();
  if (!needsCheck(entry, nowMs)) return entry.summary.dataVersion;
  return enqueueMarketJob(async () => {
    const seq = invalidationSeq;
    if (!(await storedStillValid(feed, entry, deps.now().getTime()))) return null;
    entry.checkedAtMs = deps.now().getTime();
    entry.seq = seq;
    return entry.summary.dataVersion;
  });
}

/**
 * Bring one window up to date (queued behind any running job) and return it.
 * A stored summary that still matches the price history is kept as it is; with
 * `memberFloorCents` the window is always computed and its members returned.
 */
export function refreshMoverWindow(
  feed: MoverFeed,
  days: number,
  deps: MoverDeps = defaultDeps,
  options: ComputeOptions = {}
): Promise<WindowComputation> {
  const key = summaryKey('movers', feed.game, feed.basis, days);
  const jobKey = `${key}:${options.memberFloorCents ?? ''}`;
  const running = refreshing.get(jobKey);
  if (running) return running;

  const job = enqueueMarketJob(async () => {
    const seq = invalidationSeq;
    const held = memory.get(key);
    // Callers that need the member list (the overview) always get a computation.
    if (held && options.memberFloorCents == null) {
      if (await storedStillValid(feed, held, deps.now().getTime())) {
        held.checkedAtMs = deps.now().getTime();
        held.seq = seq;
        return { summary: held.summary, members: null };
      }
      // The data moved: bring this feed's other stored windows up to date in the same run,
      // while the day classification and the as-of read are still in memory.
      for (const sibling of MOVER_WINDOWS) {
        if (sibling === days) continue;
        if (!memory.has(summaryKey('movers', feed.game, feed.basis, sibling))) continue;
        refreshMoverWindow(feed, sibling, deps).catch((err) => {
          logger.error('Mover summary refresh failed', {
            key: summaryKey('movers', feed.game, feed.basis, sibling),
            error: (err as Error).message,
          });
        });
      }
    }
    const computation = await computeWindow(feed, days, deps, options);
    const previous = memory.get(key)?.summary;
    const { summary } = computation;
    const nowMs = deps.now().getTime();
    if (!previous || previous.dataVersion !== summary.dataVersion) {
      await saveStoredSummary({
        key,
        kind: 'movers',
        game: feed.game,
        basis: feed.basis,
        days,
        algoVersion: MOVER_ALGO_VERSION,
        dataVersion: summary.dataVersion,
        asOfDate: summary.asOfDate,
        computedAt: summary.computedAt,
        computeMs: summary.computeMs,
        payload: summary,
      });
      memory.set(key, { summary, checkedAtMs: nowMs, seq, endpointsCheckedAtMs: nowMs });
    } else {
      // Same rows as before: keep what is on screen, restart the clock for the next full rebuild.
      const kept: MoversSummary = {
        ...previous,
        rebuiltAt: summary.computedAt,
        changeToken: summary.changeToken,
        fingerprints: summary.fingerprints,
      };
      await saveStoredSummary({
        key,
        kind: 'movers',
        game: feed.game,
        basis: feed.basis,
        days,
        algoVersion: MOVER_ALGO_VERSION,
        dataVersion: kept.dataVersion,
        asOfDate: kept.asOfDate,
        computedAt: kept.computedAt,
        computeMs: kept.computeMs,
        payload: kept,
      });
      memory.set(key, { summary: kept, checkedAtMs: nowMs, seq, endpointsCheckedAtMs: nowMs });
    }
    return computation;
  }).finally(() => {
    refreshing.delete(jobKey);
  });
  refreshing.set(jobKey, job);
  return job;
}

async function currentEntry(feed: MoverFeed, days: number): Promise<MemoryEntry | null> {
  const key = summaryKey('movers', feed.game, feed.basis, days);
  const hit = memory.get(key);
  if (hit) return hit;
  if (knownMissing.has(key)) return null;
  const stored = await loadStoredSummary<MoversSummary>(key, MOVER_ALGO_VERSION);
  if (!stored) {
    knownMissing.add(key);
    return memory.get(key) ?? null;
  }
  // A summary read back after a restart is served at once and rechecked in the background.
  const entry: MemoryEntry = {
    summary: stored.payload,
    checkedAtMs: 0,
    seq: invalidationSeq,
    endpointsCheckedAtMs: 0,
  };
  memory.set(key, entry);
  return entry;
}

/** The last complete summary, if any, without starting work. */
export async function peekMoversSummary(
  feed: MoverFeed,
  days: number
): Promise<MoversSummary | null> {
  return (await currentEntry(feed, days))?.summary ?? null;
}

export interface MoverSummaryLookup {
  summary: MoversSummary | null;
  refreshInProgress: boolean;
}

/**
 * Serve the stored summary and keep it honest: start a background recheck when
 * it is due, and wait briefly for the very first computation.
 */
export async function lookupMoversSummary(
  feed: MoverFeed,
  days: number,
  deps: MoverDeps = defaultDeps
): Promise<MoverSummaryLookup> {
  const key = summaryKey('movers', feed.game, feed.basis, days);
  const entry = await currentEntry(feed, days);
  if (entry) {
    if (needsCheck(entry, deps.now().getTime())) {
      refreshMoverWindow(feed, days, deps).catch((err) => {
        logger.error('Mover summary refresh failed', { key, error: (err as Error).message });
        // Keep serving the last complete version and try again in a minute, not on every request.
        entry.checkedAtMs = deps.now().getTime() - MOVER_CHECK_TTL_MS + REFRESH_RETRY_MS;
        entry.seq = invalidationSeq;
      });
    }
    return { summary: entry.summary, refreshInProgress: refreshing.has(`${key}:`) };
  }

  const alreadyRunning = refreshing.has(`${key}:`);
  const job = refreshMoverWindow(feed, days, deps);
  // Only the request that starts the computation waits for it; later polls answer at once.
  const waitMs = alreadyRunning ? 0 : (deps.firstWaitMs ?? FIRST_WAIT_MS);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    const done = await Promise.race([job, timeout]);
    if (done) return { summary: done.summary, refreshInProgress: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
  job.catch((err) => {
    logger.error('Mover summary computation failed', { key, error: (err as Error).message });
  });
  return { summary: null, refreshInProgress: true };
}

/* ----------------------------------------------------------------- response */

export function moverStatusOf(
  outcome: MoverOutcome,
  freshness: 'current' | 'stale' | 'unknown',
  coverage: MoverCoverage
): MoverStatus {
  if (outcome === 'no_data') return 'no_data';
  if (outcome === 'no_baseline') return 'no_baseline';
  if (outcome === 'no_qualifying') return 'no_qualifying';
  if (outcome === 'real_zero') return 'real_zero';
  if (freshness === 'stale') return 'stale';
  if (coverage === 'partial') return 'partial';
  return 'healthy';
}

export function buildMarketStatus(
  feed: MoverFeed,
  days: number,
  summary: MoversSummary | null,
  now: Date,
  extras: { refreshInProgress: boolean; requestedMinPrice?: number | null; hidden?: number }
): MoverMarketStatus {
  const tolerance = windowToleranceForPeriod(days);
  const marketDay = marketDayOf(now);
  const window = {
    requestedDays: days,
    minElapsedDays: tolerance.minElapsedDays,
    maxElapsedDays: tolerance.maxElapsedDays,
    baselineDate: summary?.baselineDate ?? null,
    elapsedDays: summary?.elapsedDays ?? null,
  };
  if (!summary) {
    return {
      status: 'computing',
      outcome: 'computing',
      freshness: {
        state: 'unknown',
        asOfDate: null,
        ageDays: null,
        staleAfterDays: feed.staleAfterDays,
        marketDay,
      },
      coverage: 'none',
      window,
      snapshots: [],
      counts: null,
      floor: {
        minPrice: feed.minPriceCents / 100,
        minAbsDollar: feed.minAbsCents / 100,
        belowPriceFloor: null,
        belowMoveFloor: null,
        requestedMinPrice: extras.requestedMinPrice ?? null,
        hiddenByRequestedFloor: 0,
      },
      dataVersion: null,
      computedAt: null,
      computeMs: null,
      refresh: { inProgress: true, retryAfterMs: 3000 },
    };
  }

  // Age is measured against the clock at response time, so a stored summary ages across midnight.
  const ageDays = summary.asOfDate
    ? Math.max(0, calendarDaysBetween(summary.asOfDate, marketDay))
    : null;
  const freshness: 'current' | 'stale' | 'unknown' =
    ageDays == null ? 'unknown' : ageDays > feed.staleAfterDays ? 'stale' : 'current';
  return {
    status: moverStatusOf(summary.outcome, freshness, summary.coverage),
    outcome: summary.outcome,
    freshness: {
      state: freshness,
      asOfDate: summary.asOfDate,
      ageDays,
      staleAfterDays: feed.staleAfterDays,
      marketDay,
    },
    coverage: summary.coverage,
    window,
    snapshots: summary.snapshots,
    counts: summary.counts,
    floor: {
      minPrice: summary.floor.minPrice,
      minAbsDollar: summary.floor.minAbsDollar,
      belowPriceFloor: summary.counts.excluded.below_price_floor,
      belowMoveFloor: summary.counts.belowMoveFloor,
      requestedMinPrice: extras.requestedMinPrice ?? null,
      hiddenByRequestedFloor: extras.hidden ?? 0,
    },
    dataVersion: summary.dataVersion,
    computedAt: summary.computedAt,
    computeMs: summary.computeMs,
    refresh: { inProgress: extras.refreshInProgress, retryAfterMs: null },
  };
}

function basisInfo(basis: MoverBasis, feed: MoverFeed | null): MoversResponse['basis'] {
  return {
    cohort: basis === 'psa10' ? 'graded' : 'raw',
    priceKind: feed?.priceKind ?? null,
    label: feed?.basisLabel ?? (basis === 'psa10' ? 'PSA 10 sold-price guide' : 'Raw market price'),
    grader: basis === 'psa10' ? 'PSA' : null,
    grade: basis === 'psa10' ? '10' : null,
  };
}

/** The response for a game or basis with no price series behind it. */
export function unsupportedMoversResponse(
  game: string,
  basis: MoverBasis,
  days: number,
  now: Date
): MoversResponse {
  const tolerance = windowToleranceForPeriod(days);
  return {
    date: null,
    days,
    gainers: [],
    losers: [],
    game,
    basis: basisInfo(basis, null),
    ...(basis === 'psa10' ? { grader: 'PSA' as const, grade: '10' as const } : {}),
    market: {
      status: 'unsupported',
      outcome: 'unsupported',
      freshness: {
        state: 'unknown',
        asOfDate: null,
        ageDays: null,
        staleAfterDays: null,
        marketDay: marketDayOf(now),
      },
      coverage: 'none',
      window: {
        requestedDays: days,
        minElapsedDays: tolerance.minElapsedDays,
        maxElapsedDays: tolerance.maxElapsedDays,
        baselineDate: null,
        elapsedDays: null,
      },
      snapshots: [],
      counts: null,
      floor: {
        minPrice: null,
        minAbsDollar: null,
        belowPriceFloor: null,
        belowMoveFloor: null,
        requestedMinPrice: null,
        hiddenByRequestedFloor: 0,
      },
      dataVersion: null,
      computedAt: null,
      computeMs: null,
      refresh: { inProgress: false, retryAfterMs: null },
    },
  };
}

export interface MoversRequest {
  game: MoverGame;
  basis: MoverBasis;
  days: number;
  limit: number;
  /** Display floor above the server floor, in dollars. */
  minPrice?: number | null;
}

/** Top gainers and losers for a game, basis and window, with the state of the data behind them. */
export async function getMovers(
  request: MoversRequest,
  deps: MoverDeps = defaultDeps
): Promise<MoversResponse> {
  const now = deps.now();
  const feed = findMoverFeed(request.game, request.basis);
  if (!feed) return unsupportedMoversResponse(request.game, request.basis, request.days, now);

  const { summary, refreshInProgress } = await lookupMoversSummary(feed, request.days, deps);
  const basis = basisInfo(request.basis, feed);
  const slabFields =
    request.basis === 'psa10' ? { grader: 'PSA' as const, grade: '10' as const } : {};
  if (!summary) {
    return {
      date: null,
      days: request.days,
      gainers: [],
      losers: [],
      game: request.game,
      basis,
      ...slabFields,
      market: buildMarketStatus(feed, request.days, null, now, {
        refreshInProgress: true,
        requestedMinPrice: request.minPrice ?? null,
      }),
    };
  }

  const floor = Math.max(request.minPrice ?? 0, summary.floor.minPrice);
  const visible = summary.movers.filter((m) => m.currentPrice >= floor);
  const gainers = visible.filter((m) => m.changePercent > 0).slice(0, request.limit);
  const losers = visible
    .filter((m) => m.changePercent < 0)
    .sort((a, b) => a.changePercent - b.changePercent)
    .slice(0, request.limit);
  return {
    date: summary.asOfDate,
    days: request.days,
    gainers,
    losers,
    game: request.game,
    basis,
    ...slabFields,
    market: buildMarketStatus(feed, request.days, summary, now, {
      refreshInProgress,
      requestedMinPrice: request.minPrice ?? null,
      hidden: summary.movers.length - visible.length,
    }),
  };
}

/** Windows with a stored summary. Any other request is answered with the nearest one. */
export const MOVER_WINDOWS: readonly number[] = [1, 7, 30, 90];

export function normalizeMoverWindow(days: number): number {
  const wanted = Number.isFinite(days) ? days : 7;
  return MOVER_WINDOWS.reduce((best, window) =>
    Math.abs(window - wanted) < Math.abs(best - wanted) ? window : best
  );
}

/** Windows each surface asks for; warmed together so they share one read of the as-of day. */
export const STANDARD_MOVER_WINDOWS: Record<MoverBasis, readonly number[]> = {
  raw: [7, 1, 30, 90],
  psa10: [7, 30, 90],
};

/**
 * Compute every standard window that has no stored summary yet, or all of
 * them after an import. Call after ingest and at boot; safe to call often.
 */
export async function warmMoverSummaries(
  deps: MoverDeps = defaultDeps,
  options: { force?: boolean; games?: readonly MoverGame[] } = {}
): Promise<void> {
  const games = options.games ?? (['pokemon', 'onepiece'] as const);
  for (const game of games) {
    for (const basis of ['raw', 'psa10'] as const) {
      const feed = findMoverFeed(game, basis);
      if (!feed) continue;
      for (const days of STANDARD_MOVER_WINDOWS[basis]) {
        const entry = await currentEntry(feed, days);
        if (!options.force && entry && !needsCheck(entry, deps.now().getTime())) continue;
        try {
          await refreshMoverWindow(feed, days, deps);
        } catch (err) {
          logger.error('Mover summary warm-up failed', {
            game,
            basis,
            days,
            error: (err as Error).message,
          });
        }
      }
    }
  }
}
