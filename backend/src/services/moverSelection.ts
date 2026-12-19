/**
 * One selection routine for every mover surface (Home, catalog, market
 * overview). It is pure: callers hand it the rows of the chosen snapshot days
 * and it returns the compared series plus an account of everything left out.
 *
 * Rules, in order:
 *  1. A series is compared inside one feed only. The first feed (by priority)
 *     that prices it on that feed's as-of day and on one of that feed's
 *     baseline days is locked for both endpoints.
 *  2. Feeds whose latest rows were copied forward, loaded partially, or trail
 *     the freshest feed by more than the window allows are not ranked.
 *  3. Both endpoints must clear the price floor, and the endpoint change must
 *     be under the sanity cap for the window.
 *  4. Moves at or above the dollar floor are path-checked: no single
 *     discontinuous step, no one-day spike off a flat line, enough genuine
 *     observations, one product throughout. A second feed moving the same way
 *     overrides a cliff or spike verdict.
 *
 * Prices are integer cents throughout.
 */

import {
  calendarDaysBetween,
  cliffPctForPeriod,
  confirmingObservation,
  isGradualMove,
  isIsolatedEndpointSpike,
  maxEndpointChangePctForPeriod,
  minPointsForPeriod,
  type IndependentObservation,
} from './topMoversQuality';

export type MoverExclusionReason =
  /** Not a USD series (Cardmarket EUR finishes). */
  | 'not_comparable'
  /** Only priced by a feed whose recent rows are copies of an earlier day. */
  | 'source_carried_forward'
  /** Only priced by a feed whose latest load is partial. */
  | 'source_incomplete'
  /** Only priced by a feed that trails the freshest feed beyond tolerance. */
  | 'source_lagging'
  /** Priced today, but the feed has no snapshot inside the window band. */
  | 'source_no_baseline'
  /** Priced today, with no quote of its own inside the window band. */
  | 'no_baseline'
  /** Either endpoint is under the price floor. */
  | 'below_price_floor'
  /** Endpoint change beyond the sanity cap for the window. */
  | 'endpoint_cap'
  /** A single step larger than the cliff limit, unconfirmed by another feed. */
  | 'cliff'
  /** A last-day spike off a flat line, unconfirmed by another feed. */
  | 'isolated_spike'
  /** Too few genuine observations between the endpoints. */
  | 'too_few_points'
  /** The series changed product id between the endpoints. */
  | 'product_changed';

export const MOVER_EXCLUSION_REASONS: readonly MoverExclusionReason[] = [
  'not_comparable',
  'source_carried_forward',
  'source_incomplete',
  'source_lagging',
  'source_no_baseline',
  'no_baseline',
  'below_price_floor',
  'endpoint_cap',
  'cliff',
  'isolated_spike',
  'too_few_points',
  'product_changed',
];

export type SourceIneligibility = 'carried_forward' | 'incomplete' | 'lagging' | 'no_baseline';

export interface CurrentObservation<M> {
  cents: number;
  productId?: string | null;
  meta: M;
}

export interface BaselineObservation {
  cents: number;
  productId?: string | null;
}

export interface SourceWindowRows<M> {
  source: string;
  /** Null when the feed may be ranked. */
  ineligible: SourceIneligibility | null;
  asOfDate: string | null;
  /** Series priced on the as-of day (or on the latest seen day for an unranked feed). */
  current: ReadonlyMap<string, CurrentObservation<M>>;
  /** Baseline days, best first, each with the series priced that day. */
  baselines: ReadonlyArray<{ date: string; rows: ReadonlyMap<string, BaselineObservation> }>;
}

export interface ComparedSeries<M> {
  key: string;
  source: string;
  asOfDate: string;
  baselineDate: string;
  elapsedDays: number;
  currentCents: number;
  previousCents: number;
  /** Rounded to two decimals. */
  changePercent: number;
  productId: string | null;
  meta: M;
  /** Feed that independently confirmed a move the path check would have dropped. */
  confirmedBy: string | null;
}

export interface MoverSelectionCounts {
  /** Distinct series priced on the as-of day by any configured feed. */
  universe: number;
  /** Series with comparable same-feed endpoints that survived every exclusion. */
  denominator: number;
  /** Denominator series whose price did not change at all. */
  unchanged: number;
  /** Denominator series that moved by less than the dollar floor. */
  belowMoveFloor: number;
  /** Denominator series that moved by at least the dollar floor and passed the path check. */
  qualified: number;
  gainers: number;
  losers: number;
  /** Series that moved by at least the dollar floor before the path check. */
  movedBeforeQuality: number;
  excluded: Record<MoverExclusionReason, number>;
}

export interface MoverSelectionInput<M> {
  days: number;
  /** Feeds in priority order. */
  sources: ReadonlyArray<SourceWindowRows<M>>;
  minPriceCents: number;
  minAbsCents: number;
  isComparable?: (key: string, meta: M) => boolean;
}

export interface MoverSelectionDraft<M> {
  /** Denominator series that did not reach the dollar floor (unchanged or small). */
  quiet: ComparedSeries<M>[];
  /** Series at or above the dollar floor, awaiting the path check. */
  candidates: ComparedSeries<M>[];
  counts: MoverSelectionCounts;
}

export interface PathPoint {
  date: string;
  cents: number;
  productId?: string | null;
}

export interface MoverSelectionResult<M> {
  /** Qualified movers, largest gain first. */
  movers: ComparedSeries<M>[];
  /** Unchanged and sub-floor series, for breadth figures. */
  quiet: ComparedSeries<M>[];
  counts: MoverSelectionCounts;
}

function emptyExcluded(): Record<MoverExclusionReason, number> {
  const out = {} as Record<MoverExclusionReason, number>;
  for (const reason of MOVER_EXCLUSION_REASONS) out[reason] = 0;
  return out;
}

const INELIGIBLE_REASON: Record<SourceIneligibility, MoverExclusionReason> = {
  carried_forward: 'source_carried_forward',
  incomplete: 'source_incomplete',
  lagging: 'source_lagging',
  no_baseline: 'source_no_baseline',
};

export function changePercentFromCents(currentCents: number, previousCents: number): number {
  if (!(previousCents > 0)) return Number.NaN;
  return Math.round(((currentCents - previousCents) * 10_000) / previousCents) / 100;
}

/** Stage one: lock a feed per series, apply floors and the endpoint cap. */
export function draftMoverSelection<M>(input: MoverSelectionInput<M>): MoverSelectionDraft<M> {
  const { sources, minPriceCents, minAbsCents, days } = input;
  const maxEndpointPct = maxEndpointChangePctForPeriod(days);
  const excluded = emptyExcluded();
  const quiet: ComparedSeries<M>[] = [];
  const candidates: ComparedSeries<M>[] = [];

  const keys = new Set<string>();
  for (const source of sources) for (const key of source.current.keys()) keys.add(key);

  let denominator = 0;
  let unchanged = 0;
  let belowMoveFloor = 0;

  for (const key of [...keys].sort()) {
    let firstMeta: M | undefined;
    let ineligibleReason: MoverExclusionReason | null = null;
    let sawEligibleCurrent = false;
    let productMismatch = false;
    let locked: ComparedSeries<M> | null = null;

    for (const source of sources) {
      const current = source.current.get(key);
      if (!current) continue;
      if (firstMeta === undefined) firstMeta = current.meta;
      if (source.ineligible || !source.asOfDate) {
        if (!ineligibleReason && source.ineligible) {
          ineligibleReason = INELIGIBLE_REASON[source.ineligible];
        }
        continue;
      }
      sawEligibleCurrent = true;
      for (const baseline of source.baselines) {
        const previous = baseline.rows.get(key);
        if (!previous) continue;
        if (
          current.productId != null &&
          current.productId !== '' &&
          previous.productId != null &&
          previous.productId !== '' &&
          String(current.productId) !== String(previous.productId)
        ) {
          productMismatch = true;
          continue;
        }
        locked = {
          key,
          source: source.source,
          asOfDate: source.asOfDate,
          baselineDate: baseline.date,
          elapsedDays: calendarDaysBetween(baseline.date, source.asOfDate),
          currentCents: current.cents,
          previousCents: previous.cents,
          changePercent: changePercentFromCents(current.cents, previous.cents),
          productId: current.productId != null ? String(current.productId) : null,
          meta: current.meta,
          confirmedBy: null,
        };
        break;
      }
      if (locked) break;
    }

    if (input.isComparable && firstMeta !== undefined && !input.isComparable(key, firstMeta)) {
      excluded.not_comparable += 1;
      continue;
    }
    if (!locked) {
      if (productMismatch) excluded.product_changed += 1;
      else if (sawEligibleCurrent) excluded.no_baseline += 1;
      else excluded[ineligibleReason ?? 'no_baseline'] += 1;
      continue;
    }
    if (locked.currentCents < minPriceCents || locked.previousCents < minPriceCents) {
      excluded.below_price_floor += 1;
      continue;
    }
    if (!Number.isFinite(locked.changePercent) || Math.abs(locked.changePercent) > maxEndpointPct) {
      excluded.endpoint_cap += 1;
      continue;
    }

    denominator += 1;
    const absCents = Math.abs(locked.currentCents - locked.previousCents);
    if (absCents === 0) {
      unchanged += 1;
      quiet.push(locked);
    } else if (absCents < minAbsCents) {
      belowMoveFloor += 1;
      quiet.push(locked);
    } else {
      candidates.push(locked);
    }
  }

  return {
    quiet,
    candidates,
    counts: {
      universe: keys.size,
      denominator,
      unchanged,
      belowMoveFloor,
      qualified: 0,
      gainers: 0,
      losers: 0,
      movedBeforeQuality: candidates.length,
      excluded,
    },
  };
}

export function pathKey(key: string, source: string): string {
  return `${key}||${source}`;
}

export interface PathQualityInput<M> {
  days: number;
  draft: MoverSelectionDraft<M>;
  /** Genuine observations per `pathKey(series, feed)`, any order, duplicates allowed. */
  paths: ReadonlyMap<string, readonly PathPoint[]>;
  /** Same-window changes seen by other feeds, per series key. */
  independent?: ReadonlyMap<string, readonly IndependentObservation[]>;
}

/** Stage two: path-check the candidates and settle the counts. */
export function finishMoverSelection<M>(input: PathQualityInput<M>): MoverSelectionResult<M> {
  const { days, draft, paths, independent } = input;
  const cliffPct = cliffPctForPeriod(days);
  const minPoints = minPointsForPeriod(days);
  const counts: MoverSelectionCounts = {
    ...draft.counts,
    excluded: { ...draft.counts.excluded },
  };
  const movers: ComparedSeries<M>[] = [];

  for (const candidate of draft.candidates) {
    const raw = paths.get(pathKey(candidate.key, candidate.source)) ?? [];
    const points = raw.filter(
      (p) => p.date >= candidate.baselineDate && p.date <= candidate.asOfDate && p.cents > 0
    );
    const productIds = new Set(
      points
        .map((p) => p.productId)
        .filter((id): id is string => id != null && id !== '')
        .map(String)
    );
    if (productIds.size > 1) {
      counts.excluded.product_changed += 1;
      counts.denominator -= 1;
      continue;
    }

    const lite = points.map((p) => ({ date: p.date, price: p.cents / 100 }));
    const distinctDays = new Set(lite.map((p) => p.date)).size;
    let verdict: MoverExclusionReason | null = null;
    if (distinctDays < minPoints) verdict = 'too_few_points';
    else if (isIsolatedEndpointSpike(lite)) verdict = 'isolated_spike';
    else if (!isGradualMove(lite, { cliffPct, minPoints })) verdict = 'cliff';

    let confirmedBy: string | null = null;
    if (verdict === 'cliff' || verdict === 'isolated_spike') {
      const confirmation = confirmingObservation(
        candidate.source,
        candidate.changePercent,
        independent?.get(candidate.key) ?? []
      );
      if (confirmation) {
        confirmedBy = confirmation.source;
        verdict = null;
      }
    }

    if (verdict) {
      counts.excluded[verdict] += 1;
      counts.denominator -= 1;
      continue;
    }
    movers.push({ ...candidate, confirmedBy });
  }

  movers.sort(
    (a, b) =>
      b.changePercent - a.changePercent ||
      Math.abs(b.currentCents - b.previousCents) - Math.abs(a.currentCents - a.previousCents) ||
      a.key.localeCompare(b.key)
  );
  counts.qualified = movers.length;
  counts.gainers = movers.filter((m) => m.changePercent > 0).length;
  counts.losers = movers.filter((m) => m.changePercent < 0).length;
  return { movers, quiet: draft.quiet, counts };
}

export type MoverOutcome = 'movers' | 'real_zero' | 'no_qualifying' | 'no_baseline' | 'no_data';

/** What the selection found, independent of how old the data is. */
export function outcomeFromCounts(
  counts: MoverSelectionCounts,
  context: { hasAsOf: boolean; hasBaseline: boolean }
): MoverOutcome {
  if (!context.hasAsOf || counts.universe === 0) return 'no_data';
  if (!context.hasBaseline) return 'no_baseline';
  if (counts.qualified > 0) return 'movers';
  // Fresh, comparable endpoints and nothing reached the floor: a quiet market, said as such.
  if (counts.denominator > 0 && counts.movedBeforeQuality === 0) return 'real_zero';
  return 'no_qualifying';
}
