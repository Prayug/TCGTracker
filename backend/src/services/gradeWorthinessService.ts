import { cost } from '@tcgtracker/shared';
import { getDb } from '../db/database';
import { classifySetEra, ERA_GROUPS, getEraLabel } from '../utils/setEra';
import { setsSharePrintFamily } from '../utils/setPrintFamily';
import { blendSlabMarketMark } from './slabMarketMark';

/**
 * Grade-worthiness = net return on a PSA 10 outcome x gem ease.
 *
 * Every dollar figure comes from the shared cost engine (`cost.quoteGradeDecision`)
 * with its default assumptions: buy the raw card at market, pay the grading
 * fee, shipping both ways and insurance, then sell the slab after marketplace
 * fees and postage. The PSA fee schedule is an editable estimate with a date,
 * not PSA's current price list. Cheap raw cards with modest PSA 10 prices fail
 * the cost hurdle and are filtered out.
 *
 * "Gem ease" is the share of already-graded copies that are 10s. It ranks
 * cards against each other; it is not the chance that any one raw copy gems.
 */

export type GradeWorthinessSort = 'score' | 'netProfit' | 'netRoi' | 'gemEase' | 'scarce';

export interface GradeWorthinessRow {
  cardId: string;
  cardName: string | null;
  setId: string | null;
  setName: string | null;
  era: string;
  imageSmall: string | null;
  cardNumber: string | null;
  productId?: string | null;
  rawPrice: number;
  psa10Price: number;
  /** Sold-guide PSA 10 from PriceCharting (comps). */
  soldGuide: number;
  marketMark: number;
  marketMarkReason: string;
  lastSoldDate: string | null;
  lastSoldPrice: number | null;
  lastSoldAgeDays: number | null;
  listedLow: number | null;
  listedAvg: number | null;
  listedCount: number;
  staleSold: boolean;
  premium: number;
  premiumPct: number;
  multiple: number;
  /** PSA 9 sold guide, when there is a verified one. */
  psa9Price: number | null;
  /** Estimated PSA service fee plus insurance, declared at the PSA 10 price. */
  gradingFee: number;
  gradingTier: string;
  /** Every grading cost for the card: fee, shipping both ways, insurance. */
  gradingCost: number;
  /** Cash out: the raw card, shipping on it, and the grading costs. */
  costBasis: number;
  /** PSA 10 sale after selling fees and postage, less `costBasis`. */
  netProfit: number;
  /** netProfit / costBasis × 100. The denominator is all cash paid out. */
  netRoiPct: number;
  /** What a PSA 10 nets over selling the raw card now, after costs on both sides. */
  gradingAdvantage: number;
  psa10Pop: number;
  psa9Pop: number | null;
  psaTotal: number;
  gemRatePct: number;
  /**
   * Chance of a 10 at which submitting matches selling raw, in a two-outcome
   * case: a 10, or else the result named by `breakEvenMiss`. A bar to clear,
   * not a forecast for any copy.
   */
  breakEvenGemRatePct: number;
  /** What a miss is assumed to sell for: the PSA 9 price, or a slab at the raw price. */
  breakEvenMiss: 'psa9' | 'raw-price';
  soldListings: number;
  /** Composite score (not hard-capped at 100 for typical cards) */
  score: number;
  /** 0–100 component for UI bars (after-fee net ROI) */
  upliftScore: number;
  /** 0–100 component for UI bars */
  gemEaseScore: number;
  why: string;
  verified: boolean;
  stale: boolean;
  ageHours: number | null;
  fetchedAt: string | null;
}

export interface GradeWorthinessEraFacet {
  id: string;
  label: string;
  count: number;
}

export interface GradeWorthinessSetFacet {
  setId: string;
  setName: string;
  era: string;
  count: number;
}

export interface GradeWorthinessFeeContext {
  grader: 'PSA';
  floorFee: number;
  floorTier: string;
  note: string;
  /** `editable-estimate` until someone checks the schedule against PSA's dated terms. */
  status: cost.AssumptionStatus;
  asOf: string;
  source: string;
}

export interface GradeWorthinessResult {
  rows: GradeWorthinessRow[];
  count: number;
  /** How many PSA 10 rows were considered before filters */
  candidates: number;
  scope: 'all' | 'vault';
  feeContext: GradeWorthinessFeeContext;
  facets: {
    eras: GradeWorthinessEraFacet[];
    sets: GradeWorthinessSetFacet[];
  };
  filters: {
    eras: string[];
    setIds: string[];
  };
}

const MIN_RAW_PRICE = 5;
const MIN_PSA_TOTAL = 25;
const MIN_PREMIUM_PCT = 15;
/** After every cost, require meaningful headroom: a $5 card with an $80 PSA 10 fails. */
const MIN_NET_PROFIT = 40;
const MIN_NET_ROI_PCT = 15;

const PSA_SCHEDULE = cost.PSA_FEE_SCHEDULE_ESTIMATE;

export const PSA_FEE_CONTEXT: GradeWorthinessFeeContext = {
  grader: 'PSA',
  floorFee: cost.fromCents(PSA_SCHEDULE.tiers[0].feeCents),
  floorTier: PSA_SCHEDULE.tiers[0].name,
  note: `PSA fees are our estimate as of ${cost.formatAsOf(PSA_SCHEDULE.provenance.asOf)}, not PSA's current price list. Net profit is the PSA 10 sale after selling fees and postage, less the raw card, shipping and every grading cost.`,
  status: PSA_SCHEDULE.provenance.status,
  asOf: PSA_SCHEDULE.provenance.asOf,
  source: PSA_SCHEDULE.provenance.source,
};

/**
 * PSA fee estimate in dollars for a declared value: service fee plus the
 * insurance estimate. Reads the shared cost engine's schedule; kept for
 * callers that only need the fee line.
 */
export function estimatePsaGradingFee(declaredValue: number): {
  fee: number;
  baseFee: number;
  insurance: number;
  tier: string;
} {
  const estimate = cost.gradingFeeEstimateUsd('psa', declaredValue);
  if (!estimate) throw new Error('The PSA fee schedule has no tier for this declared value.');
  const { fee, baseFee, insurance, tier } = estimate;
  return { fee, baseFee, insurance, tier };
}

export interface WorthinessEconomics {
  gradingFee: number;
  gradingTier: string;
  gradingCost: number;
  costBasis: number;
  netProfit: number;
  netRoiPct: number;
  gradingAdvantage: number;
  breakEvenGemRatePct: number;
  breakEvenMiss: 'psa9' | 'raw-price';
}

/**
 * Economics of buying one raw copy at market and submitting it to PSA, for
 * the outcome where it comes back a 10. Pure: the leaderboard, its tests and
 * the cross-screen parity tests all call this.
 *
 * Returns null when the engine cannot price the submission (no fee tier).
 */
export function worthinessEconomics(input: {
  rawPrice: number;
  psa10Price: number;
  psa9Price?: number | null;
}): WorthinessEconomics | null {
  // A figure outside the engine's exact range is a bad row, not a price.
  if (!cost.isWorkableDollars(input.rawPrice) || !cost.isWorkableDollars(input.psa10Price)) {
    return null;
  }
  if (input.psa9Price != null && !cost.isWorkableDollars(input.psa9Price)) return null;
  const rawCents = cost.toCents(input.rawPrice);
  const psa9Cents =
    input.psa9Price != null && input.psa9Price > 0 ? cost.toCents(input.psa9Price) : null;
  const breakEvenMiss: 'psa9' | 'raw-price' = psa9Cents != null ? 'psa9' : 'raw-price';
  const { result, input: built } = cost.quoteGradeDecision({
    position: 'prospective',
    grader: 'psa',
    paidPriceCents: rawCents,
    rawPriceCents: rawCents,
    outcomes: [
      { key: '10', label: 'PSA 10', salePriceCents: cost.toCents(input.psa10Price) },
      // With no PSA 9 price, the stated what-if is a slab that sells for the raw price.
      { key: 'miss', label: 'Not a 10', salePriceCents: psa9Cents ?? rawCents },
    ],
    // Declared at the PSA 10 price whatever the miss is worth.
    declaredValueCents: cost.toCents(input.psa10Price),
  });
  const ten = result.outcomes[0];
  const flat = cost.gradingCostFor(built.grading, null);
  if (
    ten.gradeProfitCents == null ||
    ten.gradingAdvantageCents == null ||
    ten.returnOnCash == null ||
    ten.grading.totalCents == null ||
    flat.serviceFeeCents == null
  ) {
    return null;
  }
  const hurdle = cost.minGemProbabilityForDecision(result, '10', 'miss', 'sell-raw');
  const breakEvenGemRatePct =
    hurdle == null || hurdle.status === 'impossible' || hurdle.status === 'inverted'
      ? 100
      : hurdle.status === 'always'
        ? 0
        : hurdle.probabilityPpm / 10_000;
  return {
    gradingFee: cost.fromCents(flat.serviceFeeCents + (flat.insuranceCents ?? 0)),
    gradingTier:
      ten.grading.upchargedToTierName ?? ten.grading.tierName ?? PSA_SCHEDULE.tiers[0].name,
    gradingCost: cost.fromCents(ten.grading.totalCents),
    costBasis: cost.fromCents(ten.returnOnCash.denominatorCents),
    netProfit: cost.fromCents(ten.gradeProfitCents),
    netRoiPct: (ten.returnOnCash.ratioPpm ?? 0) / 10_000,
    gradingAdvantage: cost.fromCents(ten.gradingAdvantageCents),
    breakEvenGemRatePct,
    breakEvenMiss,
  };
}

const all = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) => {
    getDb().all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve((rows || []) as T[]);
    });
  });

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Export for unit tests. Scores after-fee net ROI × gem ease. */
export function scoreCard(input: { netRoiPct: number; gemRatePct: number; psa10Pop: number }): {
  score: number;
  upliftScore: number;
  gemEaseScore: number;
} {
  // Log net ROI: 50% ≈ 0.37, 200% ≈ 0.63, 1000% ≈ 0.87, 2000% ≈ 1.0
  const upliftNorm = clamp01(
    Math.log10(1 + Math.max(0, input.netRoiPct) / 100) / Math.log10(1 + 20)
  );
  const gemRateNorm = clamp01(input.gemRatePct / 45);
  const popNorm = clamp01(Math.log10(input.psa10Pop + 1) / 4);
  const gemEaseNorm = 0.75 * gemRateNorm + 0.25 * popNorm;

  const upliftScore = upliftNorm * 100;
  const gemEaseScore = gemEaseNorm * 100;
  // Geometric mean rewards cards that are strong on *both* axes.
  const score = 100 * Math.sqrt(Math.max(upliftNorm, 0.01) * Math.max(gemEaseNorm, 0.01));
  return { score, upliftScore, gemEaseScore };
}

function whyLine(row: {
  netProfit: number;
  netRoiPct: number;
  gradingFee: number;
  gradingTier: string;
  gemRatePct: number;
  psa10Pop: number;
  staleSold?: boolean;
}): string {
  const bits: string[] = [];
  bits.push(
    `+$${row.netProfit.toFixed(0)} if it 10s, after an estimated $${row.gradingFee.toFixed(0)} ${row.gradingTier} fee, shipping and selling costs`
  );
  bits.push(`${row.netRoiPct.toFixed(0)}% return on cash paid out`);
  bits.push(
    `${row.gemRatePct.toFixed(1)}% of graded copies are 10s (${row.psa10Pop.toLocaleString()})`
  );
  if (row.staleSold) {
    bits.push('last sale is stale');
  }
  return bits.join(' · ');
}

interface RawCandidate {
  cardId: string;
  cardName: string | null;
  setId: string | null;
  setName: string | null;
  imageSmall: string | null;
  cardNumber: string | null;
  productId: string | null;
  psa10Price: number;
  psa9Price: number | null;
  soldListings: number | null;
  lastSoldDate: string | null;
  lastSoldPrice: number | null;
  listedLow: number | null;
  listedAvg: number | null;
  listedCount: number | null;
  rawPrice: number | null;
  psa10Pop: number | null;
  psa9Pop: number | null;
  psaTotal: number | null;
  verified: number | null;
  fetchedAt: string | null;
}

/**
 * Rank cards worth submitting for a PSA 10, after estimated fees and every other cost.
 * Pass `cardIds` to scope to a vault (or any subset).
 * Optional `eras` / `setIds` narrow the leaderboard.
 */
const SORT_MODES = new Set<GradeWorthinessSort>([
  'score',
  'netProfit',
  'netRoi',
  'gemEase',
  'scarce',
]);

export function parseGradeWorthinessSort(value: unknown): GradeWorthinessSort {
  const s = String(value || 'score').trim();
  return SORT_MODES.has(s as GradeWorthinessSort) ? (s as GradeWorthinessSort) : 'score';
}

function sortWorthinessRows(rows: GradeWorthinessRow[], sort: GradeWorthinessSort): void {
  switch (sort) {
    case 'netProfit':
      rows.sort((a, b) => b.netProfit - a.netProfit);
      break;
    case 'netRoi':
      rows.sort((a, b) => b.netRoiPct - a.netRoiPct);
      break;
    case 'gemEase':
      rows.sort((a, b) => b.gemEaseScore - a.gemEaseScore || b.gemRatePct - a.gemRatePct);
      break;
    case 'scarce':
      rows.sort(
        (a, b) => a.gemRatePct - b.gemRatePct || a.psa10Pop - b.psa10Pop || b.score - a.score
      );
      break;
    case 'score':
    default:
      rows.sort((a, b) => b.score - a.score);
      break;
  }
}

const GRADED_STALE_HOURS = 12;

function ageHoursFromFetchedAt(fetchedAt: string | null | undefined): number | null {
  if (!fetchedAt) return null;
  const ms = new Date(fetchedAt.endsWith('Z') ? fetchedAt : `${fetchedAt}Z`).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round((Date.now() - ms) / 3600000));
}

export async function getGradeWorthinessLeaderboard(options?: {
  limit?: number;
  cardIds?: string[];
  eras?: string[];
  setIds?: string[];
  sort?: GradeWorthinessSort;
}): Promise<GradeWorthinessResult> {
  const limit = Math.min(Math.max(options?.limit ?? 40, 1), 200);
  const cardIds = options?.cardIds?.filter(Boolean) ?? [];
  const eras = [...new Set((options?.eras ?? []).map((e) => e.trim()).filter(Boolean))];
  const setIds = [...new Set((options?.setIds ?? []).map((s) => s.trim()).filter(Boolean))];
  const sort = options?.sort ?? 'score';
  const scope: 'all' | 'vault' = cardIds.length > 0 ? 'vault' : 'all';

  let idFilter = '';
  const params: unknown[] = [];
  if (cardIds.length > 0) {
    idFilter = `AND gp.cardId IN (${cardIds.map(() => '?').join(',')})`;
    params.push(...cardIds);
  }

  const rows = await all<RawCandidate>(
    `SELECT
       gp.cardId,
       COALESCE(gp.cardName, cc.cardName) AS cardName,
       COALESCE(gp.setId, cc.setId, cmap.setId) AS setId,
       COALESCE(gp.setName, cc.setName, cmap.setName) AS setName,
       COALESCE(
         NULLIF(cc.imageSmall, ''),
         (
           SELECT NULLIF(cm.imageSmall, '')
           FROM card_mappings cm
           WHERE cm.cardId = gp.cardId
             AND IFNULL(cm.imageSmall, '') != ''
           LIMIT 1
         )
       ) AS imageSmall,
       COALESCE(NULLIF(cc.cardNumber, ''), NULLIF(cmap.cardNumber, '')) AS cardNumber,
       gp.productId,
       gp.price AS psa10Price,
       (
         SELECT g9.price FROM graded_prices g9
         WHERE g9.cardId = gp.cardId
           AND g9.variantKey = gp.variantKey
           AND g9.grader = 'psa'
           AND g9.grade = '9'
           AND g9.price > 0
           AND COALESCE(g9.verified, 0) = 1
         LIMIT 1
       ) AS psa9Price,
       COALESCE(gp.soldListings, 0) AS soldListings,
       gp.lastSoldDate,
       gp.lastSoldPrice,
       gp.listedLow,
       gp.listedAvg,
       COALESCE(gp.listedCount, 0) AS listedCount,
       (
         SELECT c.price FROM canonical_price_history c
         INNER JOIN card_mappings cm ON cm.uniqueIdentifier = c.uniqueIdentifier
         WHERE cm.cardId = gp.cardId
         ORDER BY c.date DESC, c.price DESC LIMIT 1
       ) AS rawPrice,
       (
         SELECT CAST(json_extract(pc.payload, '$.companies.psa.grade10') AS REAL)
         FROM population_cache pc
         WHERE pc.cardId = gp.cardId
         ORDER BY pc.fetchedAt DESC LIMIT 1
       ) AS psa10Pop,
       (
         SELECT CAST(json_extract(pc.payload, '$.companies.psa.grade9') AS REAL)
         FROM population_cache pc
         WHERE pc.cardId = gp.cardId
         ORDER BY pc.fetchedAt DESC LIMIT 1
       ) AS psa9Pop,
       (
         SELECT CAST(json_extract(pc.payload, '$.companies.psa.total') AS REAL)
         FROM population_cache pc
         WHERE pc.cardId = gp.cardId
         ORDER BY pc.fetchedAt DESC LIMIT 1
       ) AS psaTotal,
       COALESCE(gp.verified, 0) AS verified,
       gp.fetchedAt
     FROM graded_prices gp
     LEFT JOIN catalog_cards cc ON cc.cardId = gp.cardId
     LEFT JOIN (
       SELECT cardId,
              MIN(setId) AS setId,
              MIN(setName) AS setName,
              MAX(NULLIF(cardNumber, '')) AS cardNumber
       FROM card_mappings
       GROUP BY cardId
     ) cmap ON cmap.cardId = gp.cardId
     WHERE gp.grader = 'psa'
       AND gp.grade = '10'
       AND gp.price IS NOT NULL
       AND gp.price > 0
       AND COALESCE(gp.verified, 0) = 1
       ${idFilter}`,
    params
  );

  const scored: GradeWorthinessRow[] = [];
  for (const r of rows) {
    const rawPrice = r.rawPrice != null ? Number(r.rawPrice) : NaN;
    const soldGuide = Number(r.psa10Price);
    const blended = blendSlabMarketMark({
      soldGuide,
      lastSoldDate: r.lastSoldDate,
      lastSoldPrice: r.lastSoldPrice != null ? Number(r.lastSoldPrice) : null,
      listedLow: r.listedLow != null ? Number(r.listedLow) : null,
      listedAvg: r.listedAvg != null ? Number(r.listedAvg) : null,
      listedCount: Number(r.listedCount) || 0,
    });
    const psa10Price = soldGuide;
    const psa10Pop = r.psa10Pop != null ? Number(r.psa10Pop) : NaN;
    const psaTotal = r.psaTotal != null ? Number(r.psaTotal) : NaN;

    if (!(rawPrice >= MIN_RAW_PRICE)) continue;
    if (!(psa10Price > rawPrice)) continue;
    if (!(psaTotal >= MIN_PSA_TOTAL) || !(psa10Pop >= 0)) continue;

    const premium = psa10Price - rawPrice;
    const premiumPct = (premium / rawPrice) * 100;
    if (premiumPct < MIN_PREMIUM_PCT) continue;

    const psa9Price = r.psa9Price != null && Number(r.psa9Price) > 0 ? Number(r.psa9Price) : null;
    const economics = worthinessEconomics({ rawPrice, psa10Price, psa9Price });
    if (!economics) continue;
    const {
      gradingFee,
      gradingTier,
      gradingCost,
      costBasis,
      netProfit,
      netRoiPct,
      gradingAdvantage,
      breakEvenGemRatePct,
      breakEvenMiss,
    } = economics;

    // Cost hurdle: skip cards that do not clear every cost with margin.
    if (netProfit < MIN_NET_PROFIT || netRoiPct < MIN_NET_ROI_PCT) continue;

    const gemRatePct = (psa10Pop / psaTotal) * 100;
    const multiple = psa10Price / rawPrice;
    const { score, upliftScore, gemEaseScore } = scoreCard({
      netRoiPct,
      gemRatePct,
      psa10Pop,
    });
    const setId = r.setId || null;
    const setName = r.setName || null;
    const era = resolveEra(setId, setName);
    const ageHours = ageHoursFromFetchedAt(r.fetchedAt);
    const psa9Pop =
      r.psa9Pop != null && Number.isFinite(Number(r.psa9Pop)) ? Number(r.psa9Pop) : null;

    scored.push({
      cardId: r.cardId,
      cardName: r.cardName,
      setId,
      setName,
      era,
      imageSmall: r.imageSmall || null,
      cardNumber: r.cardNumber || null,
      productId: r.productId || null,
      rawPrice,
      psa10Price,
      soldGuide,
      marketMark: blended.mark,
      marketMarkReason: blended.reason,
      lastSoldDate: r.lastSoldDate || null,
      lastSoldPrice: r.lastSoldPrice != null ? Number(r.lastSoldPrice) : null,
      lastSoldAgeDays: blended.lastSoldAgeDays,
      listedLow: r.listedLow != null ? Number(r.listedLow) : null,
      listedAvg: r.listedAvg != null ? Number(r.listedAvg) : null,
      listedCount: Number(r.listedCount) || 0,
      staleSold: blended.staleSold,
      premium,
      premiumPct,
      multiple,
      psa9Price,
      gradingFee,
      gradingTier,
      gradingCost,
      costBasis,
      netProfit,
      netRoiPct,
      gradingAdvantage,
      psa10Pop,
      psa9Pop,
      psaTotal,
      gemRatePct,
      breakEvenGemRatePct,
      breakEvenMiss,
      soldListings: Number(r.soldListings) || 0,
      score,
      upliftScore,
      gemEaseScore,
      why: whyLine({
        netProfit,
        netRoiPct,
        gradingFee,
        gradingTier,
        gemRatePct,
        psa10Pop,
        staleSold: blended.staleSold,
      }),
      verified: Number(r.verified) === 1,
      stale: ageHours != null ? ageHours >= GRADED_STALE_HOURS : false,
      ageHours,
      fetchedAt: r.fetchedAt || null,
    });
  }

  // Drop TCGCSV duplicates of a catalog card that already owns the same PC product.
  const byProduct = new Map<string, GradeWorthinessRow[]>();
  const unique: GradeWorthinessRow[] = [];
  for (const row of scored) {
    const pid = row.productId;
    if (!pid) {
      unique.push(row);
      continue;
    }
    const group = byProduct.get(pid) ?? [];
    group.push(row);
    byProduct.set(pid, group);
  }
  for (const group of byProduct.values()) {
    if (group.length === 1) {
      unique.push(group[0]);
      continue;
    }
    unique.push(group.find((g) => !g.cardId.startsWith('tcgcsv-')) ?? group[0]);
  }

  // Facets from the unfiltered pool so chips stay stable while filtering.
  const facets = buildFacets(unique);

  let filtered = unique;
  if (eras.length > 0) {
    const eraSet = new Set(eras);
    filtered = filtered.filter((r) => eraSet.has(r.era));
  }
  if (setIds.length > 0) {
    const setSet = new Set(setIds.map((s) => s.toLowerCase()));
    filtered = filtered.filter((r) => {
      if (r.setId && setSet.has(r.setId.toLowerCase())) return true;
      // tcgcsv rows sometimes lack setId — allow setName key match
      if (r.setName && setSet.has(`name:${r.setName.toLowerCase()}`)) return true;
      return false;
    });
  }

  sortWorthinessRows(filtered, sort);
  const top = filtered.slice(0, limit);
  await fillMissingImages(top);

  return {
    rows: top,
    count: filtered.length,
    candidates: rows.length,
    scope,
    feeContext: PSA_FEE_CONTEXT,
    facets,
    filters: { eras, setIds },
  };
}

function buildFacets(rows: GradeWorthinessRow[]): GradeWorthinessResult['facets'] {
  const eraCounts = new Map<string, number>();
  const setCounts = new Map<string, GradeWorthinessSetFacet>();

  for (const row of rows) {
    eraCounts.set(row.era, (eraCounts.get(row.era) || 0) + 1);

    const setKey = row.setId || (row.setName ? `name:${row.setName}` : '');
    if (!setKey) continue;
    const existing = setCounts.get(setKey);
    if (existing) {
      existing.count += 1;
    } else {
      setCounts.set(setKey, {
        setId: setKey,
        setName: row.setName || row.setId || 'Unknown set',
        era: row.era,
        count: 1,
      });
    }
  }

  const eras: GradeWorthinessEraFacet[] = ERA_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    count: eraCounts.get(g.id) || 0,
  })).filter((e) => e.count > 0);

  // Include any unexpected era ids not in ERA_GROUPS
  for (const [id, count] of eraCounts) {
    if (!eras.some((e) => e.id === id)) {
      eras.push({ id, label: getEraLabel(id), count });
    }
  }

  const sets = [...setCounts.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.setName.localeCompare(b.setName);
  });

  return { eras, sets };
}

/** Export for unit tests. Fold accents/hyphens so TCGCSV labels match catalog. */
export const normalizeName = (value: string | null | undefined): string =>
  (value || '')
    .toLowerCase()
    // Fold accents so "Pokémon GO" matches TCGCSV "Pokemon GO"
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[-_:/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Strip TCGCSV era prefixes: "SM - Celestial Storm" → "celestial storm". */
export const normalizeSetKey = (value: string | null | undefined): string => {
  let key = normalizeName(value);
  key = key
    .replace(/^(sm|swsh|sv|xy|bw|ex|dp|pl|hgss|me|ecard|base|neo|gym)\s+/, '')
    .replace(/^(sun and moon|sword and shield|scarlet and violet|black and white)\s+/, '')
    .trim();
  return key;
};

const setsLooselyMatch = (a: string, b: string): boolean => setsSharePrintFamily(a, b);

/** Map TCGCSV-style set labels (e.g. "SM - Hidden Fates") onto era ids. */
function resolveEra(setId: string | null, setName: string | null): string {
  const name = (setName || '').toLowerCase().trim();
  const id = (setId || '').toLowerCase().trim();
  const seriesHint = (() => {
    // Promo set codes / Black Star labels → parent era series
    if (
      id === 'svp' ||
      /^svp\b/.test(name) ||
      (name.includes('promo') && (name.includes('scarlet') || name.includes('violet')))
    ) {
      return 'scarlet & violet';
    }
    if (
      id === 'swshp' ||
      /^swshp?\b/.test(name) ||
      (name.includes('promo') &&
        (name.includes('sword') || name.includes('shield') || name.includes('swsh')))
    ) {
      return 'sword & shield';
    }
    if (
      id === 'smp' ||
      /^smp\b/.test(name) ||
      (name.includes('promo') &&
        (name.includes('sun') || name.includes('moon') || /\bsm\b/.test(name)))
    ) {
      return 'sun & moon';
    }
    if (id === 'xyp' || /^xyp\b/.test(name) || (name.includes('promo') && /\bxy\b/.test(name))) {
      return 'xy';
    }
    if (
      id === 'bwp' ||
      /^bwp\b/.test(name) ||
      (name.includes('promo') && name.includes('black') && name.includes('white'))
    ) {
      return 'black & white';
    }

    if (
      /^sm\b|^sm\s*-/.test(name) ||
      name.includes('sun & moon') ||
      name.includes('sun and moon')
    ) {
      return 'sun & moon';
    }
    if (/^swsh\b|^swsh\s*-/.test(name) || name.includes('sword') || name.includes('shield')) {
      return 'sword & shield';
    }
    if (/^sv\b|^sv\s*-/.test(name) || name.includes('scarlet') || name.includes('violet')) {
      return 'scarlet & violet';
    }
    if (/^xy\b|^xy\s*-/.test(name) || name.includes(' xy') || name.startsWith('xy ')) {
      return 'xy';
    }
    if (
      /^bw\b|^bw\s*-/.test(name) ||
      name.includes('black & white') ||
      name.includes('black and white')
    ) {
      return 'black & white';
    }
    if (name.includes('heartgold') || name.includes('soulsilver') || /^hgss\b/.test(name)) {
      return 'heartgold & soulsilver';
    }
    if (name.includes('diamond') || name.includes('pearl') || /^dp\b|^pl\b/.test(name)) {
      return 'diamond & pearl';
    }
    if (/^ex\b|^ex\s*-/.test(name) || name.includes('ex series')) return 'ex';
    if (name.includes('neo')) return 'neo';
    if (name.includes('gym')) return 'gym';
    if (name.includes('base')) return 'base';
    if (name.includes('mega evolution') || /^me\b/.test(name)) return 'mega evolution';
    // Well-known SM sets that drop the "SM -" prefix in TCGCSV labels
    if (
      name.includes('hidden fates') ||
      name.includes('burning shadows') ||
      name.includes('ultra prism') ||
      name.includes('celestial storm') ||
      name.includes('unbroken bonds') ||
      name.includes('forbidden light') ||
      name.includes('team up') ||
      name.includes('unified minds') ||
      name.includes('cosmic eclipse') ||
      name.includes('lost thunder') ||
      name.includes('dragon majesty') ||
      name.includes('guardians rising') ||
      name.includes('crimson invasion') ||
      name.includes('shining legends')
    ) {
      return 'sun & moon';
    }
    if (
      name.includes('evolving skies') ||
      name.includes('brilliant stars') ||
      name.includes('fusion strike') ||
      name.includes('chilling reign') ||
      name.includes('battle styles') ||
      name.includes('vivid voltage') ||
      name.includes('darkness ablaze') ||
      name.includes('rebel clash') ||
      name.includes('shining fates') ||
      name.includes('crown zenith') ||
      name.includes('silver tempest') ||
      name.includes('lost origin') ||
      name.includes('astral radiance') ||
      name.includes('pokemon go') ||
      name.includes('champion')
    ) {
      return 'sword & shield';
    }
    return undefined;
  })();

  return classifySetEra({
    id: setId || '',
    name: setName || '',
    series: seriesHint,
  });
}

/** Resolve art for tcgcsv-* / unmapped ids via catalog name+set match. */
async function fillMissingImages(rows: GradeWorthinessRow[]): Promise<void> {
  const missing = rows.filter((r) => !r.imageSmall && r.cardName);
  if (missing.length === 0) return;

  await Promise.all(
    missing.map(async (row) => {
      const nameKey = normalizeName(row.cardName);
      if (!nameKey) return;
      const setKey = normalizeSetKey(row.setName);
      const numberKey = (row.cardNumber || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

      // Normalize hyphens in SQL too — catalog uses "Charizard-GX", TCGCSV "Charizard GX".
      const likePrefix = `${nameKey.replace(/[%_]/g, '')}%`;
      const candidates = await all<{
        imageSmall: string;
        cardName: string;
        setName: string | null;
        cardNumber: string | null;
      }>(
        `SELECT imageSmall, cardName, setName, cardNumber FROM catalog_cards
         WHERE IFNULL(imageSmall, '') != ''
           AND replace(replace(lower(cardName), '-', ' '), '  ', ' ') LIKE ?
         LIMIT 60`,
        [likePrefix]
      );

      const exactName = candidates.filter((c) => normalizeName(c.cardName) === nameKey);
      const pool = exactName.length > 0 ? exactName : candidates;
      if (pool.length === 0) return;

      const numberMatched =
        numberKey.length > 0
          ? pool.find(
              (c) => (c.cardNumber || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() === numberKey
            )
          : undefined;

      const setMatched = setKey
        ? pool.find((c) => setsLooselyMatch(normalizeSetKey(c.setName), setKey))
        : undefined;

      // Prefer number, then set family; never pick Shiny Vault art for the main set.
      const hit =
        numberMatched || setMatched || (exactName.length === 1 ? exactName[0] : undefined);

      if (hit?.imageSmall) {
        row.imageSmall = hit.imageSmall;
      }
    })
  );
}
