/**
 * One label policy for every forecast evaluation (raw, statistical, slab,
 * strategy backtests and the forward-test trackers).
 *
 * A label answers one question: "what did this asset trade at, on the same
 * price basis, `horizonDays` after the decision date?" It is resolved only from
 * a quote inside a horizon-relative window around the target date. Anything
 * else is reported as `missing` or `immature` and never as a 0% outcome.
 *
 * Pure: no database, no clock. The caller passes `now` (the evaluation clock).
 */

export const LABEL_POLICY_VERSION = 'forecast-label/1';

export type LabelStatus = 'resolved' | 'immature' | 'missing';

export type LabelReason =
  /** A same-basis quote inside the window was found. */
  | 'in_window'
  /** The window has not closed yet and no qualifying quote has arrived. */
  | 'window_open'
  /** No usable entry quote at or before the decision date. */
  | 'no_entry'
  /** The entry quote was too old at the decision date to stand for "price now". */
  | 'stale_entry'
  /** Nothing at all was quoted after the decision date. */
  | 'no_quote_after_entry'
  /** Quotes exist after the decision date, but none inside the window. */
  | 'outside_tolerance'
  /** A quote sits inside the window but too soon after the decision date. */
  | 'insufficient_elapsed'
  /** The only in-window quotes are carried-forward copies of an older print. */
  | 'stale_copy'
  /** In-window quotes exist only on a different price basis. */
  | 'basis_mismatch';

/**
 * `as_known`: every input carried a first-seen time at or before `now`.
 * `retrospective`: at least one input had no first-seen time, so the label is
 * what today's database says happened, not provably what was knowable then.
 */
export type LabelKnowledge = 'as_known' | 'retrospective';

export interface LabelPolicy {
  version: string;
  /** Half-width of the target window as a share of the horizon. */
  toleranceFraction: number;
  minToleranceDays: number;
  maxToleranceDays: number;
  /** The outcome quote must be at least this share of the horizon after the decision date. */
  minElapsedFraction: number;
  /**
   * Oldest entry quote accepted at the decision date. `'tolerance'` reuses the
   * horizon's tolerance; a number is absolute days; null skips the check (used
   * when the entry price was recorded at prediction time).
   */
  maxEntryAgeDays: 'tolerance' | number | null;
  /**
   * Treat an in-window quote whose price never moved since the entry as a
   * carried-forward copy. Off by default: daily marks legitimately repeat, so
   * the flag is reported (`unchangedSinceEntry`) instead of enforced.
   */
  unchangedSinceEntryIsStale: boolean;
}

export const DEFAULT_LABEL_POLICY: LabelPolicy = Object.freeze({
  version: LABEL_POLICY_VERSION,
  toleranceFraction: 0.1,
  minToleranceDays: 1,
  maxToleranceDays: 14,
  minElapsedFraction: 0.75,
  maxEntryAgeDays: 'tolerance',
  unchangedSinceEntryIsStale: false,
});

/** One dated quote on a named price basis (source, grade, finish). */
export interface LabelObservation {
  /** Calendar date the row is filed under (YYYY-MM-DD; a time suffix is ignored). */
  date: string;
  price: number;
  /** Same-basis key. Labels never cross bases (sold comps vs asks, PSA 10 vs raw). */
  basis: string;
  /**
   * Date the price was actually printed when the row is a known carry-forward
   * copy (weekly panels, frozen feed days). Defaults to `date`.
   */
  observedOn?: string | null;
  /** When this row first existed in our data, if recorded. */
  firstSeenAt?: string | null;
}

export interface LabelEntry {
  date: string;
  price: number;
  basis: string;
  firstSeenAt?: string | null;
}

export interface LabelRequest {
  /** Decision date T (YYYY-MM-DD). */
  asOf: string;
  horizonDays: number;
  /** Price the forecast was made from, or null to derive it from `observations`. */
  entry?: LabelEntry | null;
  /** Basis to use when the entry is derived; defaults to the newest quote at or before T. */
  basis?: string;
  observations: readonly LabelObservation[];
  /** Evaluation clock (YYYY-MM-DD). Quotes dated or first seen after it are invisible. */
  now: string;
  policy?: LabelPolicy;
}

export interface ForecastLabel {
  status: LabelStatus;
  reason: LabelReason;
  policyVersion: string;
  knowledge: LabelKnowledge;
  asOf: string;
  horizonDays: number;
  targetDate: string;
  toleranceDays: number;
  minElapsedDays: number;
  windowStart: string;
  windowEnd: string;
  /** First date on which this label can no longer change (barring revised data). */
  maturesOn: string;
  basis: string | null;
  entryDate: string | null;
  entryPrice: number | null;
  /** Days between the entry quote and the decision date. */
  entryAgeDays: number | null;
  exitDate: string | null;
  exitPrice: number | null;
  /** (exit − entry) / entry on integer cents; null unless resolved. */
  realizedReturn: number | null;
  /** exitDate − targetDate in days (negative = early); null unless resolved. */
  realizedLagDays: number | null;
  /** exitDate − entryDate: the holding period the return actually covers. */
  realizedDays: number | null;
  /** Resolved, but no quote between entry and exit ever differed from the entry price. */
  unchangedSinceEntry: boolean;
}

const DAY_MS = 86_400_000;

/** Normalizes `YYYY-MM-DD` or an ISO timestamp to a UTC calendar date. */
export function toIsoDate(value: string): string {
  const day = value.length > 10 ? value.slice(0, 10) : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return day;
}

function dayNumber(isoDate: string): number {
  return Math.round(Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS);
}

export function addDays(isoDate: string, days: number): string {
  return new Date((dayNumber(toIsoDate(isoDate)) + days) * DAY_MS).toISOString().slice(0, 10);
}

/** b − a in whole days. */
export function daysBetween(a: string, b: string): number {
  return dayNumber(toIsoDate(b)) - dayNumber(toIsoDate(a));
}

/** Strips float noise (7 * 0.1 = 0.7000000000000001) before a ceiling. */
function roundShare(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export function targetDateFor(asOf: string, horizonDays: number): string {
  return addDays(asOf, horizonDays);
}

export function toleranceDaysForHorizon(
  horizonDays: number,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): number {
  const raw = Math.ceil(roundShare(horizonDays * policy.toleranceFraction));
  return Math.max(policy.minToleranceDays, Math.min(policy.maxToleranceDays, raw));
}

export function minElapsedDaysForHorizon(
  horizonDays: number,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): number {
  return Math.max(1, Math.ceil(roundShare(horizonDays * policy.minElapsedFraction)));
}

export interface LabelWindow {
  targetDate: string;
  toleranceDays: number;
  minElapsedDays: number;
  /** Earliest acceptable outcome date (tolerance and minimum elapsed both applied). */
  windowStart: string;
  windowEnd: string;
  maturesOn: string;
}

export function labelWindow(
  asOf: string,
  horizonDays: number,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): LabelWindow {
  if (!Number.isInteger(horizonDays) || horizonDays < 1) {
    throw new Error(`horizonDays must be a positive whole number, got ${horizonDays}`);
  }
  const day = toIsoDate(asOf);
  const targetDate = targetDateFor(day, horizonDays);
  const toleranceDays = toleranceDaysForHorizon(horizonDays, policy);
  const minElapsedDays = minElapsedDaysForHorizon(horizonDays, policy);
  const byTolerance = addDays(targetDate, -toleranceDays);
  const byElapsed = addDays(day, minElapsedDays);
  const windowEnd = addDays(targetDate, toleranceDays);
  return {
    targetDate,
    toleranceDays,
    minElapsedDays,
    windowStart: byTolerance > byElapsed ? byTolerance : byElapsed,
    windowEnd,
    maturesOn: windowEnd,
  };
}

/**
 * True once the label for (asOf, horizon) can no longer change: the whole
 * window is in the past relative to `now`. Fit and score only mature labels.
 */
export function isLabelMature(
  asOf: string,
  horizonDays: number,
  now: string,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): boolean {
  return toIsoDate(now) >= labelWindow(asOf, horizonDays, policy).maturesOn;
}

/** Latest decision date whose label is mature at `now`. */
export function latestMatureAsOf(
  now: string,
  horizonDays: number,
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): string {
  return addDays(now, -(horizonDays + toleranceDaysForHorizon(horizonDays, policy)));
}

const toCents = (price: number): number => Math.round(price * 100);

function isUsablePrice(price: unknown): price is number {
  return typeof price === 'number' && Number.isFinite(price) && toCents(price) > 0;
}

interface Quote {
  date: string;
  observedOn: string;
  price: number;
  basis: string;
  hasFirstSeen: boolean;
}

function visibleQuotes(
  observations: readonly LabelObservation[],
  now: string
): { quotes: Quote[]; missingFirstSeen: boolean } {
  const quotes: Quote[] = [];
  let missingFirstSeen = false;
  for (const o of observations) {
    if (!isUsablePrice(o.price)) continue;
    const date = toIsoDate(o.date);
    if (date > now) continue;
    const firstSeen = o.firstSeenAt ? toIsoDate(o.firstSeenAt) : null;
    if (firstSeen && firstSeen > now) continue;
    if (!firstSeen) missingFirstSeen = true;
    const observedOn = o.observedOn ? toIsoDate(o.observedOn) : date;
    quotes.push({
      date,
      observedOn: observedOn > date ? date : observedOn,
      price: o.price,
      basis: o.basis,
      hasFirstSeen: Boolean(firstSeen),
    });
  }
  quotes.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { quotes, missingFirstSeen };
}

/**
 * Resolves one forecast label.
 *
 * Selection inside the window is fixed so a label never changes once it is
 * resolved: the newest quote at or before the target wins; only when there is
 * none does the earliest quote after the target count. A quote after the target
 * is accepted before the window closes because nothing closer can still arrive.
 */
export function resolveLabel(request: LabelRequest): ForecastLabel {
  const policy = request.policy ?? DEFAULT_LABEL_POLICY;
  const asOf = toIsoDate(request.asOf);
  const now = toIsoDate(request.now);
  const window = labelWindow(asOf, request.horizonDays, policy);
  const { quotes, missingFirstSeen } = visibleQuotes(request.observations, now);

  let entry: { date: string; price: number; basis: string; known: boolean } | null = null;
  if (request.entry && isUsablePrice(request.entry.price)) {
    const entryDate = toIsoDate(request.entry.date);
    if (entryDate <= asOf) {
      entry = {
        date: entryDate,
        price: request.entry.price,
        basis: request.entry.basis,
        known: Boolean(request.entry.firstSeenAt),
      };
    }
  } else if (!request.entry) {
    // Newest genuinely printed quote at or before T, on the requested basis.
    for (let i = quotes.length - 1; i >= 0; i--) {
      const q = quotes[i];
      if (q.date > asOf) continue;
      if (request.basis && q.basis !== request.basis) continue;
      entry = { date: q.observedOn, price: q.price, basis: q.basis, known: q.hasFirstSeen };
      break;
    }
  }

  const base: ForecastLabel = {
    status: 'missing',
    reason: 'no_entry',
    policyVersion: policy.version,
    knowledge: missingFirstSeen || (entry !== null && !entry.known) ? 'retrospective' : 'as_known',
    asOf,
    horizonDays: request.horizonDays,
    targetDate: window.targetDate,
    toleranceDays: window.toleranceDays,
    minElapsedDays: window.minElapsedDays,
    windowStart: window.windowStart,
    windowEnd: window.windowEnd,
    maturesOn: window.maturesOn,
    basis: entry?.basis ?? request.basis ?? null,
    entryDate: entry?.date ?? null,
    entryPrice: entry?.price ?? null,
    entryAgeDays: entry ? daysBetween(entry.date, asOf) : null,
    exitDate: null,
    exitPrice: null,
    realizedReturn: null,
    realizedLagDays: null,
    realizedDays: null,
    unchangedSinceEntry: false,
  };
  if (!entry) return base;

  const maxEntryAge =
    policy.maxEntryAgeDays === 'tolerance' ? window.toleranceDays : policy.maxEntryAgeDays;
  if (maxEntryAge !== null && daysBetween(entry.date, asOf) > maxEntryAge) {
    return { ...base, reason: 'stale_entry' };
  }

  const entryCents = toCents(entry.price);
  const after = quotes.filter((q) => q.date > asOf);
  const sameBasisAfter = after.filter((q) => q.basis === entry.basis);
  const inSpan = (q: Quote) => q.date >= window.windowStart && q.date <= window.windowEnd;
  // A copy counts only when the print it copies is itself inside the window.
  const isFresh = (q: Quote) => q.observedOn >= window.windowStart;
  const moved = (upTo: string) =>
    sameBasisAfter.some((q) => q.date <= upTo && toCents(q.price) !== entryCents);

  const candidates = sameBasisAfter.filter(inSpan);
  const usable = candidates.filter(
    (q) => isFresh(q) && !(policy.unchangedSinceEntryIsStale && !moved(q.date))
  );
  const atOrBefore = usable.filter((q) => q.date <= window.targetDate);
  const chosen = atOrBefore.length > 0 ? atOrBefore[atOrBefore.length - 1] : (usable[0] ?? null);

  if (chosen) {
    // An early quote is final only once the target date itself has passed.
    if (chosen.date <= window.targetDate && now < window.targetDate) {
      return { ...base, status: 'immature', reason: 'window_open' };
    }
    const exitCents = toCents(chosen.price);
    return {
      ...base,
      status: 'resolved',
      reason: 'in_window',
      exitDate: chosen.date,
      exitPrice: chosen.price,
      realizedReturn: (exitCents - entryCents) / entryCents,
      realizedLagDays: daysBetween(window.targetDate, chosen.date),
      realizedDays: daysBetween(entry.date, chosen.date),
      unchangedSinceEntry: !moved(chosen.date),
    };
  }

  if (now < window.maturesOn) return { ...base, status: 'immature', reason: 'window_open' };
  if (candidates.length > 0) return { ...base, reason: 'stale_copy' };

  const tolerance = (q: Quote) =>
    q.date >= addDays(window.targetDate, -window.toleranceDays) && q.date <= window.windowEnd;
  if (sameBasisAfter.some(tolerance)) return { ...base, reason: 'insufficient_elapsed' };
  if (after.some((q) => q.basis !== entry.basis && inSpan(q))) {
    return { ...base, reason: 'basis_mismatch' };
  }
  if (sameBasisAfter.length > 0) return { ...base, reason: 'outside_tolerance' };
  return { ...base, reason: after.length > 0 ? 'basis_mismatch' : 'no_quote_after_entry' };
}

export interface LabelCoverage {
  policyVersion: string;
  total: number;
  resolved: number;
  immature: number;
  missing: number;
  /** Resolved share of labels that are no longer immature; null when none matured. */
  resolvedShareOfMature: number | null;
  byReason: Partial<Record<LabelReason, number>>;
  retrospective: number;
  /** Resolved labels whose price never moved between entry and exit. */
  unchangedSinceEntry: number;
  /** Mean and worst absolute distance from the target among resolved labels. */
  meanAbsLagDays: number | null;
  maxAbsLagDays: number | null;
}

export function summarizeLabels(
  labels: readonly ForecastLabel[],
  policy: LabelPolicy = DEFAULT_LABEL_POLICY
): LabelCoverage {
  const byReason: Partial<Record<LabelReason, number>> = {};
  let resolved = 0;
  let immature = 0;
  let missing = 0;
  let retrospective = 0;
  let unchanged = 0;
  let lagSum = 0;
  let lagMax = 0;
  for (const label of labels) {
    byReason[label.reason] = (byReason[label.reason] ?? 0) + 1;
    if (label.knowledge === 'retrospective') retrospective++;
    if (label.status === 'resolved') {
      resolved++;
      if (label.unchangedSinceEntry) unchanged++;
      const lag = Math.abs(label.realizedLagDays ?? 0);
      lagSum += lag;
      if (lag > lagMax) lagMax = lag;
    } else if (label.status === 'immature') immature++;
    else missing++;
  }
  const mature = resolved + missing;
  return {
    policyVersion: policy.version,
    total: labels.length,
    resolved,
    immature,
    missing,
    resolvedShareOfMature: mature > 0 ? resolved / mature : null,
    byReason,
    retrospective,
    unchangedSinceEntry: unchanged,
    meanAbsLagDays: resolved > 0 ? lagSum / resolved : null,
    maxAbsLagDays: resolved > 0 ? lagMax : null,
  };
}

export interface SeriesPoint {
  date: string;
  price: number;
}

export interface SeriesLabel {
  /** Index of the decision point in the series. */
  index: number;
  status: LabelStatus;
  /** Index of the outcome point, or -1 unless resolved. */
  exitIndex: number;
  realizedReturn: number | null;
  realizedLagDays: number | null;
}

/**
 * Walk-forward labels for one ascending, single-basis series where every point
 * is its own decision date (entry = that point, age 0). Same selection rule as
 * `resolveLabel`, done with a moving pointer so a whole series costs O(n).
 * `now` defaults to the last date in the series: later decision points are
 * immature rather than missing.
 */
export function labelSeries(
  series: readonly SeriesPoint[],
  horizonDays: number,
  options: { now?: string; policy?: LabelPolicy; fromIndex?: number } = {}
): SeriesLabel[] {
  const policy = options.policy ?? DEFAULT_LABEL_POLICY;
  const n = series.length;
  if (n === 0) return [];
  const days = series.map((p) => dayNumber(toIsoDate(p.date)));
  for (let i = 1; i < n; i++) {
    if (days[i] < days[i - 1]) throw new Error('labelSeries needs dates in ascending order');
  }
  const nowDay = options.now ? dayNumber(toIsoDate(options.now)) : days[n - 1];
  const tolerance = toleranceDaysForHorizon(horizonDays, policy);
  const minElapsed = minElapsedDaysForHorizon(horizonDays, policy);
  const out: SeriesLabel[] = [];
  let lo = 0;
  for (let i = Math.max(0, options.fromIndex ?? 0); i < n; i++) {
    const target = days[i] + horizonDays;
    const start = Math.max(target - tolerance, days[i] + minElapsed);
    const end = target + tolerance;
    if (lo <= i) lo = i + 1;
    while (lo < n && days[lo] < start) lo++;
    // Newest usable quote at or before the target, else the first one after it.
    let chosen = -1;
    for (let j = lo; j < n && days[j] <= end && days[j] <= nowDay; j++) {
      if (!isUsablePrice(series[j].price)) continue;
      if (days[j] <= target) chosen = j;
      else {
        if (chosen === -1) chosen = j;
        break;
      }
    }
    const entryOk = isUsablePrice(series[i].price) && days[i] <= nowDay;
    if (!entryOk) {
      out.push({
        index: i,
        status: 'missing',
        exitIndex: -1,
        realizedReturn: null,
        realizedLagDays: null,
      });
      continue;
    }
    const early = chosen !== -1 && days[chosen] <= target && nowDay < target;
    if (chosen === -1 || early) {
      out.push({
        index: i,
        status: early || nowDay < end ? 'immature' : 'missing',
        exitIndex: -1,
        realizedReturn: null,
        realizedLagDays: null,
      });
      continue;
    }
    const entryCents = toCents(series[i].price);
    out.push({
      index: i,
      status: 'resolved',
      exitIndex: chosen,
      realizedReturn: (toCents(series[chosen].price) - entryCents) / entryCents,
      realizedLagDays: days[chosen] - target,
    });
  }
  return out;
}
