import { getDb } from '../db/database';
import { logger } from '../utils/logger';
import { resolveHistoryPointPrice } from '../utils/resolveListingPrice';
import { computePriceChanges as computePriceChangesFromHistory } from './marketAnalyzer';
import { pickPreferredSourceRow, sourceRank } from './topMoversQuality';
import { applyRecordMark, loadRecordMarks, type RecordMark } from './cardDatabase';
import type { QuoteClock } from '../pricing/quoteService';

interface EnrichedCard {
  investmentData?: {
    psaData: {
      population: {
        grade10: number | null;
        grade9: number | null;
        grade8: number | null;
        grade7: number | null;
        total: number | null;
      };
      prices: { grade10: number | null; grade9: number | null; grade8: number | null; raw: number };
      popReport: { lowPop: boolean; grade10Percentage: number; totalSubmissions: number };
      returnRate: number;
      fetchedAt: string | null;
      stale: boolean;
    };
    priceHistory: Array<{ date: string; price: number }>;
    marketAnalysis: {
      trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
      volatility: number;
      priceChange30d: number;
      priceChange90d: number;
      priceChange1y: number;
      isUndervalued: boolean;
      isOvervalued: boolean;
      fairValue: number;
      confidence: number;
    };
    investmentScore: number;
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
    recommendation: 'BUY' | 'HOLD' | 'SELL' | 'WATCH';
  };
}

interface PredictionRow {
  card_id: string;
  current_price: number;
  expected_30d_return: number;
  expected_90d_return: number;
  confidence_score: number;
  risk_score: number;
  category: string;
  suggested_action: string;
}

interface PriceHistoryRow {
  date: string;
  price: number;
  marketPrice: number | null;
}

interface CardMappingRow {
  cardId: string;
  uniqueIdentifier: string;
}

interface GradedLookup {
  grade10: number | null;
  grade9: number | null;
  grade8: number | null;
  raw: number | null;
  fetchedAt: string | null;
}

interface PopulationLookup {
  grade10: number | null;
  grade9: number | null;
  total: number | null;
  fetchedAt: string | null;
}

const GRADED_CACHE_TTL_MS = 15 * 60 * 1000;
let gradedCache: { at: number; data: Map<string, GradedLookup> } = { at: 0, data: new Map() };
let populationCache: { at: number; data: Map<string, PopulationLookup> } = {
  at: 0,
  data: new Map(),
};

async function allRows<T>(sql: string, params: unknown[]): Promise<T[]> {
  const db = getDb();
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows: any[]) => {
      if (err) reject(err);
      else resolve((rows || []) as T[]);
    });
  });
}

/**
 * Real slab prices for a batch of cardIds (from graded_prices). Absent grades
 * stay null — never fabricated zeros.
 */
async function fetchGradedLookups(cardIds: string[]): Promise<Map<string, GradedLookup>> {
  const now = Date.now();
  if (gradedCache.data.size > 0 && now - gradedCache.at < GRADED_CACHE_TTL_MS) {
    return gradedCache.data;
  }
  const map = new Map<string, GradedLookup>();
  const unique = [...new Set(cardIds)];
  const BATCH_SIZE = 100;
  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    const batch = unique.slice(i, i + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');
    const rows = await allRows<{
      cardId: string;
      grader: string;
      grade: string;
      price: number;
      fetchedAt: string;
    }>(
      `SELECT cardId, grader, grade, price, MAX(fetchedAt) as fetchedAt
       FROM graded_prices
       WHERE cardId IN (${placeholders}) AND verified = 1 AND price IS NOT NULL AND price > 0
       GROUP BY cardId, grader, grade`,
      batch
    );
    for (const cardId of unique) {
      map.set(cardId, {
        grade10: null,
        grade9: null,
        grade8: null,
        raw: null,
        fetchedAt: null,
      });
    }
    for (const row of rows) {
      const entry = map.get(row.cardId);
      if (!entry) continue;
      const key = `${row.grader}::${row.grade}`;
      if (key === 'psa::10') entry.grade10 = row.price;
      else if (key === 'psa::9') entry.grade9 = row.price;
      else if (key === 'psa::8') entry.grade8 = row.price;
      else if (row.grader === 'ungraded') entry.raw = row.price;
      if (entry.fetchedAt == null || (row.fetchedAt && row.fetchedAt > entry.fetchedAt)) {
        entry.fetchedAt = row.fetchedAt;
      }
    }
  }
  gradedCache = { at: now, data: map };
  return map;
}

/**
 * Real PSA population census for a batch of cardIds. Only valid payloads with
 * a 10-element positional array (or an explicit grade10) are accepted.
 */
async function fetchPopulationLookups(cardIds: string[]): Promise<Map<string, PopulationLookup>> {
  const now = Date.now();
  if (populationCache.data.size > 0 && now - populationCache.at < GRADED_CACHE_TTL_MS) {
    return populationCache.data;
  }
  const map = new Map<string, PopulationLookup>();
  const unique = [...new Set(cardIds)];
  const BATCH_SIZE = 100;
  for (let i = 0; i < unique.length; i += BATCH_SIZE) {
    const batch = unique.slice(i, i + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');
    const rows = await allRows<{ cardId: string; payload: string; fetchedAt: number }>(
      `SELECT cardId, payload, MAX(fetchedAt) as fetchedAt
       FROM population_cache
       WHERE cardId IN (${placeholders})
       GROUP BY cardId`,
      batch
    );
    for (const cardId of unique) {
      map.set(cardId, { grade10: null, grade9: null, total: null, fetchedAt: null });
    }
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.payload);
        const psa = parsed?.companies?.psa;
        if (!psa) continue;
        let grade10: number | null = null;
        let grade9: number | null = null;
        if (Array.isArray(psa.pop)) {
          const arr = psa.pop.map((v: unknown) => Number(v));
          if (arr.length >= 10 && arr.every((v: number) => Number.isFinite(v))) {
            grade10 = arr[9];
            grade9 = arr[8];
          }
        } else {
          if (psa.grade10 != null) grade10 = Number(psa.grade10) || null;
          if (psa.grade9 != null) grade9 = Number(psa.grade9) || null;
        }
        const total = typeof psa.total === 'number' ? psa.total : null;
        if (grade10 == null && grade9 == null && total == null) continue;
        const existing = map.get(row.cardId);
        if (!existing) continue;
        existing.grade10 = grade10;
        existing.grade9 = grade9;
        existing.total = total;
        existing.fetchedAt = new Date(row.fetchedAt).toISOString();
      } catch {
        // skip malformed payloads
      }
    }
  }
  populationCache = { at: now, data: map };
  return map;
}

function mapCategoryToFlags(category: string): { isUndervalued: boolean; isOvervalued: boolean } {
  switch (category) {
    case 'strong_buy':
    case 'recovery':
      return { isUndervalued: true, isOvervalued: false };
    case 'avoid':
    case 'downtrend':
      return { isUndervalued: false, isOvervalued: true };
    default:
      return { isUndervalued: false, isOvervalued: false };
  }
}

function mapReturnToTrend(expected30dReturn: number): 'BULLISH' | 'BEARISH' | 'NEUTRAL' {
  if (expected30dReturn > 10) return 'BULLISH';
  if (expected30dReturn < -10) return 'BEARISH';
  return 'NEUTRAL';
}

function mapRiskScoreToLevel(riskScore: number): 'LOW' | 'MEDIUM' | 'HIGH' {
  if (riskScore < 40) return 'LOW';
  if (riskScore <= 70) return 'MEDIUM';
  return 'HIGH';
}

function mapSuggestedAction(action: string): 'BUY' | 'HOLD' | 'SELL' | 'WATCH' {
  const upper = action?.toUpperCase() || '';
  if (upper === 'BUY' || upper === 'STRONG BUY') return 'BUY';
  if (upper === 'SELL' || upper === 'AVOID') return 'SELL';
  if (upper === 'HOLD') return 'HOLD';
  return 'WATCH';
}

type DailyQuoteRow = {
  date: string;
  source: string;
  price?: number | null;
  marketPrice?: number | null;
  lowPrice?: number | null;
  highPrice?: number | null;
};

/**
 * One quote per calendar day. Same-day feeds keep the preferred source
 * (catalog over a frozen tcgcsv carry-forward), never the higher dollar amount.
 */
export function collapsePreferredDailyQuotes(rows: DailyQuoteRow[]): PriceHistoryRow[] {
  const byDate = new Map<string, DailyQuoteRow[]>();
  for (const row of rows) {
    const date = row.date.includes('T') ? row.date.split('T')[0] : row.date;
    const group = byDate.get(date);
    if (group) group.push(row);
    else byDate.set(date, [row]);
  }

  const series: PriceHistoryRow[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const best = pickPreferredSourceRow(byDate.get(date) || []);
    if (!best) continue;
    const repaired = resolveHistoryPointPrice(best);
    if (repaired <= 0) continue;
    series.push({ date, price: repaired, marketPrice: repaired });
  }
  return series;
}

/**
 * Latest display price per card. Each variant keeps its preferred source,
 * then the strongest of those variant quotes is the browse price.
 */
export function pickPreferredSnapshotPrices(
  rows: Array<DailyQuoteRow & { cardId: string; uniqueIdentifier: string }>
): Map<string, number> {
  const byVariant = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.cardId}||${row.uniqueIdentifier}`;
    const existing = byVariant.get(key);
    if (!existing || pickPreferredSourceRow([existing, row]) === row) {
      byVariant.set(key, row);
    }
  }

  const prices = new Map<string, number>();
  for (const row of byVariant.values()) {
    const resolved = resolveHistoryPointPrice(row);
    if (resolved <= 0) continue;
    const existing = prices.get(row.cardId) || 0;
    if (resolved > existing) prices.set(row.cardId, resolved);
  }
  return prices;
}

function computeVolatilityLocal(prices: number[]): number {
  if (prices.length < 7) return 0.1;
  const logReturns: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0 && prices[i] > 0) {
      logReturns.push(Math.log(prices[i] / prices[i - 1]));
    }
  }
  if (logReturns.length === 0) return 0.1;
  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance = logReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / logReturns.length;
  return Math.sqrt(variance) * Math.sqrt(30);
}

function computeFairValue(prices: number[]): number {
  if (prices.length === 0) return 0;
  const recent = prices.slice(-30);
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

/**
 * Fetches card_mappings rows for the given card IDs, returning a map of cardId -> uniqueIdentifier.
 * Prefers premium printings when a card has multiple variant mappings.
 */
async function fetchCardMappings(cardIds: string[]): Promise<Map<string, string>> {
  const db = getDb();
  const map = new Map<string, string>();

  if (cardIds.length === 0) return map;

  const variantRank = (variantKey?: string | null): number => {
    const key = (variantKey || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (key.includes('1steditionholofoil')) return 100;
    if (key.includes('1stedition')) return 90;
    if (key === 'holofoil') return 80;
    if (key.includes('unlimitedholofoil')) return 70;
    if (key.includes('reverse')) return 60;
    if (key === 'normal' || key === 'unlimited') return 40;
    return 10;
  };

  const BATCH_SIZE = 50;
  for (let i = 0; i < cardIds.length; i += BATCH_SIZE) {
    const batch = cardIds.slice(i, i + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');

    const rows: Array<CardMappingRow & { variantKey?: string | null }> = await new Promise(
      (resolve, reject) => {
        db.all(
          `SELECT cardId, uniqueIdentifier, variantKey FROM card_mappings
           WHERE cardId IN (${placeholders})`,
          batch,
          (err, rows: any[]) => {
            if (err) return reject(err);
            resolve(rows || []);
          }
        );
      }
    );

    const best = new Map<string, { uniqueIdentifier: string; rank: number }>();
    for (const row of rows) {
      if (!row.cardId || !row.uniqueIdentifier) continue;
      const rank = variantRank(row.variantKey);
      const existing = best.get(row.cardId);
      if (!existing || rank > existing.rank) {
        best.set(row.cardId, { uniqueIdentifier: row.uniqueIdentifier, rank });
      }
    }
    for (const [cardId, entry] of best) {
      map.set(cardId, entry.uniqueIdentifier);
    }
  }

  return map;
}

/**
 * Latest repaired snapshot price per cardId (across all variant mappings).
 */
async function fetchLatestSnapshots(cardIds: string[]): Promise<Map<string, number>> {
  const db = getDb();
  const map = new Map<string, number>();
  if (cardIds.length === 0) return map;

  const BATCH_SIZE = 50;
  for (let i = 0; i < cardIds.length; i += BATCH_SIZE) {
    const batch = cardIds.slice(i, i + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');

    const rows: Array<{
      cardId: string;
      uniqueIdentifier: string;
      source: string;
      marketPrice: number | null;
      lowPrice: number | null;
      highPrice: number | null;
      date: string;
    }> = await new Promise((resolve, reject) => {
      db.all(
        `SELECT cm.cardId, cm.uniqueIdentifier, ph.source, ph.marketPrice, ph.lowPrice, ph.highPrice, ph.date
         FROM price_history ph
         JOIN card_mappings cm ON cm.uniqueIdentifier = ph.uniqueIdentifier
         WHERE cm.cardId IN (${placeholders})
           AND ph.source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
           AND ph.marketPrice IS NOT NULL
           AND ph.marketPrice > 0
           AND (cm.cardId, ph.date) IN (
             SELECT cm2.cardId, MAX(ph2.date)
             FROM price_history ph2
             JOIN card_mappings cm2 ON cm2.uniqueIdentifier = ph2.uniqueIdentifier
             WHERE cm2.cardId IN (${placeholders})
               AND ph2.source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
               AND ph2.marketPrice IS NOT NULL
               AND ph2.marketPrice > 0
             GROUP BY cm2.cardId
           )`,
        [...batch, ...batch],
        (err, rows: any[]) => {
          if (err) return reject(err);
          resolve(rows || []);
        }
      );
    });

    for (const [cardId, price] of pickPreferredSnapshotPrices(rows)) {
      const existing = map.get(cardId) || 0;
      if (price > existing) map.set(cardId, price);
    }
  }

  return map;
}

/**
 * Fetches latest predictions for the given card IDs from the most recent prediction run.
 */
async function fetchLatestPredictions(cardIds: string[]): Promise<Map<string, PredictionRow>> {
  const db = getDb();
  const map = new Map<string, PredictionRow>();

  if (cardIds.length === 0) return map;

  const BATCH_SIZE = 50;
  for (let i = 0; i < cardIds.length; i += BATCH_SIZE) {
    const batch = cardIds.slice(i, i + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');

    const rows: PredictionRow[] = await new Promise((resolve, reject) => {
      db.all(
        `SELECT card_id, current_price, expected_30d_return, expected_90d_return,
                confidence_score, risk_score, category, suggested_action
         FROM card_predictions
         WHERE card_id IN (${placeholders})
           AND run_id = (SELECT MAX(id) FROM prediction_runs)`,
        batch,
        (err, rows: any[]) => {
          if (err) return reject(err);
          resolve(rows || []);
        }
      );
    });

    for (const row of rows) {
      map.set(row.card_id, row);
    }
  }

  return map;
}

/**
 * Fetches price history for a batch of uniqueIdentifiers.
 */
async function fetchPriceHistories(identifiers: string[]): Promise<Map<string, PriceHistoryRow[]>> {
  const db = getDb();
  const map = new Map<string, PriceHistoryRow[]>();

  if (identifiers.length === 0) return map;

  const BATCH_SIZE = 50;
  for (let i = 0; i < identifiers.length; i += BATCH_SIZE) {
    const batch = identifiers.slice(i, i + BATCH_SIZE);
    const placeholders = batch.map(() => '?').join(',');

    const rows: Array<{
      uniqueIdentifier: string;
      date: string;
      price: number;
      marketPrice: number | null;
      lowPrice: number | null;
      highPrice: number | null;
      source: string;
    }> = await new Promise((resolve, reject) => {
      db.all(
        `SELECT uniqueIdentifier, date, price, marketPrice, lowPrice, highPrice, source
           FROM price_history
           WHERE uniqueIdentifier IN (${placeholders})
             AND source IN ('tcgcsv', 'tcgdex', 'catalog_fallback')
           ORDER BY date ASC`,
        batch,
        (err, rows: any[]) => {
          if (err) return reject(err);
          resolve(rows || []);
        }
      );
    });

    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      const existing = grouped.get(row.uniqueIdentifier) || [];
      existing.push(row);
      grouped.set(row.uniqueIdentifier, existing);
    }
    for (const [uniqueIdentifier, series] of grouped) {
      map.set(uniqueIdentifier, collapsePreferredDailyQuotes(series));
    }
  }

  return map;
}

/**
 * Enriches an array of PokemonCard objects with investmentData from the backend database.
 * Cards that don't have a matching prediction or price history will not be enriched.
 */
export async function enrichCardsWithInvestmentData<T extends { id?: string; cardId?: string }>(
  cards: T[],
  options?: { clock?: QuoteClock }
): Promise<(T & { investmentData?: EnrichedCard['investmentData'] })[]> {
  if (cards.length === 0) return cards;

  // Extract card IDs (PokemonCard uses `id`, local DB cards use `cardId`)
  const cardIds = cards.map((c) => (c as any).id || (c as any).cardId).filter(Boolean) as string[];

  if (cardIds.length === 0) return cards;

  try {
    // 1. Fetch card mappings to get uniqueIdentifiers
    const mappings = await fetchCardMappings(cardIds);

    // 2. Fetch latest predictions
    const predictions = await fetchLatestPredictions(cardIds);

    // 3. Fetch price histories for cards that have mappings
    const uniqueIdentifiers = [...new Set(mappings.values())];
    const priceHistories = await fetchPriceHistories(uniqueIdentifiers);
    const latestSnapshots = await fetchLatestSnapshots(cardIds);

    // The price a list shows is the default-finish market mark, exactly as
    // /api/quotes resolves it. Catalog records already carry it; every other
    // card (a live API record) gets it from the same loader. Nothing here
    // picks the dearest variant.
    let marks = new Map<string, RecordMark>();
    try {
      marks = await loadRecordMarks(
        cards
          .filter((c) => !(c as { marketQuote?: unknown }).marketQuote)
          .map((c) => (c as any).id || (c as any).cardId)
          .filter(Boolean) as string[],
        options?.clock
      );
    } catch (error) {
      logger.warn('Quote marks unavailable; list prices are left as the records carry them', {
        error: (error as Error).message,
      });
    }
    const withDisplayPrice = (card: T, cardId: string): T => {
      if ((card as { marketQuote?: unknown }).marketQuote) return card;
      const mark = marks.get(cardId);
      return mark ? applyRecordMark(card, mark) : card;
    };

    // 4. Fetch real graded prices + population census (batched)
    const gradedLookups = await fetchGradedLookups(cardIds);
    const populationLookups = await fetchPopulationLookups(cardIds);

    // 4. Enrich each card
    return cards.map((card) => {
      const cardId = (card as any).id || (card as any).cardId;
      if (!cardId) return card;

      const prediction = predictions.get(cardId);
      const uniqueId = mappings.get(cardId);
      const priceHistory = uniqueId ? priceHistories.get(uniqueId) || [] : [];
      const latestSnapshot =
        latestSnapshots.get(cardId) ||
        (priceHistory.length > 0 ? priceHistory[priceHistory.length - 1].price : 0);

      // If no prediction and no price history, skip enrichment
      if (!prediction && priceHistory.length === 0) return withDisplayPrice(card, cardId);

      // Build marketAnalysis from prediction + price data
      const prices = priceHistory.map((p) => p.price).filter((p) => p > 0);
      const changes = computePriceChangesFromHistory(
        priceHistory.map((point) => ({
          date: point.date,
          price: point.price,
          marketPrice: point.marketPrice ?? point.price,
        }))
      );
      const change30d = changes.change30d ?? 0;
      const change90d = changes.change90d ?? 0;
      const change1y = changes.change1y ?? 0;
      const volatility = computeVolatilityLocal(prices);
      const fairValue = computeFairValue(prices);

      const category = prediction?.category || '';
      const expected30dReturn = prediction?.expected_30d_return || 0;
      const { isUndervalued, isOvervalued } = mapCategoryToFlags(category);

      const graded = gradedLookups.get(cardId);
      const pop = populationLookups.get(cardId);
      const grade10 = pop?.grade10 ?? null;
      const total = pop?.total ?? null;
      const grade10Percentage =
        grade10 != null && total != null && total > 0 ? (grade10 / total) * 100 : 0;
      const lowPop =
        grade10 != null && total != null && grade10 > 0 && grade10 < 500 && grade10Percentage < 5;
      const psaFetchedAt = graded?.fetchedAt ?? pop?.fetchedAt ?? null;
      const psaStale =
        psaFetchedAt != null
          ? Date.now() - new Date(psaFetchedAt).getTime() > 12 * 60 * 60 * 1000
          : false;

      const investmentData: EnrichedCard['investmentData'] = {
        psaData: {
          population: {
            grade10: grade10 != null && grade10 > 0 ? grade10 : null,
            grade9: pop?.grade9 != null && pop.grade9 > 0 ? pop.grade9 : null,
            grade8: null,
            grade7: null,
            total: total != null && total > 0 ? total : null,
          },
          prices: {
            grade10: graded?.grade10 ?? null,
            grade9: graded?.grade9 ?? null,
            grade8: graded?.grade8 ?? null,
            raw: prediction?.current_price || latestSnapshot || 0,
          },
          popReport: {
            lowPop,
            grade10Percentage,
            totalSubmissions: total ?? 0,
          },
          returnRate: 0,
          fetchedAt: psaFetchedAt,
          stale: psaStale,
        },
        priceHistory: priceHistory.map((p) => ({ date: p.date, price: p.price })),
        marketAnalysis: {
          trend: mapReturnToTrend(expected30dReturn),
          volatility,
          priceChange30d: change30d,
          priceChange90d: change90d,
          priceChange1y: change1y,
          isUndervalued,
          isOvervalued,
          fairValue,
          confidence: prediction?.confidence_score || 50,
        },
        investmentScore: prediction?.confidence_score || 50,
        riskLevel: mapRiskScoreToLevel(prediction?.risk_score || 50),
        recommendation: mapSuggestedAction(prediction?.suggested_action || 'WATCH'),
      };

      return { ...withDisplayPrice(card, cardId), investmentData };
    });
  } catch (error) {
    logger.error('Error enriching cards with investment data:', error);
    // Return cards without enrichment on error
    return cards;
  }
}
