/**
 * Walk-forward, cross-sectional strategy backtest over a weekly price panel.
 *
 * At every formation week a strategy ranks the cards it is allowed to see
 * (only prices up to that week), "buys" its top picks at market, and sells
 * them `horizonWeeks` later net of marketplace fees and shipping. The same is
 * done for every eligible card (the universe) so a strategy is judged on what
 * it adds over buying cards at random, not on the market's direction.
 *
 * The sale is dated by the calendar, not by counting rows: the exit is the
 * panel week nearest `formation + horizon` inside the shared label policy's
 * tolerance, and both the entry and the exit must be real prints from those
 * weeks rather than an older price carried forward. Round trips that cannot be
 * measured that way are counted in `labelCoverage`, never scored as flat.
 *
 * Pure: no DB, no network. `service.ts` builds the panel.
 */
import { cost } from '@tcgtracker/shared';
import {
  DEFAULT_LABEL_POLICY,
  LabelPolicy,
  addDays,
  minElapsedDaysForHorizon,
  toleranceDaysForHorizon,
} from '../../research/labels/policy';

export type MarketKind = 'raw' | 'psa10';

/**
 * The selling and buying terms of a round trip, in dollars as the strategy
 * report publishes them. The arithmetic is the shared cost engine's
 * (`cost.netSale`, integer cents), so these agree with every other screen.
 */
export interface CostModel {
  /** Marketplace + payment fee taken from the sale price (0.1325 = 13.25%). */
  sellFeePct: number;
  /** Fixed per-sale fee (payment processing). */
  sellFixedFee: number;
  /** Shipping the seller pays on the way out. */
  sellShipping: number;
  /** Shipping/tax the buyer pays on the way in, as a flat amount. */
  buyShipping: number;
}

function costModelFrom(sale: cost.SaleTerms, buyShippingCents: number): Readonly<CostModel> {
  return Object.freeze({
    sellFeePct: (sale.marketplaceFeePpm + sale.paymentFeePpm) / cost.PPM,
    sellFixedFee: cost.fromCents(sale.fixedFeeCents),
    sellShipping: cost.fromCents(sale.sellerShippingCents),
    buyShipping: cost.fromCents(buyShippingCents),
  });
}

/** The shared engine's default terms: a raw card in a tracked envelope, a slab with insurance. */
export const COST_MODELS: Readonly<Record<MarketKind, Readonly<CostModel>>> = {
  raw: costModelFrom(
    cost.DEFAULT_COST_ASSUMPTIONS.rawSale,
    cost.DEFAULT_COST_ASSUMPTIONS.rawPurchaseShippingCents
  ),
  psa10: costModelFrom(
    cost.DEFAULT_COST_ASSUMPTIONS.slabSale,
    cost.DEFAULT_COST_ASSUMPTIONS.slabPurchaseShippingCents
  ),
};

interface EngineTerms {
  sale: cost.SaleTerms;
  buyShippingCents: number;
}

// Worked out once per cost model (treated as immutable; the shared ones are
// frozen): a report prices millions of round trips.
const engineTerms = new WeakMap<CostModel, EngineTerms>();

function termsOf(costs: CostModel): EngineTerms {
  let terms = engineTerms.get(costs);
  if (!terms) {
    terms = {
      sale: {
        marketplaceFeePpm: cost.rateFromFraction(costs.sellFeePct),
        paymentFeePpm: 0,
        fixedFeeCents: cost.toCents(costs.sellFixedFee),
        sellerShippingCents: cost.toCents(costs.sellShipping),
      },
      buyShippingCents: cost.toCents(costs.buyShipping),
    };
    engineTerms.set(costs, terms);
  }
  return terms;
}

export function saleTermsFor(costs: CostModel): cost.SaleTerms {
  return { ...termsOf(costs).sale };
}

function buyCostCents(price: number, costs: CostModel): number {
  return cost.toCents(price) + termsOf(costs).buyShippingCents;
}

function saleProceedsCents(price: number, costs: CostModel): number {
  return cost.netSale(cost.toCents(price), termsOf(costs).sale).netCents;
}

export function buyCost(price: number, costs: CostModel): number {
  return cost.fromCents(buyCostCents(price, costs));
}

/** `cost.netSale`: the sale price less the fee (billed to the cent), fixed fee and postage. */
export function saleProceeds(price: number, costs: CostModel): number {
  return cost.fromCents(saleProceedsCents(price, costs));
}

/** Round-trip return after fees: what you keep relative to what you paid. */
export function netReturn(buyPrice: number, sellPrice: number, costs: CostModel): number {
  return saleProceedsCents(sellPrice, costs) / buyCostCents(buyPrice, costs) - 1;
}

/** Lowest sale price, in whole cents, whose proceeds cover what the card cost. */
export function breakEvenPrice(buyPrice: number, costs: CostModel): number {
  const terms = termsOf(costs).sale;
  const hurdle = buyCostCents(buyPrice, costs);
  const covers = (cents: number) => cost.netSale(cents, terms).netCents >= hurdle;
  const keep = cost.PPM - terms.marketplaceFeePpm - terms.paymentFeePpm;
  const needed = hurdle + terms.fixedFeeCents + terms.sellerShippingCents;
  // The closed form lands within a cent of the answer; the fee is billed to
  // the cent, so step to the exact lowest price that covers the hurdle.
  let cents = Math.max(0, Math.ceil((needed * cost.PPM) / keep));
  while (cents > 0 && covers(cents - 1)) cents--;
  while (!covers(cents)) cents++;
  return cost.fromCents(cents);
}

export interface PanelSeries {
  id: string;
  /** Aligned to `Panel.dates`; null where the card had no clean price that week. */
  prices: (number | null)[];
  /** Lowest listing each week, when the feed has one (raw TCGplayer only). */
  lows?: (number | null)[];
  /**
   * Date of the print behind each weekly value, for feeds whose weekly value
   * is the last print on or before the week. Absent: printed on the week date.
   */
  observedOn?: (string | null)[];
  /**
   * First date the series was known to be unreliable. It is not bought from
   * that week on; earlier formations still use it, because nobody could have
   * known then.
   */
  ineligibleFrom?: string | null;
}

export interface Panel {
  market: MarketKind;
  /** Weekly formation dates, ascending (YYYY-MM-DD). */
  dates: string[];
  series: PanelSeries[];
}

/** What a strategy may look at: prices up to and including week `t`. */
export interface SignalContext {
  prices: (number | null)[];
  lows?: (number | null)[];
  t: number;
}

export interface Strategy {
  id: string;
  label: string;
  /** One sentence a collector can read. */
  description: string;
  /** Higher = more attractive. null = not a candidate this week. */
  score: (ctx: SignalContext) => number | null;
  /** Buy every candidate instead of the top N (screens rather than rankings). */
  takeAll?: boolean;
}

export interface BacktestOptions {
  horizonWeeks: number;
  /** Picks per formation week. */
  topN: number;
  /** Cards below this price at formation are ignored (fees swamp them). */
  minPrice: number;
  costs: CostModel;
  /** Forward prints more than this multiple away from entry are treated as bad data. */
  maxForwardMultiple?: number;
  /**
   * Pay max(market, lowest listing) on entry. Market price can sit below every
   * listing, and a backtest that buys there books returns nobody could get.
   */
  entryAtAsk?: boolean;
  labelPolicy?: LabelPolicy;
}

/** Where a formation week's round trips can be closed. */
export interface ExitPlan {
  /** Panel weeks inside the exit window, best first. Empty when there is none. */
  exitIndexes: number[];
  /** Oldest print date that still counts as this week's entry price. */
  entryFloor: string;
  /** Oldest print date that counts as the exit price. */
  exitFloor: string;
  /** The window had not closed by the panel's last week. */
  immature: boolean;
}

/**
 * Exit weeks for every formation week under the label policy: the newest week
 * at or before `formation + horizon` inside the tolerance wins, then the
 * earliest one after it.
 */
export function planExits(
  dates: string[],
  horizonWeeks: number,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): ExitPlan[] {
  const horizonDays = horizonWeeks * 7;
  const tolerance = toleranceDaysForHorizon(horizonDays, policy);
  const minElapsed = minElapsedDaysForHorizon(horizonDays, policy);
  const lastDate = dates[dates.length - 1] ?? '';
  return dates.map((date, t) => {
    const target = addDays(date, horizonDays);
    const windowStart = addDays(target, -tolerance);
    const windowEnd = addDays(target, tolerance);
    const earliest = addDays(date, minElapsed);
    const exitFloor = windowStart > earliest ? windowStart : earliest;
    const before: number[] = [];
    const after: number[] = [];
    for (let e = t + 1; e < dates.length && dates[e] <= windowEnd; e++) {
      if (dates[e] < exitFloor) continue;
      if (dates[e] <= target) before.unshift(e);
      else after.push(e);
    }
    return {
      exitIndexes: [...before, ...after],
      entryFloor: addDays(date, -tolerance),
      exitFloor,
      immature: windowEnd > lastDate,
    };
  });
}

export type RoundTripStatus =
  | 'resolved'
  | 'not_a_candidate'
  | 'stale_entry'
  | 'missing_exit'
  | 'immature'
  | 'censored_up'
  | 'censored_down';

export interface RoundTrip {
  status: RoundTripStatus;
  market: number | null;
  entry: number | null;
  exit: number | null;
}

const NOT_A_CANDIDATE: RoundTrip = {
  status: 'not_a_candidate',
  market: null,
  entry: null,
  exit: null,
};

/** One card bought at week `t` and sold at its planned exit, or why it cannot be measured. */
export function roundTrip(
  dates: string[],
  s: PanelSeries,
  t: number,
  plan: ExitPlan,
  options: { entryAtAsk: boolean; maxForwardMultiple: number }
): RoundTrip {
  const market = priceAt(s.prices, t);
  const entry = entryPrice(s, t, options.entryAtAsk);
  if (market == null || entry == null) return NOT_A_CANDIDATE;
  if (s.ineligibleFrom != null && dates[t] >= s.ineligibleFrom) return NOT_A_CANDIDATE;
  const open = { market, entry, exit: null };
  if (s.observedOn && (s.observedOn[t] ?? '') < plan.entryFloor) {
    return { status: 'stale_entry', ...open };
  }
  let exit: number | null = null;
  for (const e of plan.exitIndexes) {
    const price = priceAt(s.prices, e);
    if (price == null) continue;
    if (s.observedOn && (s.observedOn[e] ?? '') < plan.exitFloor) continue;
    exit = price;
    break;
  }
  if (exit == null) return { status: plan.immature ? 'immature' : 'missing_exit', ...open };
  if (exit / market > options.maxForwardMultiple) return { status: 'censored_up', ...open, exit };
  if (market / exit > options.maxForwardMultiple) {
    return { status: 'censored_down', ...open, exit };
  }
  return { status: 'resolved', market, entry, exit };
}

/** How many candidate round trips could be measured, and why the rest could not. */
export interface RoundTripCoverage {
  candidates: number;
  resolved: number;
  /** The entry price was an older print carried into the formation week. */
  staleEntry: number;
  /** The exit window closed without a print inside it. */
  missingExit: number;
  /** The exit window is still open. */
  immature: number;
  /** Outcomes dropped as bad data for moving more than `maxForwardMultiple`. */
  censoredUp: number;
  censoredDown: number;
}

const emptyCoverage = (): RoundTripCoverage => ({
  candidates: 0,
  resolved: 0,
  staleEntry: 0,
  missingExit: 0,
  immature: 0,
  censoredUp: 0,
  censoredDown: 0,
});

function countRoundTrip(coverage: RoundTripCoverage, status: RoundTripStatus): void {
  if (status === 'not_a_candidate') return;
  coverage.candidates++;
  if (status === 'resolved') coverage.resolved++;
  else if (status === 'stale_entry') coverage.staleEntry++;
  else if (status === 'missing_exit') coverage.missingExit++;
  else if (status === 'immature') coverage.immature++;
  else if (status === 'censored_up') coverage.censoredUp++;
  else coverage.censoredDown++;
}

/** What you'd actually pay at week t. */
export function entryPrice(s: PanelSeries, t: number, atAsk: boolean): number | null {
  const market = priceAt(s.prices, t);
  if (market == null) return null;
  const low = atAsk && s.lows ? priceAt(s.lows, t) : null;
  return low != null && low > market ? low : market;
}

export interface FormationResult {
  date: string;
  /** Week the picks were sold. */
  exitDate: string;
  picks: number;
  universe: number;
  pickMeanNet: number;
  pickMedianNet: number;
  pickHitRate: number;
  universeMeanNet: number;
  universeMedianNet: number;
  /** pickMeanNet − universeMeanNet. */
  excess: number;
}

export interface BacktestSummary {
  strategyId: string;
  label: string;
  description: string;
  market: MarketKind;
  horizonWeeks: number;
  topN: number;
  minPrice: number;
  formations: number;
  firstFormation: string | null;
  lastFormation: string | null;
  /** Share of formation weeks where picks beat the universe. */
  beatRate: number;
  meanExcess: number;
  pickMeanNet: number;
  pickMedianNet: number;
  pickHitRate: number;
  universeMeanNet: number;
  universeMedianNet: number;
  universeHitRate: number;
  /** $1 compounded over non-overlapping holding periods. */
  equity: { date: string; strategy: number; universe: number }[];
  results: FormationResult[];
  labelPolicyVersion: string;
  /** Universe round trips at or above the price floor, by whether they could be measured. */
  labelCoverage: RoundTripCoverage;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Price at week t (exact; strategies handle their own lookback gaps). */
export function priceAt(prices: (number | null)[], t: number): number | null {
  const p = t >= 0 && t < prices.length ? prices[t] : null;
  return p != null && Number.isFinite(p) && p > 0 ? p : null;
}

/** Trailing simple return over `weeks`, or null when either end is missing. */
export function trailingReturn(prices: (number | null)[], t: number, weeks: number): number | null {
  const now = priceAt(prices, t);
  const then = priceAt(prices, t - weeks);
  return now != null && then != null ? now / then - 1 : null;
}

export function runBacktest(
  panel: Panel,
  strategy: Strategy,
  options: BacktestOptions
): BacktestSummary {
  const { horizonWeeks, topN, minPrice, costs } = options;
  const policy = options.labelPolicy ?? DEFAULT_LABEL_POLICY;
  const tripOptions = {
    entryAtAsk: options.entryAtAsk ?? false,
    maxForwardMultiple: options.maxForwardMultiple ?? 5,
  };
  const plans = planExits(panel.dates, horizonWeeks, policy);
  const labelCoverage = emptyCoverage();
  const results: FormationResult[] = [];
  const allPickNets: number[] = [];
  const allUniverseNets: number[] = [];

  for (let t = 0; t < panel.dates.length; t++) {
    const plan = plans[t];
    const scored: { score: number; net: number }[] = [];
    const universeNets: number[] = [];
    for (const s of panel.series) {
      const trip = roundTrip(panel.dates, s, t, plan, tripOptions);
      if (trip.market == null || trip.market < minPrice) continue;
      countRoundTrip(labelCoverage, trip.status);
      if (trip.status !== 'resolved') continue;
      const net = netReturn(trip.entry as number, trip.exit as number, costs);
      universeNets.push(net);
      const score = strategy.score({ prices: s.prices, lows: s.lows, t });
      if (score != null && Number.isFinite(score)) scored.push({ score, net });
    }
    if (universeNets.length < topN * 2 || scored.length < Math.min(topN, 5)) continue;

    scored.sort((a, b) => b.score - a.score);
    const picks = (strategy.takeAll ? scored : scored.slice(0, topN)).map((p) => p.net);
    allPickNets.push(...picks);
    allUniverseNets.push(...universeNets);
    const pickMeanNet = mean(picks);
    const universeMeanNet = mean(universeNets);
    results.push({
      date: panel.dates[t],
      exitDate: panel.dates[plan.exitIndexes[0]],
      picks: picks.length,
      universe: universeNets.length,
      pickMeanNet,
      pickMedianNet: median(picks),
      pickHitRate: picks.filter((n) => n > 0).length / picks.length,
      universeMeanNet,
      universeMedianNet: median(universeNets),
      excess: pickMeanNet - universeMeanNet,
    });
  }

  // Compound only non-overlapping holds so the curve is something you could
  // actually have earned with one pot of money.
  const equity: BacktestSummary['equity'] = [];
  let eqS = 1;
  let eqU = 1;
  let nextAllowed = '';
  for (const r of results) {
    if (r.date < nextAllowed) continue;
    eqS *= 1 + r.pickMeanNet;
    eqU *= 1 + r.universeMeanNet;
    equity.push({ date: r.exitDate, strategy: eqS, universe: eqU });
    nextAllowed = r.exitDate;
  }

  return {
    strategyId: strategy.id,
    label: strategy.label,
    description: strategy.description,
    market: panel.market,
    horizonWeeks,
    topN,
    minPrice,
    formations: results.length,
    firstFormation: results[0]?.date ?? null,
    lastFormation: results[results.length - 1]?.date ?? null,
    beatRate: results.length ? results.filter((r) => r.excess > 0).length / results.length : 0,
    meanExcess: mean(results.map((r) => r.excess)),
    pickMeanNet: mean(allPickNets),
    pickMedianNet: median(allPickNets),
    pickHitRate: allPickNets.length
      ? allPickNets.filter((n) => n > 0).length / allPickNets.length
      : 0,
    universeMeanNet: mean(allUniverseNets),
    universeMedianNet: median(allUniverseNets),
    universeHitRate: allUniverseNets.length
      ? allUniverseNets.filter((n) => n > 0).length / allUniverseNets.length
      : 0,
    equity,
    results,
    labelPolicyVersion: policy.version,
    labelCoverage,
  };
}

/** Rank the latest week with a strategy; what it would buy today. */
export function currentPicks(
  panel: Panel,
  strategy: Strategy,
  options: { topN: number; minPrice: number }
): { id: string; score: number; price: number }[] {
  const t = panel.dates.length - 1;
  if (t < 0) return [];
  const out: { id: string; score: number; price: number }[] = [];
  for (const s of panel.series) {
    const price = priceAt(s.prices, t);
    if (price == null || price < options.minPrice) continue;
    if (s.ineligibleFrom != null && panel.dates[t] >= s.ineligibleFrom) continue;
    const score = strategy.score({ prices: s.prices, lows: s.lows, t });
    if (score != null && Number.isFinite(score)) out.push({ id: s.id, score, price });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, options.topN);
}

export interface BaseRate {
  label: string;
  minPrice: number;
  maxPrice: number | null;
  horizonWeeks: number;
  samples: number;
  medianNet: number;
  p25Net: number;
  p75Net: number;
  /** Share of round trips that made money after costs. */
  hitRate: number;
}

export const PRICE_TIERS: [number, number | null][] = [
  [5, 20],
  [20, 50],
  [50, 150],
  [150, 500],
  [500, null],
];

const quantile = (sorted: number[], q: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0;

/**
 * What every round trip in a price tier did historically: buy at week t (at
 * the ask when known), sell `horizonWeeks` later net of costs.
 */
export function tierBaseRate(
  panel: Panel,
  price: number,
  options: { horizonWeeks: number; costs: CostModel; entryAtAsk: boolean }
): BaseRate | null {
  const tier = PRICE_TIERS.find(([lo, hi]) => price >= lo && (hi == null || price < hi));
  if (!tier) return null;
  const [lo, hi] = tier;
  const nets: number[] = [];
  const plans = planExits(panel.dates, options.horizonWeeks);
  const tripOptions = { entryAtAsk: options.entryAtAsk, maxForwardMultiple: 5 };
  for (let t = 0; t < panel.dates.length; t++) {
    if (plans[t].exitIndexes.length === 0) continue;
    for (const s of panel.series) {
      const market = priceAt(s.prices, t);
      if (market == null || market < lo || (hi != null && market >= hi)) continue;
      const trip = roundTrip(panel.dates, s, t, plans[t], tripOptions);
      if (trip.status !== 'resolved') continue;
      nets.push(netReturn(trip.entry as number, trip.exit as number, options.costs));
    }
  }
  if (nets.length < 30) return null;
  nets.sort((a, b) => a - b);
  return {
    label: hi == null ? `$${lo}+` : `$${lo}–${hi}`,
    minPrice: lo,
    maxPrice: hi,
    horizonWeeks: options.horizonWeeks,
    samples: nets.length,
    medianNet: quantile(nets, 0.5),
    p25Net: quantile(nets, 0.25),
    p75Net: quantile(nets, 0.75),
    hitRate: nets.filter((n) => n > 0).length / nets.length,
  };
}
