/**
 * Plain words for the journal ledger: actions, sorts, scores and outcome
 * states. Pure: no clock, no network.
 */
import type { journal } from '@tcgtracker/shared';
import { money } from '../../components/exchange/rangeMath';
import { mediumDate } from '../replay/replayModel';

export const ACTION_LABEL: Record<journal.JournalAction, string> = {
  bought: 'Bought',
  passed: 'Passed',
  graded: 'Graded',
  traded: 'Traded',
  watched: 'Watched',
};

export const SORT_LABEL: Record<journal.JournalSort, string> = {
  recent: 'Most recent',
  largest_errors: 'Largest errors',
  useful_warnings: 'Most useful warnings',
  failure_types: 'Recurring failure types',
};

const SKIP_REASON: Record<journal.ScoreSkipReason, string> = {
  outcome_immature: 'Not finished yet',
  outcome_missing: 'No later price',
  no_call: 'No call was made',
  needs_own_outcome: 'Needs its own result',
};

export interface ScoreWords {
  /** "Right", "Wrong" or why it is not scored. */
  verdict: string;
  /** The money behind the verdict, when there is any. */
  detail: string | null;
  tone: 'right' | 'wrong' | 'none';
}

/** How the app's call scored, apart from what I did. */
export function adviceWords(score: journal.AdviceScore): ScoreWords {
  if (score.state === 'not_scored') {
    return { verdict: SKIP_REASON[score.reason], detail: null, tone: 'none' };
  }
  const call = score.stance === 'buy' ? 'Buy' : 'Pass';
  if (score.verdict === 'right') {
    return {
      verdict: `${call} call was right`,
      detail:
        score.avoidedLossCents > 0 ? `Avoided a ${money(score.avoidedLossCents)} loss` : null,
      tone: 'right',
    };
  }
  return {
    verdict: `${call} call was wrong`,
    detail:
      score.stance === 'buy'
        ? `Led to a ${money(score.errorCents)} loss`
        : `Missed a ${money(score.errorCents)} gain`,
    tone: 'wrong',
  };
}

/** How my own action scored. */
export function actionWords(score: journal.ActionScore): ScoreWords {
  if (score.state === 'not_scored') {
    return { verdict: SKIP_REASON[score.reason], detail: null, tone: 'none' };
  }
  const parts: string[] = [];
  if (score.realizedCents !== 0) {
    parts.push(`${money(score.realizedCents, { signed: true })} after costs`);
  } else if (score.errorCents > 0) {
    parts.push(`missed ${money(score.errorCents)}`);
  }
  if (score.followedAdvice != null) {
    parts.push(score.followedAdvice ? 'followed the app' : 'went against the app');
  }
  const text = parts.join(', ');
  return {
    verdict: score.verdict === 'right' ? 'My call was right' : 'My call was wrong',
    detail: text ? text.charAt(0).toUpperCase() + text.slice(1) : null,
    tone: score.verdict === 'right' ? 'right' : 'wrong',
  };
}

/** Where the outcome stands, in words a ledger row can carry. */
export function outcomeWords(outcome: journal.OutcomeView): string {
  switch (outcome.status) {
    case 'resolved':
      return `${money(outcome.result.netResultCents, { signed: true })} by ${mediumDate(outcome.exitDay)}`;
    case 'immature':
      return `Matures ${mediumDate(outcome.maturesOn)}`;
    case 'missing':
      return 'No later price';
    default:
      return outcome.mature ? 'Hidden' : `Matures ${mediumDate(outcome.maturesOn)}`;
  }
}

/** A file name for a saved receipt: no account data, only the record and day. */
export function receiptFileName(receipt: journal.ResearchReceipt): string {
  const card = receipt.print.cardId.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60);
  return `research-receipt-${card}-${receipt.asOfDay}.json`;
}
