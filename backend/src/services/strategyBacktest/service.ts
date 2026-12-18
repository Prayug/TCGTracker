/**
 * Builds weekly price panels from the database and serves the Investments
 * strategy report: walk-forward backtests of each strategy plus what the
 * fair-entry screen would buy today.
 *
 * Raw cards use only the direct TCGplayer feed (`tcgcsv`) so every return is
 * measured on one consistent series, with the cheapest listing available as
 * the real cost of entry. Slabs use PriceCharting PSA 10 marks after
 * `cleanDailySeries`. Weeks that are carry-forward copies (no price moved)
 * are dropped and reported rather than counted as flat weeks.
 *
 * A slab's weekly value is its last print on or before the week, so each value
 * carries the date it was printed and the engine refuses to trade on a stale
 * one. Nothing about a slab's past is filtered by what it is worth today.
 */
import { dbAll } from '../../db/promisified';
import { logger } from '../../utils/logger';
import { findLastLiveTcgcsvDate, listTcgcsvDays } from '../tcgcsvPokemon';
import { CleanPoint, cleanDailySeries } from './cleanSeries';
import {
  BacktestSummary,
  BaseRate,
  PRICE_TIERS,
  COST_MODELS,
  MarketKind,
  Panel,
  PanelSeries,
  breakEvenPrice,
  currentPicks,
  priceAt,
  runBacktest,
  tierBaseRate,
  trailingReturn,
} from './engine';
import { ALL_STRATEGIES, askRatio, fairEntry, isFairEntry, isSpike } from './strategies';

const PANEL_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_WEEKS = 160;
const MIN_PRICE = { raw: 20, psa10: 50 } as const;
const TOP_N = 25;

interface PanelMeta {
  cardId: string | null;
  name: string | null;
  setName: string | null;
  imageSmall: string | null;
  lowConfidence?: boolean;
}

interface BuiltPanel {
  panel: Panel;
  meta: Map<string, PanelMeta>;
  builtAt: number;
  /** Weeks removed because nothing moved (carry-forward copies). */
  frozenWeeks: string[];
  /** Days of copies after the feed's last live day; 0 when current. */
  staleDays: number;
  lowConfidenceSeries: number;
  /** TCGplayer productId → series ids with their finish (raw only). */
  byProductId: Map<number, { id: string; finish: string }[]>;
}

const cache = new Map<MarketKind, BuiltPanel>();
const inflight = new Map<MarketKind, Promise<BuiltPanel>>();

const normalizeFinish = (v: string | null | undefined) =>
  String(v ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Weekly targets anchored on the latest date, each snapped to an available day within ±3. */
export function pickWeeklyDates(available: string[], maxWeeks = MAX_WEEKS): string[] {
  if (!available.length) return [];
  const set = new Set(available);
  const first = available[0];
  const picked: string[] = [];
  for (
    let target = available[available.length - 1];
    target >= first;
    target = addDays(target, -7)
  ) {
    for (const off of [0, -1, 1, -2, 2, -3, 3]) {
      const d = addDays(target, off);
      if (set.has(d) && !picked.includes(d)) {
        picked.push(d);
        break;
      }
    }
    if (picked.length >= maxWeeks) break;
  }
  return picked.sort();
}

/**
 * Drop weeks where (almost) no price changed versus the previous kept week:
 * those are carry-forward copies, not a market that stood still.
 */
export function dropFrozenWeeks(
  dates: string[],
  series: { prices: (number | null)[] }[],
  minChangedShare = 0.01
): { keep: number[]; frozen: string[] } {
  const keep: number[] = [];
  const frozen: string[] = [];
  for (let t = 0; t < dates.length; t++) {
    const prev = keep[keep.length - 1];
    if (prev === undefined) {
      keep.push(t);
      continue;
    }
    let both = 0;
    let changed = 0;
    for (const s of series) {
      const a = s.prices[prev];
      const b = s.prices[t];
      if (a == null || b == null) continue;
      both++;
      if (a !== b) changed++;
    }
    if (both > 100 && changed / both < minChangedShare) frozen.push(dates[t]);
    else keep.push(t);
  }
  return { keep, frozen };
}

async function buildRawPanel(): Promise<BuiltPanel> {
  const days = await listTcgcsvDays();
  const { lastLive, frozenDays } = await findLastLiveTcgcsvDate(days);
  const available = days.map((d) => d.date).filter((d) => lastLive != null && d <= lastLive);
  const dates = pickWeeklyDates(available);

  const index = new Map<string, PanelSeries>();
  const byProductId = new Map<number, { id: string; finish: string }[]>();
  for (const [t, date] of dates.entries()) {
    const rows = await dbAll<{
      uid: string;
      price: number;
      low: number | null;
      productId: number | null;
      subTypeName: string | null;
    }>(
      `SELECT uniqueIdentifier AS uid, COALESCE(marketPrice, price) AS price, lowPrice AS low,
              productId, subTypeName
       FROM price_history WHERE source = 'tcgcsv' AND date = ? AND price > 0`,
      [date]
    );
    for (const r of rows) {
      let s = index.get(r.uid);
      if (!s) {
        if (r.productId) {
          const list = byProductId.get(r.productId) ?? [];
          list.push({ id: r.uid, finish: normalizeFinish(r.subTypeName) });
          byProductId.set(r.productId, list);
        }
        s = {
          id: r.uid,
          prices: Array(dates.length).fill(null),
          lows: Array(dates.length).fill(null),
        };
        index.set(r.uid, s);
      }
      s.prices[t] = r.price;
      // 9999 is TCGCSV's "no listing" sentinel.
      s.lows![t] = r.low != null && r.low > 0 && r.low < 9999 ? r.low : null;
    }
  }

  const all = [...index.values()];
  const { keep, frozen } = dropFrozenWeeks(dates, all);
  const series = all.map((s) => ({
    id: s.id,
    prices: keep.map((t) => s.prices[t]),
    lows: keep.map((t) => s.lows![t]),
  }));

  const metaRows = await dbAll<{
    uid: string;
    cardId: string;
    cardName: string;
    setName: string;
    imageSmall: string | null;
  }>(`SELECT uniqueIdentifier AS uid, cardId, cardName, setName, imageSmall FROM card_mappings`);
  const meta = new Map<string, PanelMeta>();
  for (const m of metaRows) {
    if (index.has(m.uid)) {
      meta.set(m.uid, {
        cardId: m.cardId,
        name: m.cardName,
        setName: m.setName,
        imageSmall: m.imageSmall,
      });
    }
  }

  return {
    panel: { market: 'raw', dates: keep.map((t) => dates[t]), series },
    meta,
    builtAt: Date.now(),
    frozenWeeks: frozen,
    staleDays: frozenDays,
    lowConfidenceSeries: 0,
    byProductId,
  };
}

export interface SlabSeriesInput {
  cardId: string;
  points: { date: string; price: number }[];
}

/**
 * Weekly slab series from daily prints. Each value is the last cleaned print
 * on or before the week, with the date of the newest accepted print behind
 * that value alongside it (older than the row while a spike is held back), so
 * an old price is never passed off as fresh. A series that flip-flops between
 * levels stays in the panel for the weeks before the flip was confirmed and
 * is marked ineligible from then on.
 */
export function buildSlabSeries(
  inputs: SlabSeriesInput[],
  dates: string[]
): { series: PanelSeries[]; lowConfidenceSeries: number } {
  const series: PanelSeries[] = [];
  let lowConfidenceSeries = 0;
  for (const { cardId, points } of inputs) {
    const cleaned = cleanDailySeries(points);
    if (cleaned.lowConfidence) lowConfidenceSeries++;
    const prices: (number | null)[] = [];
    const observedOn: (string | null)[] = [];
    let j = 0;
    let last: CleanPoint | null = null;
    for (const d of dates) {
      while (j < cleaned.points.length && cleaned.points[j].date <= d) last = cleaned.points[j++];
      prices.push(last ? last.price : null);
      observedOn.push(last ? last.observedOn : null);
    }
    series.push({ id: cardId, prices, observedOn, ineligibleFrom: cleaned.lowConfidenceFrom });
  }
  return { series, lowConfidenceSeries };
}

async function buildSlabPanel(): Promise<BuiltPanel> {
  // Verified PSA 10s with sold comps; the long tail is mostly default
  // estimates. Verification and the comp count are today's values (no history
  // is kept for them); today's price is deliberately not a filter, since it
  // would remove every slab that fell and keep every one that rose.
  const cards = await dbAll<{
    cardId: string;
    variantKey: string;
    cardName: string | null;
    setName: string | null;
  }>(
    `SELECT cardId, variantKey, cardName, setName FROM graded_prices
     WHERE grader = 'psa' AND grade = '10' AND COALESCE(verified, 0) = 1
       AND COALESCE(soldListings, 0) >= 3
     GROUP BY cardId`
  );
  const wanted = new Map(cards.map((c) => [c.cardId, c]));

  // Anchor on the newest print rather than the wall clock, so the same data
  // always builds the same panel.
  const [{ lastDate } = { lastDate: null }] = await dbAll<{ lastDate: string | null }>(
    `SELECT MAX(date) AS lastDate FROM graded_price_history WHERE grader = 'psa' AND grade = '10'`
  );
  const rows = lastDate
    ? await dbAll<{ cardId: string; variantKey: string; date: string; price: number }>(
        `SELECT cardId, variantKey, date, price FROM graded_price_history
         WHERE grader = 'psa' AND grade = '10' AND price > 0
           AND date >= ?
         ORDER BY cardId, date`,
        [addDays(lastDate.slice(0, 10), -MAX_WEEKS * 7)]
      )
    : [];
  const byCard = new Map<string, { date: string; price: number }[]>();
  for (const r of rows) {
    const c = wanted.get(r.cardId);
    if (!c || c.variantKey !== r.variantKey) continue;
    const arr = byCard.get(r.cardId) ?? [];
    arr.push({ date: r.date, price: r.price });
    byCard.set(r.cardId, arr);
  }

  const available = [...new Set(rows.map((r) => r.date))].sort();
  const dates = pickWeeklyDates(available);
  const { series, lowConfidenceSeries } = buildSlabSeries(
    [...byCard].map(([cardId, points]) => ({ cardId, points })),
    dates
  );
  const meta = new Map<string, PanelMeta>();
  for (const s of series) {
    const c = wanted.get(s.id)!;
    meta.set(s.id, { cardId: s.id, name: c.cardName, setName: c.setName, imageSmall: null });
  }

  const imageRows = await dbAll<{ cardId: string; imageSmall: string | null }>(
    `SELECT cardId, MAX(imageSmall) AS imageSmall FROM card_mappings GROUP BY cardId`
  );
  for (const r of imageRows) {
    const m = meta.get(r.cardId);
    if (m) m.imageSmall = r.imageSmall;
  }

  const { keep, frozen } = dropFrozenWeeks(dates, series);
  return {
    panel: {
      market: 'psa10',
      dates: keep.map((t) => dates[t]),
      series: series.map((s) => ({
        id: s.id,
        prices: keep.map((t) => s.prices[t]),
        observedOn: keep.map((t) => s.observedOn![t]),
        ineligibleFrom: s.ineligibleFrom,
      })),
    },
    meta,
    builtAt: Date.now(),
    frozenWeeks: frozen,
    staleDays: 0,
    lowConfidenceSeries,
    byProductId: new Map(),
  };
}

async function getPanel(market: MarketKind, refresh = false): Promise<BuiltPanel> {
  const cached = cache.get(market);
  if (cached && !refresh && Date.now() - cached.builtAt < PANEL_TTL_MS) return cached;
  const running = inflight.get(market);
  if (running) return running;
  const started = Date.now();
  const p = (market === 'raw' ? buildRawPanel() : buildSlabPanel())
    .then((built) => {
      cache.set(market, built);
      logger.info('Strategy panel built', {
        market,
        weeks: built.panel.dates.length,
        series: built.panel.series.length,
        frozenWeeks: built.frozenWeeks.length,
        ms: Date.now() - started,
      });
      return built;
    })
    .finally(() => inflight.delete(market));
  inflight.set(market, p);
  return p;
}

/** Build both panels in the background so the first page load isn't cold. */
export async function warmStrategyPanels(): Promise<void> {
  for (const market of ['raw', 'psa10'] as const) {
    try {
      await getPanel(market);
    } catch (error) {
      logger.warn('Strategy panel warm-up failed', {
        market,
        error: (error as Error).message,
      });
    }
  }
}

export interface StrategyPick {
  id: string;
  cardId: string | null;
  name: string | null;
  setName: string | null;
  imageSmall: string | null;
  price: number;
  lowestListing: number | null;
  /** What you'd pay today: the higher of market and the cheapest listing. */
  entryPrice: number;
  breakEvenPrice: number;
  breakEvenPct: number;
  change4w: number | null;
  change12w: number | null;
}

export interface StrategyReport {
  market: MarketKind;
  generatedAt: string;
  horizonWeeks: number;
  minPrice: number;
  costs: (typeof COST_MODELS)[MarketKind];
  data: {
    firstDate: string | null;
    lastDate: string | null;
    weeks: number;
    series: number;
    frozenWeeks: number;
    /** Days since the feed last moved; prices after that were copies. */
    staleDays: number;
    lowConfidenceSeries: number;
  };
  notes: string[];
  strategies: Omit<BacktestSummary, 'results'>[];
  /** Fair-entry candidates today, best first. */
  picks: StrategyPick[];
  /** Cards up ≥50% in 4 weeks: historically the worst time to buy. */
  spikes: StrategyPick[];
}

/** A series flagged as flip-flopping by the panel's latest week is not shown as a live call. */
function unreliableNow(panel: Panel, series: PanelSeries): boolean {
  const last = panel.dates[panel.dates.length - 1];
  return series.ineligibleFrom != null && last != null && last >= series.ineligibleFrom;
}

function toPick(built: BuiltPanel, id: string, market: MarketKind): StrategyPick | null {
  const s = built.panel.series.find((x) => x.id === id);
  const t = built.panel.dates.length - 1;
  if (!s) return null;
  const price = priceAt(s.prices, t);
  if (price == null) return null;
  const low = s.lows ? priceAt(s.lows, t) : null;
  const entry = low != null && low > price ? low : price;
  const be = breakEvenPrice(entry, COST_MODELS[market]);
  const m = built.meta.get(id);
  return {
    id,
    cardId: m?.cardId ?? null,
    name: m?.name ?? null,
    setName: m?.setName ?? null,
    imageSmall: m?.imageSmall ?? null,
    price,
    lowestListing: low,
    entryPrice: entry,
    breakEvenPrice: Math.round(be * 100) / 100,
    breakEvenPct: be / entry - 1,
    change4w: trailingReturn(s.prices, t, 4),
    change12w: trailingReturn(s.prices, t, 12),
  };
}

export async function getStrategyReport(options: {
  market: MarketKind;
  horizonWeeks: number;
  refresh?: boolean;
}): Promise<StrategyReport> {
  const { market } = options;
  const horizonWeeks = Math.max(1, Math.min(26, Math.round(options.horizonWeeks)));
  const built = await getPanel(market, options.refresh);
  const { panel } = built;
  const minPrice = MIN_PRICE[market];
  const costs = COST_MODELS[market];

  const strategies = ALL_STRATEGIES.filter((s) => market === 'raw' || s.id !== 'fair_entry').map(
    (strategy) => {
      const { results: _results, ...summary } = runBacktest(panel, strategy, {
        horizonWeeks,
        topN: TOP_N,
        minPrice,
        costs,
        entryAtAsk: market === 'raw',
      });
      return summary;
    }
  );

  const t = panel.dates.length - 1;
  const picks =
    market === 'raw'
      ? currentPicks(panel, fairEntry, { topN: 15, minPrice })
          .map((p) => toPick(built, p.id, market))
          .filter((p): p is StrategyPick => p != null)
      : [];
  const spikes = panel.series
    .filter((s) => {
      const p = priceAt(s.prices, t);
      if (p == null || p < minPrice || !isSpike({ prices: s.prices, t })) return false;
      if (unreliableNow(panel, s)) return false;
      // A 5x+ jump in four weeks is far more often a bad print than a market.
      const r = trailingReturn(s.prices, t, 4);
      return r != null && r < 4;
    })
    .map((s) => toPick(built, s.id, market))
    .filter((p): p is StrategyPick => p != null)
    .sort((a, b) => (b.change4w ?? 0) - (a.change4w ?? 0))
    .slice(0, 8);

  const notes: string[] = [];
  if (built.staleDays > 0) {
    notes.push(
      `TCGplayer prices stopped updating after ${panel.dates[t]}; the ${built.staleDays} days since were copies of that day. Results and picks use prices up to ${panel.dates[t]}.`
    );
  }
  const formations = strategies[0]?.formations ?? 0;
  if (built.frozenWeeks.length > 0) {
    notes.push(
      `${built.frozenWeeks.length} weekly snapshots were exact copies of an earlier week and were left out.`
    );
  }
  if (formations < 8) {
    notes.push(
      `Only ${formations} test windows at a ${horizonWeeks}-week horizon. Treat results as anecdotal until more history is backfilled.`
    );
  }
  if (market === 'psa10' && built.lowConfidenceSeries > 0) {
    notes.push(
      `${built.lowConfidenceSeries} slabs are left out from the week their price started jumping back and forth between levels.`
    );
  }
  const coverage = strategies[0]?.labelCoverage;
  if (coverage && coverage.candidates > 0) {
    const unmeasured = coverage.staleEntry + coverage.missingExit;
    if (unmeasured > 0) {
      notes.push(
        `${unmeasured.toLocaleString('en-US')} of ${coverage.candidates.toLocaleString('en-US')} possible round trips had no fresh price at the buy or sell week and were not scored.`
      );
    }
    const censored = coverage.censoredUp + coverage.censoredDown;
    if (censored > 0) {
      notes.push(
        `${censored.toLocaleString('en-US')} outcomes that moved more than 5x (${coverage.censoredUp.toLocaleString('en-US')} up, ${coverage.censoredDown.toLocaleString('en-US')} down) were treated as bad prints and left out.`
      );
    }
  }

  return {
    market,
    generatedAt: new Date(built.builtAt).toISOString(),
    horizonWeeks,
    minPrice,
    costs,
    data: {
      firstDate: panel.dates[0] ?? null,
      lastDate: panel.dates[t] ?? null,
      weeks: panel.dates.length,
      series: panel.series.filter((x) => !unreliableNow(panel, x)).length,
      frozenWeeks: built.frozenWeeks.length,
      staleDays: built.staleDays,
      lowConfidenceSeries: built.lowConfidenceSeries,
    },
    notes,
    strategies,
    picks,
    spikes,
  };
}

export interface PositionCheck {
  market: MarketKind;
  asOf: string | null;
  staleDays: number;
  price: number;
  lowestListing: number | null;
  entryPrice: number;
  breakEvenPrice: number;
  breakEvenPct: number;
  change4w: number | null;
  change12w: number | null;
  /** Std-dev of weekly returns over the last 12 weeks. */
  weeklyVolatility: number | null;
  spike: boolean;
  fairEntry: boolean;
  askRatio: number | null;
  baseRate: BaseRate | null;
  costs: (typeof COST_MODELS)[MarketKind];
}

export interface CardCheck {
  cardId: string;
  horizonWeeks: number;
  raw: PositionCheck | null;
  psa10: PositionCheck | null;
}

const baseRateCache = new Map<string, BaseRate | null>();

function weeklyVol(prices: (number | null)[], t: number, weeks = 12): number | null {
  const rets: number[] = [];
  for (let i = Math.max(1, t - weeks + 1); i <= t; i++) {
    const a = priceAt(prices, i - 1);
    const b = priceAt(prices, i);
    if (a != null && b != null) rets.push(Math.log(b / a));
  }
  if (rets.length < 4) return null;
  const m = rets.reduce((x, y) => x + y, 0) / rets.length;
  return Math.sqrt(rets.reduce((acc, r) => acc + (r - m) ** 2, 0) / (rets.length - 1));
}

function checkSeries(
  built: BuiltPanel,
  series: PanelSeries,
  horizonWeeks: number
): PositionCheck | null {
  const { panel } = built;
  const market = panel.market;
  const t = panel.dates.length - 1;
  const price = priceAt(series.prices, t);
  if (price == null) return null;
  const low = series.lows ? priceAt(series.lows, t) : null;
  const entry = low != null && low > price ? low : price;
  const costs = COST_MODELS[market];
  const be = breakEvenPrice(entry, costs);
  const ctx = { prices: series.prices, lows: series.lows, t };

  const tier = PRICE_TIERS.findIndex(([lo, hi]) => price >= lo && (hi == null || price < hi));
  const tierKey = `${market}:${built.builtAt}:${horizonWeeks}:${tier}`;
  let baseRate = baseRateCache.get(tierKey);
  if (baseRate === undefined) {
    baseRate = tierBaseRate(panel, price, { horizonWeeks, costs, entryAtAsk: market === 'raw' });
    if (baseRateCache.size > 2000) baseRateCache.clear();
    baseRateCache.set(tierKey, baseRate);
  }

  return {
    market,
    asOf: panel.dates[t] ?? null,
    staleDays: built.staleDays,
    price,
    lowestListing: low,
    entryPrice: entry,
    breakEvenPrice: Math.round(be * 100) / 100,
    breakEvenPct: be / entry - 1,
    change4w: trailingReturn(series.prices, t, 4),
    change12w: trailingReturn(series.prices, t, 12),
    weeklyVolatility: weeklyVol(series.prices, t),
    spike: isSpike(ctx),
    fairEntry: market === 'raw' && isFairEntry(ctx),
    askRatio: askRatio(ctx),
    baseRate,
    costs,
  };
}

/** Investment check for one card: raw finish (TCGplayer) and its PSA 10. */
export async function getCardCheck(options: {
  cardId: string;
  variant?: string;
  /** TCGplayer productId when the client knows it. */
  productId?: number;
  horizonWeeks?: number;
}): Promise<CardCheck> {
  const horizonWeeks = Math.max(1, Math.min(26, Math.round(options.horizonWeeks ?? 8)));
  const [rawPanel, slabPanel] = await Promise.all([getPanel('raw'), getPanel('psa10')]);

  // Catalog cards (base1-4) and TCGplayer products (tcgcsv-…) share a productId.
  const ids = await dbAll<{ productId: number | null; tcgplayerProductId: string | null }>(
    `SELECT productId, tcgplayerProductId FROM card_mappings WHERE cardId = ?`,
    [options.cardId]
  );
  const productIds = new Set<number>();
  if (options.productId) productIds.add(options.productId);
  for (const r of ids) {
    const n = Number(r.tcgplayerProductId ?? r.productId);
    if (Number.isFinite(n) && n > 0) productIds.add(n);
  }
  const wanted = normalizeFinish(options.variant);
  const candidates = [...productIds].flatMap((pid) => rawPanel.byProductId.get(pid) ?? []);
  const match = candidates.find((c) => c.finish === wanted) ?? candidates[0];
  const rawSeries = match ? rawPanel.panel.series.find((s) => s.id === match.id) : undefined;

  const slab = slabPanel.panel.series.find(
    (s) => s.id === options.cardId && !unreliableNow(slabPanel.panel, s)
  );
  return {
    cardId: options.cardId,
    horizonWeeks,
    raw: rawSeries ? checkSeries(rawPanel, rawSeries, horizonWeeks) : null,
    psa10: slab ? checkSeries(slabPanel, slab, horizonWeeks) : null,
  };
}
