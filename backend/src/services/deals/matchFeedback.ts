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
  'wrong_finish',
  'wrong_language',
  'wrong_grade',
  'not_single',
  'proxy_custom',
  'sealed_or_accessory',
  'damaged',
  'other',
] as const;

export type IncorrectMatchReason = (typeof INCORRECT_MATCH_REASONS)[number];

export type MatchVerdict = 'correct' | 'incorrect';

/**
 * What the listing really was, for a rejected match. Null when the reason says
 * nothing about identity: a damaged copy may well be the right print, so it is
 * counted as a miss of the feed but never replayed as a wrong-identity case.
 */
const REASON_CLASS: Record<IncorrectMatchReason, Exclude<BenchmarkClass, 'exact'> | null> = {
  wrong_card: 'unrelated',
  wrong_set: 'wrong_set',
  wrong_print: 'wrong_print',
  wrong_finish: 'wrong_print',
  wrong_language: 'wrong_language',
  wrong_grade: 'grade_unclear',
  not_single: 'lot',
  proxy_custom: 'proxy_custom',
  sealed_or_accessory: 'sealed',
  damaged: null,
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
      const cls = REASON_CLASS[row.reason];
      if (cls) out.push({ ...base, truth: { class: cls } });
    }
  }
  return out;
}

/** What people said about the matches they were shown, before any replay. */
export interface ReviewTally {
  confirmed: number;
  rejected: number;
  /** Rejections by one-tap reason; every reason is present, zero when unused. */
  byReason: Record<IncorrectMatchReason, number>;
  /** Confirmed share of everything reviewed. Null when nothing was reviewed. */
  observedPrecision: number | null;
}

export function tallyFeedback(rows: Array<Pick<FeedbackRow, 'verdict' | 'reason'>>): ReviewTally {
  const byReason = Object.fromEntries(INCORRECT_MATCH_REASONS.map((r) => [r, 0])) as Record<
    IncorrectMatchReason,
    number
  >;
  let confirmed = 0;
  let rejected = 0;
  for (const row of rows) {
    if (row.verdict === 'correct') confirmed += 1;
    else if (isReason(row.reason)) {
      rejected += 1;
      byReason[row.reason] += 1;
    }
  }
  const total = confirmed + rejected;
  return {
    confirmed,
    rejected,
    byReason,
    observedPrecision: total > 0 ? Math.round((confirmed / total) * 10_000) / 10_000 : null,
  };
}

async function loadFeedbackRows(limit: number): Promise<FeedbackRow[]> {
  return dbAll<FeedbackRow>(
    `SELECT id, game, ebay_listing_id, verdict, reason, listing_title, item_country, card_json
     FROM deal_match_feedback
     ORDER BY id DESC
     LIMIT ?`,
    [limit]
  );
}

export async function loadReviewedListings(limit = 5_000): Promise<LabelledListing[]> {
  return feedbackToLabelled(await loadFeedbackRows(limit));
}

export type BenchmarkSummary = Omit<BenchmarkReport, 'predictions'>;

const summary = ({ predictions: _predictions, ...rest }: BenchmarkReport): BenchmarkSummary => rest;

export interface MatchPrecisionReport {
  synthetic: BenchmarkSummary;
  /** Reviewed matches replayed through today's matcher. Null when none can be replayed. */
  reviewed: BenchmarkSummary | null;
  /** Confirmed and rejected counts as people recorded them. Null when not requested. */
  tally: ReviewTally | null;
}

/**
 * The matcher's precision today: on the hand-labelled synthetic set, and on
 * every match a person has confirmed or rejected. `includeReviewed: false`
 * returns the synthetic set alone (for readers who are not signed in).
 */
export async function matchPrecisionReport(
  options: { includeReviewed?: boolean } = {}
): Promise<MatchPrecisionReport> {
  const synthetic = summary(runMatchBenchmark(LABELLED_LISTINGS, BENCHMARK_CATALOG));
  if (options.includeReviewed === false) return { synthetic, reviewed: null, tally: null };
  let rows: FeedbackRow[] = [];
  try {
    rows = await loadFeedbackRows(5_000);
  } catch {
    rows = [];
  }
  const reviewedCases = feedbackToLabelled(rows);
  return {
    synthetic,
    reviewed: reviewedCases.length > 0 ? summary(runMatchBenchmark(reviewedCases, [])) : null,
    tally: tallyFeedback(rows),
  };
}
