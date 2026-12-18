import { cost } from '@tcgtracker/shared';
import { CardCondition } from '../../types/pokemon';
import { CategoryDetails, GradingResult, normalizeScore } from '../../types/grading';
import {
  CategoryKey,
  CATEGORY_KEYS,
  categoryFromResult,
  displayCardName,
  isUnidentifiedCard,
  rankedCategories,
} from './gradingPresentation';
import { PSA_REGULAR_FLOOR } from './psaFees';

export type MarketplaceCondition = Exclude<CardCondition, 'raw'>;

export type ConfidenceBand = 'low' | 'moderate' | 'high';

export type ImpactLevel = 'severe' | 'high' | 'moderate' | 'minimal';

export type Recommendation = 'list' | 'keep-raw' | 'consider' | 'submit' | 'identify';

export type DisputeVerdict = 'looks-right' | 'not-damage';

export type DisputeReason = 'print' | 'foil' | 'glare' | 'shadow' | 'other';

export type DefectDispute = {
  defect: string;
  verdict: DisputeVerdict;
  reason?: DisputeReason;
};

export type GradeMarket = {
  raw: number | null;
  /** Slab sale price by PSA grade. Comps cover 8-10; the outcome chart adds grades the collector prices. */
  psa: Partial<Record<number, number | null>>;
};

export type ImpactRow = {
  level: ImpactLevel;
  text: string;
  original: string;
  category: CategoryKey;
  knockout: boolean;
};

export type PsaRange = { low: number; high: number };

/** A chance the user put on one PSA grade, in percent. Never produced by this module. */
export type PsaMass = { grade: number; pct: number };

/** One grade outcome, priced through the shared cost engine. */
export type GradeScenario = {
  grade: number;
  label: string;
  /** Sold-guide slab price. null: none on file. */
  price: number | null;
  /** Slab sale after selling costs and every grading cost. */
  netFromHere: number | null;
  /** What grading adds or loses against selling the raw copy now, after all costs. */
  vsRaw: number | null;
  /** Whether the photo estimate's PSA range includes this grade. */
  inRange: boolean;
};

/**
 * How the grades inside the estimated range compare with selling raw.
 * Scenario results only: no odds are attached to any grade.
 */
export type ScenarioVerdict =
  | 'all-ahead'
  | 'mixed'
  | 'downside-unknown'
  | 'upside-unknown'
  | 'all-behind'
  | 'unknown';

/** Two-outcome break-even: the chance of `hitGrade` needed if the only other result is `missGrade`. */
export type GemHurdle = {
  hitGrade: number;
  missGrade: number;
  status: 'threshold' | 'always' | 'impossible';
  /** Percent, for a threshold. A bar to clear, not an estimate for this copy. */
  chancePct: number | null;
};

export type GradeEconomics = {
  /** Service fee plus the insurance estimate at the declared value. An editable estimate. */
  fee: number;
  feeTier: string;
  /** Everything grading costs for this card: fee, shipping both ways, insurance. */
  gradingCost: number | null;
  /** Where the fee and cost assumptions come from, with their date. */
  feeSource: string;
  raw: number | null;
  /** What selling the raw copy nets today after selling costs. */
  rawNet: number | null;
  psa8: number | null;
  psa9: number | null;
  psa10: number | null;
  spread9to10: number | null;
  highStakes: boolean;
  scenarios: GradeScenario[];
  verdict: ScenarioVerdict;
  gemHurdle: GemHurdle | null;
  /** Inputs that are still unknown, in plain words. */
  missing: string[];
  /** Probability-weighted slab price. Only from a scenario the user supplied. */
  expectedSlab: number | null;
  /** Probability-weighted gain over selling raw. Only from a scenario the user supplied. */
  expectedUpside: number | null;
  /** Why no expected figure is shown for the user's scenario, when it was refused. */
  expectedRefusal: string | null;
  /** The user's own scenario, echoed back. null when none was supplied. */
  distribution: PsaMass[] | null;
};

export type GradeDecision = {
  identified: boolean;
  displayName: string;
  marketplace: MarketplaceCondition;
  marketplaceLabel: string;
  marketplaceAbbr: string;
  psaRange: PsaRange | null;
  psaRangeLabel: string | null;
  psaEstimateAllowed: boolean;
  refuseReason: string | null;
  knockout: boolean;
  knockoutReason: string | null;
  recommendation: Recommendation;
  recommendationTitle: string;
  recommendationBody: string;
  why: string;
  counterfactual: string | null;
  impacts: ImpactRow[];
  confidence: ConfidenceBand;
  confidenceReason: string;
  userAdjusted: boolean;
  sellerCopy: string;
  economics: GradeEconomics | null;
  showDistribution: boolean;
  surfaceUnknown: boolean;
  modelPsaRangeLabel: string | null;
};

export const MARKETPLACE_LABEL: Record<MarketplaceCondition, string> = {
  'near-mint': 'Near Mint',
  'lightly-played': 'Lightly Played',
  'moderately-played': 'Moderately Played',
  'heavily-played': 'Heavily Played',
  damaged: 'Damaged',
};

export const MARKETPLACE_ABBR: Record<MarketplaceCondition, string> = {
  'near-mint': 'NM',
  'lightly-played': 'LP',
  'moderately-played': 'MP',
  'heavily-played': 'HP',
  damaged: 'DMG',
};

const KNOCKOUT_RE = /crease|fold|tear|hole|\bstain\b|water damage|warp/;
const HEAVY_WEAR_RE = /heavy|severe|major/;
const WEAR_RE = /whiten|scratch|scuff|wear|chip|nick/;

const LEVEL_ORDER: Record<ImpactLevel, number> = {
  severe: 0,
  high: 1,
  moderate: 2,
  minimal: 3,
};

export function humanizeDefect(text: string): string {
  return text
    .replace(/\s*\(\d+\s*lines?\)/gi, '')
    .replace(/\s*\(\d+%\)/g, '')
    .replace(/\bdetected\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[.,;]+$/, '')
    .trim();
}

export function isKnockoutText(text: string): boolean {
  return KNOCKOUT_RE.test(text.toLowerCase());
}

export function confidenceBand(confidence?: number, retakeRecommended?: boolean): ConfidenceBand {
  if (retakeRecommended) return 'low';
  if (confidence == null) return 'moderate';
  if (confidence < 0.5) return 'low';
  if (confidence < 0.8) return 'moderate';
  return 'high';
}

export function snapPsaDown(grade: number): number {
  const g = normalizeScore(grade);
  if (g < 1.5) return 1;
  if (g < 2) return 1.5;
  return Math.max(1, Math.floor(g));
}

export function snapPsaUp(grade: number): number {
  const g = normalizeScore(grade);
  if (g <= 1) return 1;
  if (g <= 1.5) return 1.5;
  if (Number.isInteger(g)) return Math.min(10, g);
  return Math.min(10, Math.ceil(g));
}

export function formatPsaRange(range: PsaRange): string {
  if (range.low === range.high) return `PSA ${formatPsaGrade(range.low)}`;
  return `PSA ${formatPsaGrade(range.low)}–${formatPsaGrade(range.high)}`;
}

function formatPsaGrade(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

export function psaRangeFromGrade(
  grade: number,
  opts: { knockout: boolean; highScores?: boolean }
): PsaRange {
  const g = normalizeScore(grade);
  let low = snapPsaDown(g);
  let high = snapPsaUp(g);

  if (opts.knockout) {
    high = Math.min(high, 4);
    if (high < 2) high = low <= 1 ? 1.5 : 2;
    if (low > high) low = high === 1.5 ? 1 : Math.max(1, high - 1);
    if (low === high && high >= 2) low = Math.max(1, high - 1);
    return { low, high };
  }

  if (low === high) {
    if (g >= 9.5 || opts.highScores) {
      high = Math.min(10, low + 1);
    } else if (g >= 8) {
      low = Math.max(7, low - 1);
    }
  }
  return { low, high };
}

function activeDefects(data: CategoryDetails, disputes: DefectDispute[]): string[] {
  const hidden = new Set(disputes.filter((d) => d.verdict === 'not-damage').map((d) => d.defect));
  return (data.defects || []).filter((d) => !hidden.has(d));
}

function defectConfidence(original: string, data: CategoryDetails): number {
  const hit = (data.detections || []).find(
    (d) => d.label === original || original.startsWith(d.label) || original.includes(d.label)
  );
  if (hit?.confidence != null) return hit.confidence;
  const m = original.match(/\((\d+)%\)\s*$/);
  if (m) return Number(m[1]) / 100;
  return 0.88;
}

function collectImpacts(result: GradingResult, disputes: DefectDispute[]): ImpactRow[] {
  const rows: ImpactRow[] = [];
  for (const key of CATEGORY_KEYS) {
    const data = categoryFromResult(result, key);
    if (data.withheld || (key === 'surface' && result.surfaceRefused)) {
      continue;
    }
    const defects = activeDefects(data, disputes);
    if (defects.length === 0) {
      if (key === 'centering' && data.score != null && normalizeScore(data.score) >= 8.5) {
        rows.push({
          level: 'minimal',
          text: 'Centering is fine and does not matter here',
          original: '',
          category: key,
          knockout: false,
        });
      }
      continue;
    }
    for (const original of defects) {
      const lower = original.toLowerCase();
      const conf = defectConfidence(original, data);
      if (conf < 0.65) continue;
      const knockout = isKnockoutText(original) && conf >= 0.85;
      let level: ImpactLevel = 'moderate';
      if (knockout) level = 'severe';
      else if (HEAVY_WEAR_RE.test(lower) && conf >= 0.8) level = 'high';
      else if (WEAR_RE.test(lower)) level = 'moderate';
      rows.push({
        level,
        text: humanizeDefect(original),
        original,
        category: key,
        knockout,
      });
    }
  }
  rows.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || a.text.localeCompare(b.text));
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = row.original || row.text;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function marketplaceFromDefects(
  result: GradingResult,
  impacts: ImpactRow[]
): MarketplaceCondition {
  if (impacts.some((i) => i.knockout && i.level === 'severe')) return 'damaged';
  const grade = normalizeScore(result.grade);
  const heavy = impacts.some((i) => i.level === 'high' || i.level === 'severe');
  if (heavy && grade < 8) return 'heavily-played';
  if (grade < 3) return 'damaged';
  if (grade < 5) return 'heavily-played';
  if (grade < 7) return 'moderately-played';
  if (grade < 9) return 'lightly-played';
  return 'near-mint';
}

function hasBackPhoto(result: GradingResult): boolean {
  return Boolean(result.backImageUrl || result.back);
}

function psaEstimateGate(result: GradingResult): { allowed: boolean; reason: string | null } {
  if (result.retakeRecommended || result.quality?.ok === false) {
    return {
      allowed: false,
      reason:
        'Photo quality is too low for a PSA estimate. Retake on a dark mat, unsleeved, with even light.',
    };
  }
  if ((result.confidence ?? 1) < 0.5) {
    return {
      allowed: false,
      reason:
        'Photo quality is too low for a PSA estimate. Retake with sharper focus and less glare.',
    };
  }
  if (!hasBackPhoto(result)) {
    return {
      allowed: false,
      reason: 'No back photo — listing condition only. A PSA estimate needs both sides.',
    };
  }
  return { allowed: true, reason: null };
}

function highCategoryScores(result: GradingResult): boolean {
  return CATEGORY_KEYS.every((key) => {
    const data = categoryFromResult(result, key);
    if (data.withheld || data.score == null) return false;
    return normalizeScore(data.score) >= 9;
  });
}

function hypotheticalGradeWithoutKnockouts(
  result: GradingResult,
  impacts: ImpactRow[]
): number | null {
  const knockoutCats = new Set(impacts.filter((i) => i.knockout).map((i) => i.category));
  if (knockoutCats.size === 0) return null;
  const remaining = CATEGORY_KEYS.filter((k) => !knockoutCats.has(k))
    .map((k) => {
      const data = categoryFromResult(result, k);
      if (data.withheld || data.score == null) return null;
      return normalizeScore(data.score);
    })
    .filter((n): n is number => n != null);
  if (remaining.length === 0) return null;
  return Math.min(...remaining);
}

const PRICED_GRADES = [10, 9, 8] as const;

const dollars = cost.fromCentsOrNull;
const centsOrNull = (value: number | null | undefined): number | null =>
  value != null && value > 0 && cost.isWorkableDollars(value) ? cost.toCents(value) : null;

function gradesInRange(range: PsaRange): number[] {
  const out: number[] = [];
  for (let g = Math.ceil(range.low); g <= Math.floor(range.high); g += 1) out.push(g);
  return out;
}

function scenarioVerdict(
  scenarios: GradeScenario[],
  range: PsaRange | null,
  knockout: boolean
): ScenarioVerdict {
  if (!range || knockout) return 'unknown';
  const wanted = gradesInRange(range);
  const priced = scenarios.filter((s) => s.inRange && s.vsRaw != null);
  if (priced.length === 0) return 'unknown';
  const pricedGrades = new Set(priced.map((s) => s.grade));
  const unpriced = wanted.filter((g) => !pricedGrades.has(g));
  const ahead = priced.filter((s) => (s.vsRaw as number) > 0);
  if (ahead.length === priced.length)
    return unpriced.length === 0 ? 'all-ahead' : 'downside-unknown';
  if (ahead.length > 0) return 'mixed';
  // Nothing priced beats raw. An unpriced grade above the priced ones could.
  const top = Math.max(...pricedGrades);
  return unpriced.some((g) => g > top) ? 'upside-unknown' : 'all-behind';
}

function buildEconomics(
  knockout: boolean,
  psaRange: PsaRange | null,
  market: GradeMarket | null | undefined,
  userScenario: PsaMass[] | null
): GradeEconomics | null {
  const psa8 = market?.psa[8] ?? null;
  const psa9 = market?.psa[9] ?? null;
  const psa10 = market?.psa[10] ?? null;
  const raw = market?.raw ?? null;
  const spread9to10 = psa9 != null && psa10 != null && psa10 > 0 && psa9 > 0 ? psa10 - psa9 : null;
  const highStakes =
    (spread9to10 != null && spread9to10 >= 400) ||
    (psa10 != null && raw != null && psa10 - raw >= 500);

  // The copy is in hand and what it cost is not known here, so the question
  // is grade it or sell it raw now. That comparison needs no purchase price.
  const scenarioGrades = userScenario?.map((m) => m.grade) ?? [];
  const marketGrades = Object.keys(market?.psa ?? {})
    .map(Number)
    .filter((g) => Number.isInteger(g) && g >= 1 && g <= 10);
  const grades = [...new Set<number>([...PRICED_GRADES, ...scenarioGrades, ...marketGrades])].sort(
    (a, b) => b - a
  );
  const chanceOf = (grade: number): number | null => {
    if (!userScenario) return null;
    const pct = userScenario.filter((m) => m.grade === grade).reduce((sum, m) => sum + m.pct, 0);
    return cost.rateFromPercent(Math.min(100, Math.max(0, pct)));
  };
  const quote = cost.quoteGradeDecision({
    position: 'owned',
    grader: 'psa',
    paidPriceCents: null,
    rawPriceCents: centsOrNull(raw),
    outcomes: grades.map((grade) => ({
      key: String(grade),
      label: `PSA ${grade}`,
      salePriceCents: centsOrNull(market?.psa[grade]),
      probabilityPpm: chanceOf(grade),
    })),
  });
  const { result, input } = quote;

  const flat = cost.gradingCostFor(input.grading, null);
  const lowestTier = cost.PSA_FEE_SCHEDULE_ESTIMATE.tiers[0];
  const fee =
    flat.serviceFeeCents != null
      ? cost.fromCents(flat.serviceFeeCents + (flat.insuranceCents ?? 0))
      : PSA_REGULAR_FLOOR;

  const scenarios: GradeScenario[] = result.outcomes.map((o) => {
    const grade = Number(o.key);
    return {
      grade,
      label: o.label,
      price: dollars(o.salePriceCents),
      netFromHere: dollars(o.netFromHereCents),
      vsRaw: dollars(o.gradingAdvantageCents),
      inRange: psaRange != null && grade >= psaRange.low && grade <= psaRange.high,
    };
  });

  let gemHurdle: GemHurdle | null = null;
  const hit = scenarios.find((s) => s.inRange && s.vsRaw != null);
  const miss = hit ? scenarios.find((s) => s.grade === hit.grade - 1 && s.inRange) : undefined;
  if (hit && miss && !knockout) {
    const solved = cost.minGemProbabilityForDecision(
      result,
      String(hit.grade),
      String(miss.grade),
      'sell-raw'
    );
    if (solved && solved.status !== 'inverted') {
      gemHurdle = {
        hitGrade: hit.grade,
        missGrade: miss.grade,
        status: solved.status,
        chancePct: solved.status === 'threshold' ? solved.probabilityPpm / 10_000 : null,
      };
    }
  }

  let expectedSlab: number | null = null;
  let expectedUpside: number | null = null;
  let expectedRefusal: string | null = null;
  if (userScenario) {
    const upside = cost.expectedOutcomeValue(result, 'grading-advantage');
    if (upside.status === 'ok') {
      expectedUpside = cost.fromCents(upside.expectedCents);
      const slab = cost.expectedValue(
        result.outcomes.map((o) => ({
          key: o.key,
          probabilityPpm: o.probabilityPpm,
          valueCents: o.salePriceCents,
          floorCents: 0,
        }))
      );
      expectedSlab = slab.status === 'ok' ? cost.fromCents(slab.expectedCents) : null;
    } else {
      expectedRefusal = upside.message;
    }
  }

  const labelFor = (m: cost.MissingCost): string => {
    const outcome = m.outcomeKey && result.outcomes.find((o) => o.key === m.outcomeKey);
    return m.code === 'slab-price' && outcome ? `a price for ${outcome.label}` : m.label;
  };

  return {
    fee,
    feeTier: flat.tierName ?? lowestTier.name,
    gradingCost: dollars(flat.totalCents),
    feeSource: `${cost.PSA_FEE_SCHEDULE_ESTIMATE.label}. ${cost.describeProvenance(cost.PSA_FEE_SCHEDULE_ESTIMATE.provenance)}`,
    raw,
    rawNet: dollars(result.sellRaw?.sale.netCents),
    psa8,
    psa9,
    psa10,
    spread9to10,
    highStakes,
    scenarios,
    verdict: scenarioVerdict(scenarios, psaRange, knockout),
    gemHurdle,
    // What was paid is never known on this screen and is not needed for it.
    missing: [...new Set(result.missing.filter((m) => m.code !== 'paid-price').map(labelFor))],
    expectedSlab,
    expectedUpside,
    expectedRefusal,
    distribution: userScenario && userScenario.length > 0 ? userScenario : null,
  };
}

function scenarioBody(economics: GradeEconomics): string {
  const inRange = economics.scenarios.filter((s) => s.inRange);
  const priced = inRange.filter((s) => s.vsRaw != null);
  const ahead = priced.filter((s) => (s.vsRaw as number) > 0);
  const behind = priced.filter((s) => (s.vsRaw as number) <= 0);
  const amount = (s: GradeScenario) => formatUsd(Math.abs(s.vsRaw as number));
  const costs =
    economics.gradingCost != null
      ? `about ${formatUsd(economics.gradingCost)} of grading costs and selling fees`
      : 'grading costs and selling fees';

  switch (economics.verdict) {
    case 'all-ahead': {
      const lowest = priced[priced.length - 1];
      return `Every grade in the estimated range nets more than selling raw now, after ${costs}. The lowest, ${lowest.label}, is about ${amount(lowest)} ahead.`;
    }
    case 'mixed': {
      const best = ahead[0];
      const worst = behind[behind.length - 1];
      const hurdle = economics.gemHurdle;
      const bar =
        hurdle && hurdle.status === 'threshold' && hurdle.chancePct != null
          ? ` If PSA ${hurdle.hitGrade} and PSA ${hurdle.missGrade} are the only results, it takes at least a ${formatChance(hurdle.chancePct)} chance of the ${hurdle.hitGrade} to come out even. That is a bar to clear, not our estimate for this copy.`
          : '';
      return `A ${best.label} nets about ${amount(best)} more than selling raw now; a ${worst.label} nets about ${amount(worst)} less.${bar}`;
    }
    case 'downside-unknown': {
      const best = ahead[0];
      return `A ${best.label} nets about ${amount(best)} more than selling raw now, but there is no price for the lower grades in the estimated range, so the downside is unknown.`;
    }
    case 'upside-unknown': {
      const worst = behind[behind.length - 1];
      return `A ${worst.label} nets about ${amount(worst)} less than selling raw now, and there is no price for the higher grade in the estimated range. Check its comps before deciding.`;
    }
    case 'all-behind':
      return `No grade in the estimated range nets more than selling raw now, after ${costs}.`;
    default:
      return '';
  }
}

function formatChance(pct: number): string {
  return `${pct >= 10 ? Math.ceil(pct) : Math.ceil(pct * 10) / 10}%`;
}

function recommend(input: {
  identified: boolean;
  knockout: boolean;
  marketplace: MarketplaceCondition;
  psaRange: PsaRange | null;
  psaEstimateAllowed: boolean;
  economics: GradeEconomics | null;
}): { recommendation: Recommendation; title: string; body: string } {
  const { identified, knockout, marketplace, psaRange, psaEstimateAllowed, economics } = input;
  const listLike = marketplace === 'damaged' || marketplace === 'heavily-played';
  const fee = economics?.fee ?? PSA_REGULAR_FLOOR;

  if (knockout || (psaRange && psaRange.high < 7) || (!psaEstimateAllowed && listLike)) {
    const title = listLike ? `List as ${MARKETPLACE_LABEL[marketplace]}` : 'Keep this raw';
    return {
      recommendation: listLike ? 'list' : 'keep-raw',
      title: `Do not submit · ${title}`,
      body: `Our PSA ${economics?.feeTier ?? 'Regular'} estimate is about ${formatUsd(fee)}. This copy cannot reach the grades where a slab usually pays.`,
    };
  }

  if (!identified) {
    return {
      recommendation: 'identify',
      title: 'Identify this card',
      body: 'Condition is in a range where grading can matter. Match the catalog card to see live PSA comps against the fee.',
    };
  }

  if (!psaEstimateAllowed) {
    return {
      recommendation: listLike ? 'list' : 'keep-raw',
      title: listLike ? `List as ${MARKETPLACE_LABEL[marketplace]}` : 'Keep this raw',
      body: 'Fix the photos before treating this as a PSA submission candidate.',
    };
  }

  if (economics) {
    const body = scenarioBody(economics);
    switch (economics.verdict) {
      case 'all-ahead':
        return { recommendation: 'submit', title: 'Worth submitting', body };
      case 'mixed':
      case 'downside-unknown':
      case 'upside-unknown':
        return { recommendation: 'consider', title: 'Worth considering', body };
      case 'all-behind':
        return { recommendation: 'keep-raw', title: 'Keep this raw', body };
      default:
        break;
    }
  }

  if (psaRange && psaRange.low >= 9 && economics?.psa10) {
    return {
      recommendation: 'consider',
      title: 'Worth considering',
      body: 'Condition looks strong enough that the PSA 10 spread may matter. Check the comps below.',
    };
  }

  if (psaRange && psaRange.high >= 8 && !economics?.psa8 && !economics?.psa9 && !economics?.psa10) {
    return {
      recommendation: 'consider',
      title: 'Condition is in range — comps missing',
      body: 'We could not load live PSA prices for this card. Do not submit until you check current 8/9/10 comps against the fee.',
    };
  }

  return {
    recommendation: 'keep-raw',
    title: 'Keep this raw',
    body: 'Professional grading is unlikely to add value on this copy.',
  };
}

function formatUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: value >= 100 ? 0 : 2,
  }).format(value);
}

export function buildSellerCopy(decision: GradeDecision): string {
  const lines = [
    `${decision.displayName} — ${decision.marketplaceLabel} (${decision.marketplaceAbbr})`,
    '',
    'Detected:',
  ];
  const defects = decision.impacts.filter((i) => i.level !== 'minimal').slice(0, 5);
  if (defects.length === 0) {
    lines.push('• No major issues flagged in photos');
  } else {
    for (const row of defects) {
      lines.push(`• ${row.text}`);
    }
  }
  lines.push('');
  lines.push(
    'Seller notes based on photos — not a professional grade. PSA, BGS, and CGC can differ.'
  );
  return lines.join('\n');
}

export function buildGradeDecision(
  result: GradingResult,
  options?: {
    identified?: boolean;
    market?: GradeMarket | null;
    disputes?: DefectDispute[];
    /**
     * The user's own chances by PSA grade, in percent. Without it the decision
     * shows scenario results only; this module has no odds of its own.
     */
    scenario?: PsaMass[] | null;
  }
): GradeDecision {
  const disputes = options?.disputes ?? [];
  const identified = options?.identified ?? !isUnidentifiedCard(result.cardName);
  const displayName = displayCardName(result.cardName);
  const userAdjusted = disputes.some((d) => d.verdict === 'not-damage');
  const impacts = collectImpacts(result, disputes);
  const knockoutRow = impacts.find((i) => i.knockout);
  const knockout = Boolean(knockoutRow);
  const marketplace = marketplaceFromDefects(result, impacts);
  const surfaceAxis = result.axes?.surface;
  const surfaceWithheld = surfaceAxis?.status === 'withheld';
  const surfaceUnknown = Boolean(
    result.surfaceRefused || result.surfaceRetakeRecommended || surfaceWithheld
  );
  const gate = psaEstimateGate(result);
  const backendRange = result.psaRange;
  let psaRange = gate.allowed
    ? backendRange
      ? knockout
        ? {
            low: Math.min(backendRange.low, 4),
            high: Math.min(Math.max(backendRange.high, backendRange.low), 4),
          }
        : backendRange
      : psaRangeFromGrade(result.grade, {
          knockout,
          highScores: highCategoryScores(result),
        })
    : null;
  // A range from the vision service already accounts for the axes it withheld;
  // only a range worked out here, or an older report's surface flags, is widened.
  const widen = Boolean(
    result.surfaceRefused || result.surfaceRetakeRecommended || (surfaceWithheld && !backendRange)
  );
  if (psaRange && widen && !knockout) {
    psaRange = {
      low: Math.max(1, psaRange.low - 1),
      high: Math.min(10, psaRange.high + 1),
    };
  }
  const band = confidenceBand(result.confidence, result.retakeRecommended || surfaceUnknown);
  const economics = buildEconomics(knockout, psaRange, options?.market, options?.scenario ?? null);
  const rec = recommend({
    identified,
    knockout,
    marketplace,
    psaRange,
    psaEstimateAllowed: gate.allowed,
    economics,
  });

  const measured = rankedCategories(result).filter((row) => row.score != null);
  const limiter = measured[0];
  // Nothing tells the categories apart when they share a score and the first has
  // no defect, so none of them is called the weakest.
  const tied =
    limiter != null &&
    measured.length > 1 &&
    limiter.defects.length === 0 &&
    measured.every((row) => row.score === limiter.score);
  const why = knockoutRow
    ? `${knockoutRow.text} is why this copy cannot grade higher.`
    : !limiter
      ? 'No category could be measured from these photos.'
      : tied
        ? 'All measured categories score the same.'
        : `${limiter.label} is the weakest category.`;

  const hypo = hypotheticalGradeWithoutKnockouts(result, impacts);
  const counterfactual =
    knockout && hypo != null
      ? `Without the ${knockoutRow?.text.toLowerCase() ?? 'knockout defect'}, other wear would still likely cap this around ${formatPsaRange(psaRangeFromGrade(hypo, { knockout: false }))}.`
      : null;

  let confidenceReason: string;
  if (result.retakeRecommended) {
    confidenceReason = 'Low confidence — retake before using this for a listing or a submission.';
  } else if (surfaceUnknown) {
    confidenceReason =
      result.quality?.surfaceMessage ||
      (surfaceWithheld && surfaceAxis?.reason
        ? `Surface not measured: ${surfaceAxis.reason}`
        : '') ||
      'Surface is unknown from this photo (glare, sleeve, or lighting). Retake surface photos to narrow the estimate.';
  } else if (!hasBackPhoto(result)) {
    confidenceReason = 'Moderate confidence. Front only; surface on the back is unknown.';
  } else if (band === 'moderate') {
    confidenceReason =
      'Moderate confidence. Surface findings may include glare, print texture, or holofoil.';
  } else {
    confidenceReason = 'High confidence in the photos — still an estimate, not a PSA grade.';
  }

  const decision: GradeDecision = {
    identified,
    displayName,
    marketplace,
    marketplaceLabel: MARKETPLACE_LABEL[marketplace],
    marketplaceAbbr: MARKETPLACE_ABBR[marketplace],
    psaRange,
    psaRangeLabel: psaRange ? formatPsaRange(psaRange) : null,
    psaEstimateAllowed: gate.allowed,
    refuseReason: gate.reason,
    knockout,
    knockoutReason: knockoutRow?.text ?? null,
    recommendation: rec.recommendation,
    recommendationTitle: rec.title,
    recommendationBody: rec.body,
    why,
    counterfactual,
    impacts,
    confidence: band,
    confidenceReason,
    userAdjusted,
    sellerCopy: '',
    economics,
    showDistribution: Boolean(
      economics?.highStakes && gate.allowed && psaRange && psaRange.low >= 8
    ),
    surfaceUnknown,
    modelPsaRangeLabel: psaRange ? formatPsaRange(psaRange) : null,
  };
  decision.sellerCopy = buildSellerCopy(decision);
  return decision;
}

export function vaultConditionFromDecision(decision: GradeDecision): CardCondition {
  return decision.marketplace;
}

export function marketFromPrices(
  raw: number | null | undefined,
  prices?: Array<{ grader: string; grade: string; price: number | null }> | null
): GradeMarket {
  const find = (g: string): number | null => {
    const hit = prices?.find(
      (p) => p.grader.toLowerCase() === 'psa' && p.grade === g && p.price != null && p.price > 0
    );
    return hit?.price ?? null;
  };
  return {
    raw: raw != null && raw > 0 ? raw : null,
    psa: { 8: find('8'), 9: find('9'), 10: find('10') },
  };
}

export function disputeDefect(
  existing: DefectDispute[],
  defect: string,
  verdict: DisputeVerdict,
  reason?: DisputeReason
): DefectDispute[] {
  const rest = existing.filter((d) => d.defect !== defect);
  return [...rest, { defect, verdict, reason }];
}
