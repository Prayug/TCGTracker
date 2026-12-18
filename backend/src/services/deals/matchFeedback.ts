/**
 * What people said about a match: right, or wrong for a named reason.
 *
 * One row per person and listing. Each row keeps the listing title and the
 * catalog print it was matched to, so the precision benchmark can run the same
 * pair through the matcher as it is today and count how many matches people
 * rejected would still be accepted.
 */
import { dbAll, dbRun } from '../../db/promisified';
import type { CatalogCardRef } from '../ebayDealMatcher';
import { BENCHMARK_CATALOG, LABELLED_LISTINGS } from './fixtures/labelledListings';
import type { JudgeGame } from './judgeListing';
import {
  runMatchBenchmark,
  type BenchmarkClass,
  type BenchmarkReport,
  type LabelledListing,
} from './matchBenchmark';

/** The one-tap reasons offered when a reader rejects a match. */
export const INCORRECT_MATCH_REASONS = [
  'wrong_card',
  'wrong_set',
  'wrong_print',
  'wrong_language',
  'wrong_grade',
  'not_single',
  'proxy_custom',
  'sealed_or_accessory',
  'other',
] as const;

export type IncorrectMatchReason = (typeof INCORRECT_MATCH_REASONS)[number];

export type MatchVerdict = 'correct' | 'incorrect';

/** What the listing really was, for a rejected match. */
const REASON_CLASS: Record<IncorrectMatchReason, Exclude<BenchmarkClass, 'exact'>> = {
  wrong_card: 'unrelated',
  wrong_set: 'wrong_set',
  wrong_print: 'wrong_print',
  wrong_language: 'wrong_language',
  wrong_grade: 'grade_unclear',
  not_single: 'lot',
  proxy_custom: 'proxy_custom',
  sealed_or_accessory: 'sealed',
  other: 'unrelated',
};

export interface MatchFeedbackInput {
  userId: number;
  game: JudgeGame;
  listingId: string;
  verdict: MatchVerdict;
  reason?: IncorrectMatchReason | null;
  listingTitle: string;
  itemCountry?: string | null;
  card: Pick<
    CatalogCardRef,
    'cardId' | 'cardName' | 'setId' | 'setName' | 'cardNumber' | 'variantKey' | 'uniqueIdentifier'
  >;
  /** `raw`, or `company:grade` such as `psa:10`, as the deal was shown. */
  grade: string;
  matchConfidence?: number | null;
  feed?: 'deal' | 'review' | null;
}

interface FeedbackRow {
  id: number;
  game: JudgeGame;
  ebay_listing_id: string;
  verdict: MatchVerdict;
  reason: string | null;
  listing_title: string;
  item_country: string | null;
  card_json: string;
}

export async function recordMatchFeedback(input: MatchFeedbackInput): Promise<void> {
  if (input.verdict === 'incorrect' && !input.reason) {
    throw new Error('A rejected match needs a reason');
  }
  await dbRun(
    `INSERT INTO deal_match_feedback (
       user_id, game, ebay_listing_id, card_id, verdict, reason, listing_title,
       item_country, card_json, match_confidence, feed
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, ebay_listing_id) DO UPDATE SET
       card_id = excluded.card_id,
       verdict = excluded.verdict,
       reason = excluded.reason,
       listing_title = excluded.listing_title,
       item_country = excluded.item_country,
       card_json = excluded.card_json,
       match_confidence = excluded.match_confidence,
       feed = excluded.feed,
       updated_at = datetime('now')`,
    [
      input.userId,
      input.game,
      input.listingId,
      input.card.cardId,
      input.verdict,
      input.verdict === 'incorrect' ? input.reason : null,
      input.listingTitle.slice(0, 400),
      input.itemCountry ?? null,
      JSON.stringify({ card: input.card, grade: input.grade }),
      input.matchConfidence ?? null,
      input.feed ?? null,
    ]
  );
}

/** This reader's verdicts, by listing id. Empty when the table is not there yet. */
export async function listVerdictsForUser(
  userId: number,
  game: JudgeGame
): Promise<Map<string, MatchVerdict>> {
  try {
    const rows = await dbAll<{ ebay_listing_id: string; verdict: MatchVerdict }>(
      'SELECT ebay_listing_id, verdict FROM deal_match_feedback WHERE user_id = ? AND game = ?',
      [userId, game]
    );
    return new Map(rows.map((row) => [row.ebay_listing_id, row.verdict]));
  } catch {
    return new Map();
  }
}

const isReason = (value: string | null): value is IncorrectMatchReason =>
  value != null && (INCORRECT_MATCH_REASONS as readonly string[]).includes(value);

/** Reviewed matches as benchmark cases. Rows that cannot be replayed are skipped. */
export function feedbackToLabelled(rows: FeedbackRow[]): LabelledListing[] {
  const out: LabelledListing[] = [];
  for (const row of rows) {
    let stored: { card?: CatalogCardRef; grade?: string };
    try {
      stored = JSON.parse(row.card_json) as { card?: CatalogCardRef; grade?: string };
    } catch {
      continue;
    }
    const card = stored.card;
    if (!card?.uniqueIdentifier || !card.cardName) continue;
    const base = {
      id: `reviewed-${row.id}`,
      game: row.game,
      title: row.listing_title,
      itemCountry: row.item_country ?? undefined,
      source: 'reviewed' as const,
      candidates: [{ ...card, language: card.language ?? 'en' }],
    };
    if (row.verdict === 'correct') {
      out.push({
        ...base,
        truth: { class: 'exact', print: card.uniqueIdentifier, grade: stored.grade ?? 'raw' },
      });
    } else if (isReason(row.reason)) {
      out.push({ ...base, truth: { class: REASON_CLASS[row.reason] } });
    }
  }
  return out;
}

export async function loadReviewedListings(limit = 5_000): Promise<LabelledListing[]> {
  const rows = await dbAll<FeedbackRow>(
    `SELECT id, game, ebay_listing_id, verdict, reason, listing_title, item_country, card_json
     FROM deal_match_feedback
     ORDER BY id DESC
     LIMIT ?`,
    [limit]
  );
  return feedbackToLabelled(rows);
}

export type BenchmarkSummary = Omit<BenchmarkReport, 'predictions'>;

const summary = ({ predictions: _predictions, ...rest }: BenchmarkReport): BenchmarkSummary => rest;

/**
 * The matcher's precision today: on the hand-labelled synthetic set, and on
 * every match a person has confirmed or rejected.
 */
export async function matchPrecisionReport(): Promise<{
  synthetic: BenchmarkSummary;
  reviewed: BenchmarkSummary | null;
}> {
  const synthetic = summary(runMatchBenchmark(LABELLED_LISTINGS, BENCHMARK_CATALOG));
  let reviewedCases: LabelledListing[] = [];
  try {
    reviewedCases = await loadReviewedListings();
  } catch {
    reviewedCases = [];
  }
  return {
    synthetic,
    reviewed: reviewedCases.length > 0 ? summary(runMatchBenchmark(reviewedCases, [])) : null,
  };
}
