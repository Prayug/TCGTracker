import { cost } from '@tcgtracker/shared';
import { getDb } from '../db/database';
import { blendSlabMarketMark } from './slabMarketMark';
import { expectedPcFinishFamily, type PcFinishFamily } from './priceChartingClient';
import {
  getUsdRawPriceForCard,
  getUsdRawPricesForCards,
  isCardmarketVariant,
  type UsdRawPrice,
} from './usdRawPrice';
import { scoreLiquidity, type LiquidityTier } from './liquidityScore';
import { normalizeVariantKey } from '../utils/normalizeVariantKey';

export interface GradedSpreadRow {
  cardId: string;
  cardName: string | null;
  setId: string | null;
  setName: string | null;
  grader: string;
  grade: string;
  gradedPrice: number;
  rawPrice: number | null;
  /** Where rawPrice came from (canonical feed tag, or `pricecharting`). */
  rawSource?: string | null;
  premium: number | null;
  premiumPct: number | null;
  soldListings: number;
  fetchedAt: string | null;
  verified?: boolean;
  stale?: boolean;
  ageHours?: number | null;
  /**
   * Profit from buying the raw copy at market, grading it with this row's
   * grader and selling it at this row's grade, after every cost (shared cost
   * engine defaults). null when a price is missing or the grader has no fee
   * schedule on file: another grader's fee is never substituted.
   */
  netAfterFee?: number | null;
  /** Estimated service fee plus insurance for this grader. null: no schedule. */
  gradingFee?: number | null;
  matchScore?: number | null;
  historyPoints?: number | null;
  liquidityScore?: number | null;
  liquidityTier?: LiquidityTier | null;
  liquidityLabel?: string | null;
}

const GRADED_STALE_HOURS = 12;

function ageHoursFromFetchedAt(fetchedAt: string | null | undefined): number | null {
  if (!fetchedAt) return null;
  const ms = new Date(fetchedAt.endsWith('Z') ? fetchedAt : `${fetchedAt}Z`).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((Date.now() - ms) / 3600000));
}

function freshness(fetchedAt: string | null | undefined, verified?: number | null) {
  const ageHours = ageHoursFromFetchedAt(fetchedAt);
  return {
    verified: verified == null ? undefined : Number(verified) === 1,
    ageHours,
    stale: ageHours != null ? ageHours >= GRADED_STALE_HOURS : undefined,
  };
}

/**
 * Fee and net profit for one graded row, from the shared cost engine. Pure.
 * The fee schedule is looked up by the row's own grader.
 */
export function spreadEconomics(input: {
  grader: string;
  grade: string;
  gradedPrice: number;
  rawPrice: number | null;
  /**
   * Value declared on the submission. Left out, it is this row's own price;
   * pass the grader's best price on the card so a lower grade pays the fee
   * tier the card would actually be submitted under.
   */
  declaredValue?: number | null;
}): { gradingFee: number | null; netAfterFee: number | null } {
  if (
    input.rawPrice == null ||
    !(input.rawPrice > 0) ||
    !(input.gradedPrice > 0) ||
    // A figure outside the engine's exact range is a bad row, not a price.
    !cost.isWorkableDollars(input.rawPrice) ||
    !cost.isWorkableDollars(input.gradedPrice) ||
    (input.declaredValue != null && !cost.isWorkableDollars(input.declaredValue))
  ) {
    return { gradingFee: null, netAfterFee: null };
  }
  const rawCents = cost.toCents(input.rawPrice);
  const gradedCents = cost.toCents(input.gradedPrice);
  const declaredCents =
    input.declaredValue != null && input.declaredValue > 0
      ? Math.max(cost.toCents(input.declaredValue), gradedCents)
      : gradedCents;
  const { result, input: built } = cost.quoteGradeDecision({
    position: 'prospective',
    grader: input.grader,
    paidPriceCents: rawCents,
    rawPriceCents: rawCents,
    outcomes: [
      {
        key: input.grade,
        label: `${input.grader.toUpperCase()} ${input.grade}`,
        salePriceCents: gradedCents,
      },
    ],
    declaredValueCents: declaredCents,
  });
  const flat = cost.gradingCostFor(built.grading, null);
  return {
    gradingFee:
      flat.serviceFeeCents == null
        ? null
        : cost.fromCents(flat.serviceFeeCents + (flat.insuranceCents ?? 0)),
    netAfterFee: cost.fromCentsOrNull(result.outcomes[0].gradeProfitCents),
  };
}

function withFeeNet(row: GradedSpreadRow, declaredValue?: number | null): GradedSpreadRow {
  return withLiquidity({ ...row, ...spreadEconomics({ ...row, declaredValue }) });
}

function withLiquidity(row: GradedSpreadRow): GradedSpreadRow {
  const liq = scoreLiquidity({
    soldListings: row.soldListings,
    verified: row.verified,
    stale: row.stale,
    ageHours: row.ageHours,
    matchScore: row.matchScore,
    historyPoints: row.historyPoints,
  });
  return {
    ...row,
    liquidityScore: liq.score,
    liquidityTier: liq.tier,
    liquidityLabel: liq.label,
  };
}

export interface GradedSpreadSummary {
  cardId: string;
  cardName: string | null;
  rawPrice: number | null;
  spreads: GradedSpreadRow[];
  psa10PremiumPct: number | null;
  bestPremiumPct: number | null;
}

const all = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve((rows || []) as T[]);
    });
  });

interface PsaTenRow {
  cardId: string;
  cardName: string | null;
  setId: string | null;
  setName: string | null;
  grader: string;
  grade: string;
  variantKey: string | null;
  gradedPrice: number;
  soldListings: number;
  fetchedAt: string | null;
  verified: number | null;
  lastSoldDate?: string | null;
  lastSoldPrice?: number | null;
}

/** PriceCharting guide, or the last real sale when the guide runs far above it. */
const slabPriceOf = (r: {
  gradedPrice: number;
  lastSoldDate?: string | null;
  lastSoldPrice?: number | null;
}): number =>
  blendSlabMarketMark({
    soldGuide: r.gradedPrice,
    lastSoldDate: r.lastSoldDate,
    lastSoldPrice: r.lastSoldPrice,
  }).mark;

const slabFamily = (variantKey?: string | null): PcFinishFamily =>
  expectedPcFinishFamily(variantKey || 'normal');

const slabRowKey = (r: { cardId: string; variantKey?: string | null }): string =>
  `${r.cardId}::${slabFamily(r.variantKey)}`;

const VARIANT_PREFERENCE = ['normal', 'holofoil', 'unlimited', 'unlimitedholofoil'];

/**
 * graded_prices keeps one copy of a slab quote per finish (normal, holofoil,
 * cardmarket, …) even when they all come from the same PriceCharting page.
 * Keep one row per card and print family: verified first, then freshest,
 * then the plain finish. Cardmarket finishes are never their own slab.
 */
export function dedupeSlabRowsByCard<
  T extends {
    cardId: string;
    variantKey?: string | null;
    verified: number | null;
    fetchedAt: string | null;
  },
>(rows: T[]): T[] {
  const best = new Map<string, T>();
  const rank = (r: T): number => {
    const i = VARIANT_PREFERENCE.indexOf((r.variantKey || 'normal').toLowerCase());
    return i === -1 ? VARIANT_PREFERENCE.length : i;
  };
  for (const r of rows) {
    if (isCardmarketVariant(r.variantKey)) continue;
    const key = slabRowKey(r);
    const prev = best.get(key);
    if (!prev) {
      best.set(key, r);
      continue;
    }
    const pv = Number(prev.verified) === 1;
    const rv = Number(r.verified) === 1;
    if (rv !== pv) {
      if (rv) best.set(key, r);
      continue;
    }
    const pf = prev.fetchedAt || '';
    const rf = r.fetchedAt || '';
    if (rf.slice(0, 10) !== pf.slice(0, 10)) {
      if (rf > pf) best.set(key, r);
      continue;
    }
    if (rank(r) < rank(prev)) best.set(key, r);
  }
  // Keep the incoming order (callers sort by price or premium afterwards).
  const kept = new Set(best.values());
  return rows.filter((r) => kept.has(r));
}

async function rawPricesForSlabRows(
  rows: Array<{ cardId: string; variantKey?: string | null }>
): Promise<Map<string, UsdRawPrice>> {
  const out = new Map<string, UsdRawPrice>();
  const byFamily = new Map<PcFinishFamily, string[]>();
  for (const r of rows) {
    const fam = slabFamily(r.variantKey);
    const list = byFamily.get(fam);
    if (list) list.push(r.cardId);
    else byFamily.set(fam, [r.cardId]);
  }
  for (const [family, ids] of byFamily) {
    const prices = await getUsdRawPricesForCards(ids, { family });
    for (const [cardId, price] of prices) out.set(`${cardId}::${family}`, price);
  }
  return out;
}

/**
 * Graded vs raw market spreads for a card (PSA/CGC/BGS premiums).
 */
export async function getGradedSpreadsForCard(
  cardId: string,
  variant?: string
): Promise<GradedSpreadSummary> {
  const variantKey = normalizeVariantKey(variant);
  const graded = await all<{
    cardId: string;
    cardName: string | null;
    setId: string | null;
    setName: string | null;
    grader: string;
    grade: string;
    price: number;
    soldListings: number;
    fetchedAt: string | null;
    verified: number | null;
    lastSoldDate: string | null;
    lastSoldPrice: number | null;
  }>(
    `SELECT cardId, cardName, setId, setName, grader, grade, price, soldListings, fetchedAt,
            lastSoldDate, lastSoldPrice, COALESCE(verified, 0) AS verified
     FROM graded_prices
     WHERE cardId = ? AND variantKey = ? AND price IS NOT NULL AND price > 0
     ORDER BY grader, CAST(grade AS REAL) DESC`,
    [cardId, variantKey]
  );

  const raw = await getUsdRawPriceForCard(cardId, { family: slabFamily(variantKey) });
  const rawPrice = raw?.price ?? null;

  // One submission declares one value: the grader's best price on this card.
  const bestByGrader = new Map<string, number>();
  for (const g of graded) {
    const price = slabPriceOf({ ...g, gradedPrice: g.price });
    bestByGrader.set(g.grader, Math.max(bestByGrader.get(g.grader) ?? 0, price));
  }

  const spreads: GradedSpreadRow[] = graded.map((g) => {
    const gradedPrice = slabPriceOf({ ...g, gradedPrice: g.price });
    const premium = rawPrice && rawPrice > 0 ? gradedPrice - rawPrice : null;
    const premiumPct =
      rawPrice && rawPrice > 0 && premium !== null ? (premium / rawPrice) * 100 : null;
    const fresh = freshness(g.fetchedAt, g.verified);
    return withFeeNet(
      {
        cardId: g.cardId,
        cardName: g.cardName,
        setId: g.setId,
        setName: g.setName,
        grader: g.grader,
        grade: g.grade,
        gradedPrice,
        rawPrice,
        rawSource: raw?.source ?? null,
        premium,
        premiumPct,
        soldListings: g.soldListings ?? 0,
        fetchedAt: g.fetchedAt,
        ...fresh,
      },
      bestByGrader.get(g.grader)
    );
  });

  const psa10 = spreads.find((s) => s.grader.toUpperCase() === 'PSA' && String(s.grade) === '10');
  const bestPremiumPct = spreads.reduce<number | null>((best, s) => {
    if (s.premiumPct == null) return best;
    if (best == null || s.premiumPct > best) return s.premiumPct;
    return best;
  }, null);

  return {
    cardId,
    cardName: graded[0]?.cardName ?? null,
    rawPrice,
    spreads,
    psa10PremiumPct: psa10?.premiumPct ?? null,
    bestPremiumPct,
  };
}

/**
 * Top PSA 10 premiums across the graded_prices table (cards with raw quotes).
 */
export async function getTopGradedPremiums(
  limit = 50,
  options?: { tradeableOnly?: boolean }
): Promise<GradedSpreadRow[]> {
  const rows = await all<PsaTenRow & { matchScore: number | null; historyPoints: number | null }>(
    `SELECT
       gp.cardId, gp.cardName, gp.setId, gp.setName, gp.grader, gp.grade, gp.variantKey,
       gp.price AS gradedPrice, gp.soldListings, gp.fetchedAt, gp.lastSoldDate, gp.lastSoldPrice,
       COALESCE(gp.verified, 0) AS verified,
       gp.matchScore,
       (
         SELECT COUNT(DISTINCT gph.date) FROM graded_price_history gph
         WHERE gph.cardId = gp.cardId AND COALESCE(gph.variantKey, 'normal') = COALESCE(gp.variantKey, 'normal') AND UPPER(gph.grader) = 'PSA' AND gph.grade = '10'
       ) AS historyPoints
     FROM graded_prices gp
     WHERE UPPER(gp.grader) = 'PSA' AND gp.grade = '10'
       AND gp.price IS NOT NULL AND gp.price > 0
     ORDER BY gp.price DESC
     LIMIT ?`,
    // Every finish of a card carries its own copy of the same slab quote, so
    // over-fetch before collapsing to one row per card.
    [Math.min(limit * 12, 2400)]
  );

  const deduped = dedupeSlabRowsByCard(rows);
  const raws = await rawPricesForSlabRows(deduped);

  let mapped = deduped
    .map((r) => {
      const raw = raws.get(slabRowKey(r));
      if (!raw) return null;
      const gradedPrice = slabPriceOf(r);
      const premium = gradedPrice - raw.price;
      const premiumPct = (premium / raw.price) * 100;
      const fresh = freshness(r.fetchedAt, r.verified);
      return withFeeNet({
        cardId: r.cardId,
        cardName: r.cardName,
        setId: r.setId,
        setName: r.setName,
        grader: r.grader,
        grade: r.grade,
        gradedPrice,
        rawPrice: raw.price,
        rawSource: raw.source,
        premium,
        premiumPct,
        soldListings: r.soldListings ?? 0,
        fetchedAt: r.fetchedAt,
        matchScore: r.matchScore,
        historyPoints: r.historyPoints,
        ...fresh,
      });
    })
    .filter((r): r is GradedSpreadRow => r != null)
    .sort((a, b) => (b.premiumPct ?? 0) - (a.premiumPct ?? 0));

  if (options?.tradeableOnly) {
    const tradeable = mapped.filter((r) => (r.liquidityScore ?? 0) >= 45);
    if (tradeable.length > 0) mapped = tradeable;
  }

  return mapped.slice(0, limit);
}

/**
 * PSA 10 spreads for a batch of card ids (watchlist / vault glue).
 */
export async function getPsa10SpreadsForCards(cardIds: string[]): Promise<GradedSpreadRow[]> {
  const ids = [...new Set(cardIds.map((id) => String(id).trim()).filter(Boolean))].slice(0, 100);
  if (ids.length === 0) return [];

  const placeholders = ids.map(() => '?').join(',');
  const rows = await all<PsaTenRow>(
    `SELECT
       gp.cardId, gp.cardName, gp.setId, gp.setName, gp.grader, gp.grade, gp.variantKey,
       gp.price AS gradedPrice, gp.soldListings, gp.fetchedAt, gp.lastSoldDate, gp.lastSoldPrice,
       COALESCE(gp.verified, 0) AS verified
     FROM graded_prices gp
     WHERE UPPER(gp.grader) = 'PSA' AND gp.grade = '10'
       AND gp.price IS NOT NULL AND gp.price > 0
       AND gp.cardId IN (${placeholders})`,
    ids
  );

  const deduped = dedupeSlabRowsByCard(rows);
  const raws = await rawPricesForSlabRows(deduped);

  return deduped.map((r) => {
    const raw = raws.get(slabRowKey(r)) ?? null;
    const rawPrice = raw ? raw.price : null;
    const gradedPrice = slabPriceOf(r);
    const premium = rawPrice != null ? gradedPrice - rawPrice : null;
    const premiumPct = rawPrice != null && premium != null ? (premium / rawPrice) * 100 : null;
    const fresh = freshness(r.fetchedAt, r.verified);
    return withFeeNet({
      cardId: r.cardId,
      cardName: r.cardName,
      setId: r.setId,
      setName: r.setName,
      grader: r.grader,
      grade: r.grade,
      gradedPrice,
      rawPrice,
      rawSource: raw?.source ?? null,
      premium,
      premiumPct,
      soldListings: r.soldListings ?? 0,
      fetchedAt: r.fetchedAt,
      ...fresh,
    });
  });
}

export interface PremiumMoverRow {
  cardId: string;
  cardName: string | null;
  setId: string | null;
  setName: string | null;
  gradedPrice: number;
  rawPrice: number;
  premiumPct: number;
  premiumPctPrev: number;
  premiumPctDelta: number;
  days: number;
  soldListings: number;
  verified: boolean;
  stale: boolean;
  ageHours: number | null;
  direction: 'expanding' | 'compressing';
  liquidityScore?: number;
  liquidityTier?: LiquidityTier;
  liquidityLabel?: string;
}

/**
 * PSA 10 premium % change over `days` (graded history vs raw history).
 */
const PREMIUM_MOVERS_TTL_MS = 5 * 60 * 1000;
const premiumMoversCache = new Map<string, { expiresAt: number; rows: PremiumMoverRow[] }>();

export async function getTopPremiumMovers(options?: {
  days?: number;
  limit?: number;
}): Promise<PremiumMoverRow[]> {
  const days = Math.min(Math.max(options?.days ?? 30, 7), 90);
  const limit = Math.min(Math.max(options?.limit ?? 12, 1), 50);
  const cacheKey = `${days}:${limit}`;
  const cached = premiumMoversCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.rows;
  }
  const lookback = `-${days} days`;

  // Set-based joins instead of per-row correlated subqueries on large history tables.
  const rows = await all<{
    cardId: string;
    cardName: string | null;
    setId: string | null;
    setName: string | null;
    gradedNow: number;
    gradedPrev: number | null;
    soldListings: number;
    fetchedAt: string | null;
    verified: number | null;
    matchScore: number | null;
    historyPoints: number | null;
    rawNow: number | null;
    rawPrev: number | null;
  }>(
    `WITH psa10 AS (
       SELECT
         gp.cardId,
         gp.cardName,
         gp.setId,
         gp.setName,
         gp.price AS gradedNow,
         COALESCE(gp.soldListings, 0) AS soldListings,
         gp.fetchedAt,
         COALESCE(gp.verified, 0) AS verified,
         gp.matchScore,
         COALESCE(gp.variantKey, 'normal') AS variantKey
       FROM graded_prices gp
       WHERE UPPER(gp.grader) = 'PSA' AND gp.grade = '10'
         AND gp.price IS NOT NULL AND gp.price > 0
         AND COALESCE(gp.verified, 0) = 1
     ),
     graded_prev AS (
       SELECT
         gph.cardId,
         COALESCE(gph.variantKey, 'normal') AS variantKey,
         gph.price,
         ROW_NUMBER() OVER (
           PARTITION BY gph.cardId, COALESCE(gph.variantKey, 'normal')
           ORDER BY gph.date DESC
         ) AS rn
       FROM graded_price_history gph
       WHERE UPPER(gph.grader) = 'PSA' AND gph.grade = '10'
         AND gph.price IS NOT NULL AND gph.price > 0
         AND gph.date <= date('now', ?)
         AND gph.cardId IN (SELECT cardId FROM psa10)
     ),
     hist_counts AS (
       SELECT
         gph.cardId,
         COALESCE(gph.variantKey, 'normal') AS variantKey,
         COUNT(DISTINCT gph.date) AS historyPoints
       FROM graded_price_history gph
       WHERE UPPER(gph.grader) = 'PSA' AND gph.grade = '10'
         AND gph.price IS NOT NULL AND gph.price > 0
         AND gph.cardId IN (SELECT cardId FROM psa10)
       GROUP BY gph.cardId, COALESCE(gph.variantKey, 'normal')
     ),
     raw_latest AS (
       SELECT
         cm.cardId,
         c.price,
         ROW_NUMBER() OVER (PARTITION BY cm.cardId ORDER BY c.date DESC, c.price DESC) AS rn
       FROM canonical_price_history c
       INNER JOIN card_mappings cm ON cm.uniqueIdentifier = c.uniqueIdentifier
       WHERE cm.cardId IN (SELECT cardId FROM psa10)
     ),
     raw_prev AS (
       SELECT
         cm.cardId,
         c.price,
         ROW_NUMBER() OVER (PARTITION BY cm.cardId ORDER BY c.date DESC, c.price DESC) AS rn
       FROM canonical_price_history c
       INNER JOIN card_mappings cm ON cm.uniqueIdentifier = c.uniqueIdentifier
       WHERE cm.cardId IN (SELECT cardId FROM psa10)
         AND c.date <= date('now', ?)
     )
     SELECT
       p.cardId,
       p.cardName,
       p.setId,
       p.setName,
       p.gradedNow,
       p.soldListings,
       p.fetchedAt,
       p.verified,
       p.matchScore,
       hc.historyPoints,
       gp.price AS gradedPrev,
       rl.price AS rawNow,
       rp.price AS rawPrev
     FROM psa10 p
     LEFT JOIN hist_counts hc
       ON hc.cardId = p.cardId AND hc.variantKey = p.variantKey
     LEFT JOIN graded_prev gp
       ON gp.cardId = p.cardId AND gp.variantKey = p.variantKey AND gp.rn = 1
     LEFT JOIN raw_latest rl
       ON rl.cardId = p.cardId AND rl.rn = 1
     LEFT JOIN raw_prev rp
       ON rp.cardId = p.cardId AND rp.rn = 1`,
    [lookback, lookback]
  );

  const movers: PremiumMoverRow[] = [];
  for (const r of rows) {
    if (!(r.rawNow && r.rawNow > 0) || !(r.rawPrev && r.rawPrev > 0)) continue;
    if (!(r.gradedPrev && r.gradedPrev > 0)) continue;
    const premiumPct = ((r.gradedNow - r.rawNow) / r.rawNow) * 100;
    const premiumPctPrev = ((r.gradedPrev - r.rawPrev) / r.rawPrev) * 100;
    const premiumPctDelta = premiumPct - premiumPctPrev;
    if (!Number.isFinite(premiumPctDelta) || Math.abs(premiumPctDelta) < 5) continue;
    const fresh = freshness(r.fetchedAt, r.verified);
    const liq = scoreLiquidity({
      soldListings: r.soldListings,
      verified: fresh.verified === true,
      stale: fresh.stale === true,
      ageHours: fresh.ageHours,
      matchScore: r.matchScore,
      historyPoints: r.historyPoints,
    });
    movers.push({
      cardId: r.cardId,
      cardName: r.cardName,
      setId: r.setId,
      setName: r.setName,
      gradedPrice: r.gradedNow,
      rawPrice: r.rawNow,
      premiumPct,
      premiumPctPrev,
      premiumPctDelta,
      days,
      soldListings: r.soldListings ?? 0,
      verified: fresh.verified === true,
      stale: fresh.stale === true,
      ageHours: fresh.ageHours,
      direction: premiumPctDelta >= 0 ? 'expanding' : 'compressing',
      liquidityScore: liq.score,
      liquidityTier: liq.tier,
      liquidityLabel: liq.label,
    });
  }

  movers.sort((a, b) => Math.abs(b.premiumPctDelta) - Math.abs(a.premiumPctDelta));
  const sliced = movers.slice(0, limit);
  premiumMoversCache.set(cacheKey, {
    expiresAt: Date.now() + PREMIUM_MOVERS_TTL_MS,
    rows: sliced,
  });
  return sliced;
}

export interface CrossGraderArbRow {
  cardId: string;
  cardName: string | null;
  setId: string | null;
  setName: string | null;
  psa10: number;
  altGrader: string;
  altGrade: string;
  altPrice: number;
  spread: number;
  spreadPct: number;
  soldListings: number;
  verified: boolean;
  stale: boolean;
  ageHours: number | null;
  liquidityScore?: number;
  liquidityTier?: LiquidityTier;
  liquidityLabel?: string;
}

/**
 * PSA 10 vs CGC/BGS/SGC 10 price gaps on the same card.
 */
export async function getCrossGraderArbs(limit = 12): Promise<CrossGraderArbRow[]> {
  const safeLimit = Math.min(Math.max(limit, 1), 50);
  const rows = await all<{
    cardId: string;
    cardName: string | null;
    setId: string | null;
    setName: string | null;
    psa10: number;
    soldListings: number;
    fetchedAt: string | null;
    verified: number | null;
    matchScore: number | null;
    historyPoints: number | null;
    cgc10: number | null;
    cgcPristine: number | null;
    bgs10: number | null;
    bgsBlack: number | null;
    sgc10: number | null;
  }>(
    `SELECT
       psa.cardId,
       psa.cardName,
       psa.setId,
       psa.setName,
       psa.price AS psa10,
       COALESCE(psa.soldListings, 0) AS soldListings,
       psa.fetchedAt,
       COALESCE(psa.verified, 0) AS verified,
       psa.matchScore,
       (
         SELECT COUNT(DISTINCT gph.date) FROM graded_price_history gph
         WHERE gph.cardId = psa.cardId AND COALESCE(gph.variantKey, 'normal') = COALESCE(psa.variantKey, 'normal') AND UPPER(gph.grader) = 'PSA' AND gph.grade = '10'
       ) AS historyPoints,
       (
         SELECT g.price FROM graded_prices g
         WHERE g.cardId = psa.cardId AND UPPER(g.grader) = 'CGC' AND g.grade = '10'
           AND g.price IS NOT NULL AND g.price > 0
         LIMIT 1
       ) AS cgc10,
       (
         SELECT g.price FROM graded_prices g
         WHERE g.cardId = psa.cardId AND UPPER(g.grader) = 'CGC' AND lower(g.grade) LIKE '%pristine%'
           AND g.price IS NOT NULL AND g.price > 0
         LIMIT 1
       ) AS cgcPristine,
       (
         SELECT g.price FROM graded_prices g
         WHERE g.cardId = psa.cardId AND UPPER(g.grader) = 'BGS' AND g.grade = '10'
           AND g.price IS NOT NULL AND g.price > 0
         LIMIT 1
       ) AS bgs10,
       (
         SELECT g.price FROM graded_prices g
         WHERE g.cardId = psa.cardId AND UPPER(g.grader) = 'BGS' AND lower(g.grade) LIKE '%black%'
           AND g.price IS NOT NULL AND g.price > 0
         LIMIT 1
       ) AS bgsBlack,
       (
         SELECT g.price FROM graded_prices g
         WHERE g.cardId = psa.cardId AND UPPER(g.grader) = 'SGC' AND g.grade = '10'
           AND g.price IS NOT NULL AND g.price > 0
         LIMIT 1
       ) AS sgc10
     FROM graded_prices psa
     WHERE UPPER(psa.grader) = 'PSA' AND psa.grade = '10'
       AND psa.price IS NOT NULL AND psa.price > 0
       AND COALESCE(psa.verified, 0) = 1`
  );

  const arbs: CrossGraderArbRow[] = [];
  for (const r of rows) {
    const alts: { grader: string; grade: string; price: number }[] = [];
    if (r.cgc10 && r.cgc10 > 0) alts.push({ grader: 'CGC', grade: '10', price: r.cgc10 });
    if (r.cgcPristine && r.cgcPristine > 0) {
      alts.push({ grader: 'CGC', grade: '10 pristine', price: r.cgcPristine });
    }
    if (r.bgsBlack && r.bgsBlack > 0) {
      alts.push({ grader: 'BGS', grade: '10 black', price: r.bgsBlack });
    } else if (r.bgs10 && r.bgs10 > 0) {
      alts.push({ grader: 'BGS', grade: '10', price: r.bgs10 });
    }
    if (r.sgc10 && r.sgc10 > 0) alts.push({ grader: 'SGC', grade: '10', price: r.sgc10 });
    if (alts.length === 0) continue;

    // Largest absolute gap vs PSA 10
    let best = alts[0];
    let bestAbs = Math.abs(r.psa10 - best.price);
    for (const alt of alts.slice(1)) {
      const abs = Math.abs(r.psa10 - alt.price);
      if (abs > bestAbs) {
        best = alt;
        bestAbs = abs;
      }
    }
    const spread = r.psa10 - best.price;
    const spreadPct = (spread / r.psa10) * 100;
    if (Math.abs(spreadPct) < 3) continue;
    const fresh = freshness(r.fetchedAt, r.verified);
    const liq = scoreLiquidity({
      soldListings: r.soldListings,
      verified: fresh.verified === true,
      stale: fresh.stale === true,
      ageHours: fresh.ageHours,
      matchScore: r.matchScore,
      historyPoints: r.historyPoints,
    });
    arbs.push({
      cardId: r.cardId,
      cardName: r.cardName,
      setId: r.setId,
      setName: r.setName,
      psa10: r.psa10,
      altGrader: best.grader,
      altGrade: best.grade,
      altPrice: best.price,
      spread,
      spreadPct,
      soldListings: r.soldListings ?? 0,
      verified: fresh.verified === true,
      stale: fresh.stale === true,
      ageHours: fresh.ageHours,
      liquidityScore: liq.score,
      liquidityTier: liq.tier,
      liquidityLabel: liq.label,
    });
  }

  arbs.sort((a, b) => Math.abs(b.spreadPct) - Math.abs(a.spreadPct));
  return arbs.slice(0, safeLimit);
}
