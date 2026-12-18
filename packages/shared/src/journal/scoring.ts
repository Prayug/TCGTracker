/**
 * Scores for a journal entry. The app's advice and the collector's own action
 * are scored separately against the same finished outcome, so a good call that
 * was ignored and a bad call that was followed stay distinguishable. Pure.
 */

import { resultAfterCosts } from './outcome';
import type {
  ActionScore,
  AdviceScore,
  AdviceStance,
  BrokenAssumptionCode,
  FailureType,
  JournalAction,
  JournalSort,
  OutcomeView,
  ReplayCostTerms,
  ScoreSkipReason,
} from './types';

function skipReason(outcome: OutcomeView): ScoreSkipReason | null {
  if (outcome.status === 'resolved') return null;
  return outcome.status === 'missing' ? 'outcome_missing' : 'outcome_immature';
}

/**
 * The advice is judged on buying at the quote of the day and selling at the
 * outcome, after costs: a buy call is right when that made money, a pass call
 * when it did not.
 */
export function scoreAdvice(stance: AdviceStance, outcome: OutcomeView): AdviceScore {
  if (stance === 'withheld') return { state: 'not_scored', reason: 'no_call' };
  const skip = skipReason(outcome);
  if (skip || outcome.status !== 'resolved') {
    return { state: 'not_scored', reason: skip ?? 'outcome_immature' };
  }
  const net = outcome.result.netResultCents;
  if (stance === 'buy') {
    return {
      state: 'scored',
      stance,
      verdict: net > 0 ? 'right' : 'wrong',
      errorCents: net > 0 ? 0 : -net,
      avoidedLossCents: 0,
    };
  }
  return {
    state: 'scored',
    stance,
    verdict: net <= 0 ? 'right' : 'wrong',
    errorCents: net > 0 ? net : 0,
    avoidedLossCents: net < 0 ? -net : 0,
  };
}

/**
 * What I did, judged on my own numbers: a purchase on the price I paid when I
 * recorded one, staying out on the gain I missed. Grading and trades have their
 * own outcomes and are not scored from the raw price path.
 */
export function scoreAction(
  action: JournalAction,
  outcome: OutcomeView,
  options: { paidCents: number | null; stance: AdviceStance; costs: ReplayCostTerms }
): ActionScore {
  if (action === 'graded' || action === 'traded') {
    return { state: 'not_scored', reason: 'needs_own_outcome' };
  }
  const skip = skipReason(outcome);
  if (skip || outcome.status !== 'resolved') {
    return { state: 'not_scored', reason: skip ?? 'outcome_immature' };
  }
  const stayedOut = action !== 'bought';
  const followedAdvice =
    options.stance === 'withheld' ? null : (options.stance === 'buy') === !stayedOut;
  if (stayedOut) {
    const net = outcome.result.netResultCents;
    return {
      state: 'scored',
      verdict: net <= 0 ? 'right' : 'wrong',
      errorCents: net > 0 ? net : 0,
      realizedCents: 0,
      followedAdvice,
    };
  }
  const mine =
    options.paidCents == null
      ? outcome.result
      : resultAfterCosts(options.paidCents, outcome.result.exitCents, options.costs);
  return {
    state: 'scored',
    verdict: mine.netResultCents > 0 ? 'right' : 'wrong',
    errorCents: mine.netResultCents > 0 ? 0 : -mine.netResultCents,
    realizedCents: mine.netResultCents,
    followedAdvice,
  };
}

export interface SortableEntry {
  id: number;
  createdAt: string;
  outcome: OutcomeView;
  advice: AdviceScore;
  mine: ActionScore;
  brokenAssumption: BrokenAssumptionCode | null;
}

const errorOf = (score: AdviceScore | ActionScore): number =>
  score.state === 'scored' ? score.errorCents : -1;

const gapOf = (entry: SortableEntry): number =>
  entry.outcome.status === 'resolved' ? Math.abs(entry.outcome.explanation.gapCents ?? 0) : 0;

const newestFirst = (a: SortableEntry, b: SortableEntry): number =>
  (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || b.id - a.id;

/** How often each broken assumption shows up, most frequent first. */
export function failureTypes(entries: readonly SortableEntry[]): FailureType[] {
  const byCode = new Map<BrokenAssumptionCode, FailureType>();
  for (const entry of entries) {
    const code = entry.brokenAssumption;
    if (!code || code === 'range_held' || code === 'no_expectation') continue;
    const row = byCode.get(code) ?? { code, count: 0, totalGapCents: 0 };
    row.count += 1;
    row.totalGapCents += gapOf(entry);
    byCode.set(code, row);
  }
  return Array.from(byCode.values()).sort(
    (a, b) => b.count - a.count || b.totalGapCents - a.totalGapCents || (a.code < b.code ? -1 : 1)
  );
}

/**
 * - `recent`: newest first.
 * - `largest_errors`: the larger of the advice error and my own error, biggest
 *   first; entries that cannot be scored yet go last.
 * - `useful_warnings`: pass calls by the loss they avoided, biggest first.
 * - `failure_types`: grouped by the assumption that broke, most frequent group
 *   first, biggest gap first inside a group.
 */
export function sortEntries<T extends SortableEntry>(
  entries: readonly T[],
  sort: JournalSort
): T[] {
  const list = entries.slice();
  if (sort === 'largest_errors') {
    const worst = (e: T): number => Math.max(errorOf(e.advice), errorOf(e.mine));
    return list.sort((a, b) => worst(b) - worst(a) || newestFirst(a, b));
  }
  if (sort === 'useful_warnings') {
    const avoided = (e: T): number =>
      e.advice.state === 'scored' ? e.advice.avoidedLossCents : -1;
    return list.sort((a, b) => avoided(b) - avoided(a) || newestFirst(a, b));
  }
  if (sort === 'failure_types') {
    const order = failureTypes(entries).map((f) => f.code);
    const rank = (e: T): number => {
      const index = e.brokenAssumption ? order.indexOf(e.brokenAssumption) : -1;
      return index < 0 ? order.length : index;
    };
    return list.sort((a, b) => rank(a) - rank(b) || gapOf(b) - gapOf(a) || newestFirst(a, b));
  }
  return list.sort(newestFirst);
}
