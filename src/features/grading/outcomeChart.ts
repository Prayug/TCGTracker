import { parseMoney } from '../../components/exchange/rangeMath';
import type { GradingResult } from '../../types/grading';
import {
  buildGradeDecision,
  type DefectDispute,
  type GemHurdle,
  type GradeMarket,
  type PsaMass,
} from './gradingDecision';

/**
 * The editable grade-outcome chart: what this copy nets at each PSA grade,
 * against selling it raw now, after the shared cost engine's fees. Prices
 * start from the comps on file and the collector can type their own. Chances
 * are only ever the collector's: nothing here supplies odds for a copy.
 */

/** What the collector typed. Empty text means "use the comps on file" for a price, "no chance given" for a chance. */
export type OutcomeInputs = {
  raw: string;
  prices: Record<number, string>;
  chances: Record<number, string>;
};

export const EMPTY_OUTCOME_INPUTS: OutcomeInputs = { raw: '', prices: {}, chances: {} };

export type PriceSource = 'comps' | 'yours' | 'none';

export type OutcomeRow = {
  grade: number;
  label: string;
  priceCents: number | null;
  priceSource: PriceSource;
  /** What selling the slab puts in hand after grading and selling costs. */
  netFromHereCents: number | null;
  /** That, minus what selling raw now puts in hand. */
  vsRawCents: number | null;
  /** Inside the PSA-style range estimated from the photos. */
  inEstimate: boolean;
  chancePct: number | null;
  /** The typed chance could not be read (not a number, or outside 0-100). */
  chanceInvalid: boolean;
  priceInvalid: boolean;
};

export type OutcomeExpected =
  | { status: 'none' }
  | { status: 'ok'; upsideCents: number; slabCents: number | null }
  | { status: 'refused'; message: string };

export type OutcomeModel = {
  rows: OutcomeRow[];
  rawCents: number | null;
  rawSource: PriceSource;
  rawInvalid: boolean;
  rawNetCents: number | null;
  gradingCostCents: number | null;
  feeTier: string;
  feeSource: string;
  /** The PSA-style range from the photos, e.g. "PSA 8–9". null: withheld. */
  estimateLabel: string | null;
  estimateWithheldReason: string | null;
  chanceTotalPct: number;
  chancesGiven: boolean;
  expected: OutcomeExpected;
  hurdle: GemHurdle | null;
  /** Largest absolute vs-raw figure, for scaling bars. 0 when nothing is priced. */
  scaleCents: number;
  missing: string[];
};

/** Grades always on the chart; grades in the photo estimate are added. */
const BASE_GRADES = [10, 9, 8, 7];

const toCents = (dollars: number | null | undefined): number | null =>
  dollars == null || !Number.isFinite(dollars) ? null : Math.round(dollars * 100);

/** A typed percent: "12", "12.5", "12%". Empty is null; anything else unreadable is NaN. */
export function parseChance(text: string | undefined): number | null {
  const t = (text ?? '').trim().replace(/%$/, '').trim();
  if (t === '') return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return Number.NaN;
  const value = Number(t);
  return value >= 0 && value <= 100 ? value : Number.NaN;
}

function typedPrice(text: string | undefined): { cents: number | null; invalid: boolean } {
  const t = (text ?? '').trim();
  if (t === '') return { cents: null, invalid: false };
  const cents = parseMoney(t);
  return cents != null && cents > 0 ? { cents, invalid: false } : { cents: null, invalid: true };
}

export function chartGrades(range: { low: number; high: number } | null): number[] {
  const grades = new Set(BASE_GRADES);
  if (range) {
    for (let g = Math.ceil(range.low); g <= Math.floor(range.high); g += 1) grades.add(g);
  }
  return [...grades].sort((a, b) => b - a);
}

export function buildOutcomeModel(
  result: GradingResult,
  options: {
    market: GradeMarket | null;
    inputs: OutcomeInputs;
    identified?: boolean;
    disputes?: DefectDispute[];
  }
): OutcomeModel {
  const { market, inputs } = options;
  // The range comes from the photos alone, so it is read before any price is attached.
  const base = buildGradeDecision(result, {
    identified: options.identified,
    disputes: options.disputes,
    market: null,
  });
  const grades = chartGrades(base.psaRange);

  const rawTyped = typedPrice(inputs.raw);
  const rawCents = rawTyped.cents ?? toCents(market?.raw ?? null);
  const rawSource: PriceSource =
    rawTyped.cents != null ? 'yours' : rawCents != null ? 'comps' : 'none';

  const priceFor = (grade: number) => {
    const typed = typedPrice(inputs.prices[grade]);
    const comps = toCents(market?.psa[grade] ?? null);
    const cents = typed.cents ?? comps;
    const source: PriceSource = typed.cents != null ? 'yours' : cents != null ? 'comps' : 'none';
    return { cents, source, invalid: typed.invalid };
  };
  const prices = new Map(grades.map((g) => [g, priceFor(g)]));

  const chances = new Map(grades.map((g) => [g, parseChance(inputs.chances[g])]));
  const given = [...chances.entries()].filter(
    (entry): entry is [number, number] => entry[1] != null && !Number.isNaN(entry[1])
  );
  const chancesGiven = given.length > 0;
  const scenario: PsaMass[] | null = chancesGiven
    ? given.map(([grade, pct]) => ({ grade, pct }))
    : null;

  const merged: GradeMarket = { raw: rawCents != null ? rawCents / 100 : null, psa: {} };
  for (const g of grades) {
    const cents = prices.get(g)?.cents ?? null;
    merged.psa[g] = cents != null ? cents / 100 : null;
  }

  const decision = buildGradeDecision(result, {
    identified: options.identified,
    disputes: options.disputes,
    market: merged,
    scenario,
  });
  const e = decision.economics;

  const rows: OutcomeRow[] = grades.map((grade) => {
    const s = e?.scenarios.find((x) => x.grade === grade);
    const price = prices.get(grade);
    const chance = chances.get(grade) ?? null;
    return {
      grade,
      label: `PSA ${grade}`,
      priceCents: price?.cents ?? null,
      priceSource: price?.source ?? 'none',
      netFromHereCents: toCents(s?.netFromHere ?? null),
      vsRawCents: toCents(s?.vsRaw ?? null),
      inEstimate:
        base.psaRange != null && grade >= base.psaRange.low && grade <= base.psaRange.high,
      chancePct: chance != null && !Number.isNaN(chance) ? chance : null,
      chanceInvalid: chance != null && Number.isNaN(chance),
      priceInvalid: price?.invalid ?? false,
    };
  });

  const total = given.reduce((sum, [, pct]) => sum + pct, 0);
  let expected: OutcomeExpected = { status: 'none' };
  if (chancesGiven && e) {
    if (e.expectedUpside != null) {
      expected = {
        status: 'ok',
        upsideCents: toCents(e.expectedUpside) as number,
        slabCents: toCents(e.expectedSlab),
      };
    } else {
      expected = {
        status: 'refused',
        message: refusalCopy(total, rows, rawCents, e.expectedRefusal),
      };
    }
  }

  const scaleCents = rows.reduce((max, r) => Math.max(max, Math.abs(r.vsRawCents ?? 0)), 0);

  return {
    rows,
    rawCents,
    rawSource,
    rawInvalid: rawTyped.invalid,
    rawNetCents: toCents(e?.rawNet ?? null),
    gradingCostCents: toCents(e?.gradingCost ?? null),
    feeTier: e?.feeTier ?? '',
    feeSource: e?.feeSource ?? '',
    estimateLabel: base.psaRangeLabel,
    estimateWithheldReason: base.psaRangeLabel ? null : base.refuseReason,
    chanceTotalPct: Math.round(total * 100) / 100,
    chancesGiven,
    expected,
    hurdle: e?.gemHurdle ?? null,
    scaleCents,
    missing: e?.missing ?? [],
  };
}

/** Plain words for why there is no expected figure; the engine's own reason is the fallback. */
function refusalCopy(
  totalPct: number,
  rows: OutcomeRow[],
  rawCents: number | null,
  engine: string | null
): string {
  if (rawCents == null) {
    return 'There is no raw price to compare against, so there is no expected result. Type what it sells for raw.';
  }
  const rounded = Math.round(totalPct * 100) / 100;
  if (Math.abs(rounded - 100) > 0.5) {
    return `Your chances add up to ${rounded}%. They need to add up to 100% before an expected result means anything.`;
  }
  const unpriced = rows.filter((r) => (r.chancePct ?? 0) > 0 && r.priceCents == null);
  if (unpriced.length > 0) {
    const names = unpriced.map((r) => r.label).join(' and ');
    return `You gave ${names} a chance but there is no price for ${unpriced.length > 1 ? 'them' : 'it'}. Type a price, or the downside would be left out.`;
  }
  return engine ?? 'There is no expected result for these inputs.';
}

/** The share of a bar, 0-1, for a vs-raw figure on the chart's scale. */
export function barShare(vsRawCents: number | null, scaleCents: number): number {
  if (vsRawCents == null || scaleCents <= 0) return 0;
  return Math.min(1, Math.abs(vsRawCents) / scaleCents);
}

const STORAGE_PREFIX = 'tcg_grade_outcome_v1:';

export function loadOutcomeInputs(reportId: string | number | null | undefined): OutcomeInputs {
  if (reportId == null || typeof localStorage === 'undefined') return EMPTY_OUTCOME_INPUTS;
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + String(reportId));
    if (!raw) return EMPTY_OUTCOME_INPUTS;
    const parsed = JSON.parse(raw) as Partial<OutcomeInputs>;
    const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 20) : '');
    const record = (v: unknown): Record<number, string> => {
      if (!v || typeof v !== 'object') return {};
      const out: Record<number, string> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const grade = Number(k);
        if (Number.isInteger(grade) && grade >= 1 && grade <= 10) out[grade] = text(val);
      }
      return out;
    };
    return {
      raw: text(parsed.raw),
      prices: record(parsed.prices),
      chances: record(parsed.chances),
    };
  } catch {
    return EMPTY_OUTCOME_INPUTS;
  }
}

export function saveOutcomeInputs(
  reportId: string | number | null | undefined,
  inputs: OutcomeInputs
): void {
  if (reportId == null || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_PREFIX + String(reportId), JSON.stringify(inputs));
  } catch {
    // Storage full or blocked: the scenario still works for this visit.
  }
}
