/**
 * DB-backed buy thesis service — loads market data, graded/pop, prediction,
 * peers; runs pure analyzer; optionally persists backtest summaries.
 *
 * The price the analysis reasons about is one print's series on one basis:
 * the finish asked for (or the card's default finish), from the feed the quote
 * resolver selects for that print, with restated rows removed. See
 * `backend/src/pricing/README.md`.
 */

import { pricing } from '@tcgtracker/shared';
import { getDb } from '../../db/database';
import { annotateDailyRows, rowEvidenceKey } from '../../pricing/carryForward';
import { loadCompletedRuns, orderFinishes, type FinishOption } from '../../pricing/observationStore';
import { getCardQuote, type CardQuote } from '../../pricing/quoteService';
import { PREDICTION_PRICE_SOURCES, PREDICTION_SOURCES_SQL } from '../predictionSources';
import { analyzeBuyThesis } from './analyze';
import { backtestBuyThesis, type BuyThesisBacktestResult } from './backtest';
import { weightsFromEnv } from './weights';
import type {
  BuyThesisAnalysis,
  CardMeta,
  DatedPricePoint,
  GradedContext,
  PredictionSignalInput,
} from './types';
import type { PeerCard } from './comparables';

export interface BuyThesisOptions {
  /** Finish to analyse, as a variant key ("holofoil"). Omit for the card's default finish. */
  variant?: string | null;
  /**
   * Pin the analysis to a cutoff (a day or an instant). Omit for a live read,
   * which takes the time once, here, and passes it down.
   */
  asOf?: string | Date;
}

/** What the analysis priced, in the terms the card page uses. */
export interface ThesisPriceBasis {
  /** Variant key of the finish analysed. */
  finish: string;
  finishLabel: string;
  /** True when the caller named no finish and the card's default was used. */
  finishDefaulted: boolean;
  finishes: FinishOption[];
  /** Feed whose series the analysis read; `null` when the print has no usable series. */
  feed: string | null;
  kind: pricing.ObservationKind | null;
  marketplace: pricing.Marketplace | null;
  /** "Near Mint", "Mixed conditions", …: the condition the series actually prices. */
  condition: string | null;
  /** Day the latest price in the series was really observed. */
  observedDay: string | null;
  /** Rows in the stored series that only restated an earlier figure and were left out. */
  restatedRowsDropped: number;
  /** The matching quote: same print, same feed. `null` when the resolver found none. */
  quote: {
    purpose: pricing.QuotePurpose;
    line: pricing.QuoteReceipt['line'];
    traceRef: string;
  } | null;
}

export type BuyThesisResult = BuyThesisAnalysis & { priceBasis: ThesisPriceBasis };

const all = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err: Error | null, rows: T[]) => {
      if (err) reject(err);
      else resolve((rows || []) as T[]);
    });
  });

const get = <T>(sql: string, params: unknown[] = []): Promise<T | null> =>
  new Promise((resolve, reject) => {
    getDb().get(sql, params, (err: Error | null, row: T) => {
      if (err) reject(err);
      else resolve((row as T) || null);
    });
  });

interface MappingRow {
  cardId: string;
  cardName: string;
  setId: string | null;
  setName: string | null;
  cardNumber: string | null;
  rarity: string | null;
  uniqueIdentifier: string | null;
  variantKey: string | null;
  setReleaseDate: string | null;
}

const finishKeyOf = (variantKey: string | null | undefined): string => {
  const parsed = pricing.parseVariantKey(variantKey || 'normal');
  return `${parsed.edition}|${parsed.finish}`;
};

interface SelectedPrint {
  /** Any mapping of the card, for its name and set. */
  lead: MappingRow;
  /** The mapping of the finish being analysed; `null` when that finish is not mapped. */
  mapping: MappingRow | null;
  variantKey: string;
  finishDefaulted: boolean;
  finishes: FinishOption[];
}

/**
 * Picks the finish to analyse. A card usually has one mapping per finish, so
 * "the card's mapping" is not one row: the finish is the one asked for, else
 * the card's default finish (the same default the quote endpoints use).
 */
async function selectPrint(
  cardId: string,
  requestedVariant: string | null | undefined
): Promise<SelectedPrint | null> {
  const rows = await all<MappingRow>(
    `SELECT cm.cardId, cm.cardName, cm.setId, cm.setName, cm.cardNumber,
            COALESCE(NULLIF(TRIM(cm.rarity), ''), cc.rarity) AS rarity,
            cm.uniqueIdentifier, cm.variantKey, cc.setReleaseDate
     FROM card_mappings cm
     LEFT JOIN catalog_cards cc ON cc.cardId = cm.cardId
     WHERE cm.cardId = ?
     ORDER BY cm.uniqueIdentifier ASC`,
    [cardId]
  );
  if (rows.length === 0) return null;
  // A channel-keyed mapping ("cardmarket") is an older identifier for a finish
  // that also has a mapping under its real name; the real one wins.
  const ordered = [...rows].sort(
    (x, y) =>
      Number(/cardmarket/i.test(x.variantKey ?? '')) -
      Number(/cardmarket/i.test(y.variantKey ?? ''))
  );
  const finishes = orderFinishes(ordered.map((row) => row.variantKey || 'normal'));
  const requested =
    requestedVariant && requestedVariant.trim() !== '' ? requestedVariant.trim() : null;
  const variantKey = requested ?? finishes[0].variantKey;
  const wanted = finishKeyOf(variantKey);
  return {
    lead: ordered[0],
    mapping: ordered.find((row) => finishKeyOf(row.variantKey) === wanted) ?? null,
    variantKey,
    finishDefaulted: requested == null,
    finishes,
  };
}

interface HistoryRow {
  uniqueIdentifier: string;
  date: string;
  source: string;
  price: number | null;
  marketPrice: number | null;
  lowPrice: number | null;
  highPrice: number | null;
  volume: number | null;
}

interface LoadedHistory {
  points: DatedPricePoint[];
  /** Feed the series was read from. */
  feed: string | null;
  restatedRowsDropped: number;
}

/**
 * One feed's real observations for one print. Rows that only restate an
 * earlier figure (a copy onto a day with no update run, a catalog or guide
 * value filed again unchanged) are not price points and are left out, so a
 * figure is never counted as fresh evidence on days it was not observed.
 *
 * The series never switches feed from day to day: `preferredFeed` (the feed
 * the resolver selected for this print) is used when it has rows, otherwise
 * the feed with the most recent real observation.
 */
async function loadPriceHistory(
  uniqueIdentifier: string | null,
  preferredFeed: string | null
): Promise<LoadedHistory> {
  if (!uniqueIdentifier) return { points: [], feed: null, restatedRowsDropped: 0 };
  const raw = await all<HistoryRow>(
    `SELECT uniqueIdentifier, date, source, price, marketPrice, lowPrice, highPrice, volume
     FROM price_history
     WHERE uniqueIdentifier = ? AND source IN (${PREDICTION_SOURCES_SQL})
     ORDER BY date ASC, source ASC`,
    [uniqueIdentifier]
  );
  const rows = raw
    .map((row) => ({ ...row, date: row.date.slice(0, 10) }))
    .filter((row) => (row.marketPrice ?? row.price ?? 0) > 0);
  if (rows.length === 0) return { points: [], feed: null, restatedRowsDropped: 0 };

  const evidence = annotateDailyRows(rows, await loadCompletedRuns(rows[0].date));
  const realBySource = new Map<string, HistoryRow[]>();
  const droppedBySource = new Map<string, number>();
  for (const row of rows) {
    if (evidence.get(rowEvidenceKey(row))?.carriedForward) {
      droppedBySource.set(row.source, (droppedBySource.get(row.source) ?? 0) + 1);
      continue;
    }
    const list = realBySource.get(row.source);
    if (list) list.push(row);
    else realBySource.set(row.source, [row]);
  }

  let feed: string | null =
    preferredFeed != null && realBySource.has(preferredFeed) ? preferredFeed : null;
  if (feed == null) {
    // TCGplayer marks before the mixed-condition guide before the catalog copy.
    const order = ['tcgcsv', 'tcgdex', 'pricecharting_sold', 'catalog_fallback'];
    const rank = (source: string): number => {
      const index = order.indexOf(source);
      return index < 0 ? order.length : index;
    };
    const latestDay = (source: string): string => {
      const list = realBySource.get(source) as HistoryRow[];
      return list[list.length - 1].date;
    };
    const candidates = PREDICTION_PRICE_SOURCES.filter((source) => realBySource.has(source));
    candidates.sort(
      (x, y) => latestDay(y).localeCompare(latestDay(x)) || rank(x) - rank(y)
    );
    feed = candidates[0] ?? null;
  }
  if (feed == null) return { points: [], feed: null, restatedRowsDropped: 0 };

  const points = (realBySource.get(feed) as HistoryRow[]).map((row): DatedPricePoint => {
    const price = (row.marketPrice ?? row.price) as number;
    return {
      date: row.date,
      price,
      marketPrice: price,
      volume: row.volume ?? undefined,
      availableAt: evidence.get(rowEvidenceKey(row))?.firstAvailableAt ?? undefined,
    };
  });
  return { points, feed, restatedRowsDropped: droppedBySource.get(feed) ?? 0 };
}

/**
 * Graded guides for the finish being analysed. Guides are stored per finish;
 * the newest verified row per grade is used. A card with a single finish may
 * have its guides filed under another variant key, so any row is that print.
 */
async function loadGradedContext(
  cardId: string,
  variantKey: string,
  finishCount: number
): Promise<GradedContext | null> {
  const stored = await all<{
    variantKey: string | null;
    grader: string;
    grade: string;
    price: number;
    soldListings: number | null;
    listedCount: number | null;
    fetchedAt: string | null;
    lastSoldPrice: number | null;
    lastSoldDate: string | null;
  }>(
    `SELECT variantKey, grader, grade, price, soldListings, listedCount, fetchedAt,
            lastSoldPrice, lastSoldDate
     FROM graded_prices
     WHERE cardId = ? AND verified = 1 AND price IS NOT NULL AND price > 0
     ORDER BY fetchedAt DESC, variantKey ASC, grader ASC, grade ASC`,
    [cardId]
  );
  // A slab guide far above that slab's own last sale is an extrapolation; the
  // shared contract withholds it, and so does the grading math here.
  const rows = stored.filter(
    (row) =>
      !pricing
        .observationsFromGradedRow(
          { ...row, cardId, verified: 1 },
          {
            game: 'pokemon',
            language: 'en',
            setId: '',
            setName: null,
            catalogId: cardId,
            name: null,
            number: null,
          }
        )
        .some((observation) => observation.flags.contradictedByLastSale)
  );
  const wanted = finishKeyOf(variantKey);
  const sameFinish = rows.filter((row) => finishKeyOf(row.variantKey) === wanted);
  const prices = sameFinish.length > 0 ? sameFinish : finishCount <= 1 ? rows : [];
  // Newest first, so the first row found for a grade is the current guide.
  const newest = (grader: string, grade?: string) =>
    prices.find((row) => row.grader === grader && (grade == null || row.grade === grade)) ?? null;

  const rawRow = newest('ungraded');
  const psa10Row = newest('psa', '10');
  const psa9Row = newest('psa', '9');
  const rawPrice = rawRow?.price ?? null;
  const psa10Price = psa10Row?.price ?? null;
  const psa9Price = psa9Row?.price ?? null;
  const soldListings = psa10Row?.soldListings ?? null;
  const listedCount = psa10Row?.listedCount ?? null;
  const observedAt = (psa10Row ?? rawRow ?? psa9Row)?.fetchedAt ?? null;

  let psa10Pop: number | null = null;
  let psaTotalPop: number | null = null;
  const popRow = await get<{ payload: string; fetchedAt: number | string | null }>(
    `SELECT payload, fetchedAt FROM population_cache
     WHERE cardId = ? ORDER BY fetchedAt DESC LIMIT 1`,
    [cardId]
  );
  if (popRow?.payload) {
    try {
      const parsed = JSON.parse(popRow.payload);
      const psa = parsed?.companies?.psa;
      if (psa) {
        if (Array.isArray(psa.pop) && psa.pop.length >= 10) {
          psa10Pop = Number(psa.pop[9]) || null;
        } else if (psa.grade10 != null) {
          psa10Pop = Number(psa.grade10) || null;
        }
        if (typeof psa.total === 'number') psaTotalPop = psa.total;
      }
    } catch {
      // ignore
    }
  }

  if (rawPrice == null && psa10Price == null && psa9Price == null && psa10Pop == null) {
    return null;
  }

  return {
    rawPrice,
    psa10Price,
    psa9Price,
    gradingFeeEstimate: rawPrice != null ? Math.max(20, rawPrice * 0.15) : 25,
    soldListings,
    listedCount,
    psa10Pop,
    psaTotalPop,
    observedAt,
    populationObservedAt: psa10Pop != null || psaTotalPop != null ? popRow?.fetchedAt : null,
  };
}

async function loadPrediction(cardId: string): Promise<PredictionSignalInput | null> {
  const row = await get<{
    expected_30d_return: number | null;
    expected_90d_return: number | null;
    confidence_score: number | null;
    reliability: string | null;
    forecast_approach: string | null;
    forecast_meta_json: string | null;
  }>(
    `SELECT expected_30d_return, expected_90d_return, confidence_score,
            reliability, forecast_approach, forecast_meta_json
     FROM card_predictions
     WHERE card_id = ? AND run_id = (SELECT MAX(id) FROM prediction_runs)
     LIMIT 1`,
    [cardId]
  );
  if (!row) return null;

  let historicalMae: number | null = null;
  if (row.forecast_meta_json) {
    try {
      const meta = JSON.parse(row.forecast_meta_json);
      if (typeof meta?.mae === 'number') historicalMae = meta.mae;
      else if (typeof meta?.modelMae === 'number') historicalMae = meta.modelMae;
    } catch {
      // ignore
    }
  }

  return {
    expected30dReturn: row.expected_30d_return,
    expected90dReturn: row.expected_90d_return,
    confidence: row.confidence_score,
    reliability: (row.reliability as PredictionSignalInput['reliability']) ?? null,
    historicalMae,
    approach: row.forecast_approach,
  };
}

async function loadPeers(meta: CardMeta, limit = 40): Promise<PeerCard[]> {
  if (!meta.rarity && !meta.setId) return [];
  const rows = await all<{
    cardId: string;
    rarity: string | null;
    setId: string | null;
    current_price: number | null;
    expected_30d_return: number | null;
  }>(
    `SELECT cp.card_id AS cardId,
            COALESCE(NULLIF(TRIM(cm.rarity), ''), cc.rarity) AS rarity,
            cm.setId,
            cp.current_price,
            cp.expected_30d_return
     FROM card_predictions cp
     LEFT JOIN card_mappings cm ON cm.cardId = cp.card_id
     LEFT JOIN catalog_cards cc ON cc.cardId = cp.card_id
     WHERE cp.run_id = (SELECT MAX(id) FROM prediction_runs)
       AND cp.card_id != ?
       AND (cm.setId = ? OR COALESCE(NULLIF(TRIM(cm.rarity), ''), cc.rarity) = ?)
     LIMIT ?`,
    [meta.cardId, meta.setId ?? '', meta.rarity ?? '', limit]
  );

  return rows.map((r) => ({
    cardId: r.cardId,
    rarity: r.rarity,
    setId: r.setId,
    currentPrice: r.current_price,
    // Use prediction expected return as peer momentum proxy when true 30d change unavailable
    change30d: r.expected_30d_return != null ? roundPct(r.expected_30d_return * 100) : null,
  }));
}

function roundPct(n: number): number {
  return Math.round(n * 10) / 10;
}

const CONDITION_LABELS: Record<pricing.RawConditionScope, string> = {
  near_mint: 'Near Mint',
  lightly_played: 'Lightly Played',
  moderately_played: 'Moderately Played',
  heavily_played: 'Heavily Played',
  damaged: 'Damaged',
  mixed: 'Mixed conditions',
  unspecified: 'Condition not stated',
};

/**
 * The quote for the print being analysed: the TCGplayer market mark when one
 * resolves, otherwise the sold guide. Both are named for what they are.
 */
async function referenceQuote(
  cardId: string,
  variantKey: string,
  now: Date,
  cutoff: string | null
): Promise<CardQuote | null> {
  const clock = { now: () => now };
  for (const purpose of ['market_mark', 'sold_guide'] as const) {
    const result = await getCardQuote(
      { game: 'pokemon', cardId, finish: variantKey, purpose, cutoff },
      clock
    );
    if (result && result.quote.status === 'resolved') return result;
  }
  return null;
}

function priceBasisFor(
  print: SelectedPrint,
  history: LoadedHistory,
  reference: CardQuote | null
): ThesisPriceBasis {
  const descriptor = history.feed != null ? pricing.LEGACY_FEEDS[history.feed] : undefined;
  const matching =
    reference != null && reference.quote.basis?.feed === history.feed ? reference : null;
  const asset = matching?.quote.basis?.asset;
  const lastPoint = history.points.length > 0 ? history.points[history.points.length - 1] : null;
  return {
    finish: print.variantKey,
    finishLabel:
      print.finishes.find((f) => finishKeyOf(f.variantKey) === finishKeyOf(print.variantKey))
        ?.label ?? pricing.finishLabel(pricing.parseVariantKey(print.variantKey).finish),
    finishDefaulted: print.finishDefaulted,
    finishes: print.finishes,
    feed: history.feed,
    kind: descriptor?.kind ?? null,
    marketplace: descriptor?.marketplace ?? null,
    condition:
      asset?.kind === 'raw'
        ? CONDITION_LABELS[asset.condition]
        : descriptor
          ? CONDITION_LABELS[descriptor.condition]
          : null,
    observedDay: lastPoint?.date ?? null,
    restatedRowsDropped: history.restatedRowsDropped,
    quote: matching
      ? {
          purpose: matching.quote.purpose,
          line: matching.receipt.line,
          traceRef: matching.quote.traceRef,
        }
      : null,
  };
}

export async function getBuyThesisForCard(
  cardId: string,
  options: BuyThesisOptions = {}
): Promise<BuyThesisResult | null> {
  const print = await selectPrint(cardId, options.variant);
  if (!print) {
    // Allow analysis with minimal meta if predictions exist
    const predOnly = await get<{ card_id: string }>(
      `SELECT card_id FROM card_predictions WHERE card_id = ? LIMIT 1`,
      [cardId]
    );
    if (!predOnly) return null;
  }

  const meta: CardMeta = {
    cardId,
    cardName: print?.lead.cardName || cardId,
    setId: print?.lead.setId,
    setName: print?.lead.setName,
    rarity: print?.lead.rarity,
    cardNumber: print?.lead.cardNumber,
    setReleaseDate: print?.lead.setReleaseDate,
    game: 'pokemon',
  };

  const asOf =
    options.asOf == null
      ? null
      : options.asOf instanceof Date
        ? options.asOf.toISOString()
        : options.asOf;
  // The only clock read for a live analysis; everything below is handed the time.
  const now = new Date();
  const reference = print ? await referenceQuote(cardId, print.variantKey, now, asOf) : null;
  const history = await loadPriceHistory(
    print?.mapping?.uniqueIdentifier ?? null,
    reference?.quote.basis?.feed ?? null
  );
  // Other feeds reporting the same kind of figure for the same print. A sold
  // guide against a market mark is a different basis, not a disagreement.
  const alternateSourceQuotes: DatedPricePoint[] =
    reference != null && reference.quote.basis?.feed === history.feed
      ? reference.quote.feedRange
          .filter((entry) => entry.observationId !== reference.quote.selectedObservationId)
          .map((entry) => ({
            date: entry.observedDay,
            price: pricing.moneyToNumber(entry.amount),
          }))
      : [];

  const graded = await loadGradedContext(
    cardId,
    print?.variantKey ?? 'normal',
    print?.finishes.length ?? 1
  );
  const prediction = await loadPrediction(cardId);
  const peers = await loadPeers(meta);

  const analysis = analyzeBuyThesis({
    meta,
    priceHistory: history.points,
    graded,
    alternateSourceQuotes,
    prediction,
    peers,
    weights: weightsFromEnv(),
    ...(asOf != null ? { asOf } : {}),
  });
  const fallbackPrint: SelectedPrint = print ?? {
    lead: {
      cardId,
      cardName: cardId,
      setId: null,
      setName: null,
      cardNumber: null,
      rarity: null,
      uniqueIdentifier: null,
      variantKey: null,
      setReleaseDate: null,
    },
    mapping: null,
    variantKey: 'normal',
    finishDefaulted: true,
    finishes: [],
  };
  return { ...analysis, priceBasis: priceBasisFor(fallbackPrint, history, reference) };
}

export async function runBuyThesisBacktestForCard(
  cardId: string,
  options: Pick<BuyThesisOptions, 'variant'> = {}
): Promise<BuyThesisBacktestResult | null> {
  const print = await selectPrint(cardId, options.variant);
  if (!print?.mapping?.uniqueIdentifier) return null;
  const mapping = print.mapping;
  const { points } = await loadPriceHistory(mapping.uniqueIdentifier, null);
  if (points.length < 30) return null;

  const meta: CardMeta = {
    cardId,
    cardName: mapping.cardName,
    setId: mapping.setId,
    setName: mapping.setName,
    rarity: mapping.rarity,
    cardNumber: mapping.cardNumber,
    setReleaseDate: mapping.setReleaseDate,
  };

  const result = backtestBuyThesis({
    meta,
    priceHistory: points,
    weights: weightsFromEnv(),
    stepDays: 7,
    minHistoryPoints: 14,
  });

  await persistBacktestSummary(result);
  return result;
}

async function persistBacktestSummary(result: BuyThesisBacktestResult): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      getDb().run(
        `INSERT INTO buy_thesis_backtests (card_id, sample_dates, payload_json, created_at)
         VALUES (?, ?, ?, datetime('now'))`,
        [result.cardId, result.sampleDates, JSON.stringify(result)],
        (err: Error | null) => (err ? reject(err) : resolve())
      );
    });
  } catch {
    // Table may not exist yet in older DBs mid-migration; non-fatal
  }
}

export async function getLatestBuyThesisBacktest(
  cardId: string
): Promise<BuyThesisBacktestResult | null> {
  const row = await get<{ payload_json: string }>(
    `SELECT payload_json FROM buy_thesis_backtests
     WHERE card_id = ? ORDER BY id DESC LIMIT 1`,
    [cardId]
  );
  if (!row?.payload_json) return null;
  try {
    return JSON.parse(row.payload_json) as BuyThesisBacktestResult;
  } catch {
    return null;
  }
}
