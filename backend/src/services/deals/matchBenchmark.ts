/**
 * Precision benchmark for listing-to-card matching.
 *
 * Runs labelled listings through the same judge the crawl uses and reports,
 * per class, how often the judge was right and how often it stayed silent.
 * Cases come from two places: a hand-labelled synthetic set that ships with
 * the code (hard negatives included), and matches people confirmed or rejected
 * on the Deals page.
 *
 * "Accepted" means the listing would reach the deal feed with no review
 * reason. An accepted listing is correct only when it names the exact print
 * and the exact grade. Review is an abstention: it never counts as right, and
 * never as a wrong accept either.
 */
import { normalizeCardNumber } from '../priceChartingClient';
import type { CatalogCardRef } from '../ebayDealMatcher';
import { parseEbayListingTitle } from '../ebayListingParser';
import { judgeListing, lookupNumberFor, type JudgeGame } from './judgeListing';

export const BENCHMARK_CLASSES = [
  'exact',
  'proxy_custom',
  'lot',
  'sealed',
  'accessory',
  'wrong_language',
  'wrong_print',
  'wrong_set',
  'grade_unclear',
  'unrelated',
] as const;

export type BenchmarkClass = (typeof BENCHMARK_CLASSES)[number];

export interface LabelledListing {
  id: string;
  game: JudgeGame;
  title: string;
  description?: string;
  itemCountry?: string;
  truth: {
    class: BenchmarkClass;
    /** uniqueIdentifier of the exact print, for class `exact`. */
    print?: string;
    /** `raw`, or `company:grade` such as `psa:10`, for class `exact`. */
    grade?: string;
  };
  /** Where the label came from. */
  source: 'synthetic' | 'reviewed';
  /** Candidate prints to judge against, when not looked up from a catalog. */
  candidates?: CatalogCardRef[];
}

export type BenchmarkOutcome = 'accept' | 'review' | 'reject';

export interface BenchmarkPrediction {
  id: string;
  outcome: BenchmarkOutcome;
  /** `exact` for an accept, the rejection class for a reject, null for review. */
  predicted: BenchmarkClass | null;
  print: string | null;
  grade: string | null;
  detail: string | null;
}

export interface ClassMetrics {
  class: BenchmarkClass;
  support: number;
  truePositives: number;
  predicted: number;
  /** Null when the judge never predicted this class. */
  precision: number | null;
  /** Null when no case has this label. */
  recall: number | null;
  /** Cases of this class sent to review instead of decided. */
  review: number;
  /** Cases of this class that were accepted as a deal for the wrong thing. */
  wrongAccepts: number;
}

export interface BenchmarkReport {
  cases: number;
  accepted: number;
  acceptedCorrect: number;
  /** Share of accepted listings that named the exact print and grade. */
  acceptPrecision: number | null;
  /** Share of true exact listings that were accepted. */
  exactRecall: number | null;
  reviewRate: number;
  classes: ClassMetrics[];
  wrongAccepts: Array<{ id: string; title: string; truth: BenchmarkClass; print: string | null }>;
  predictions: BenchmarkPrediction[];
}

const REJECT_CLASS: Record<string, BenchmarkClass> = {
  proxy_custom: 'proxy_custom',
  lot: 'lot',
  sealed: 'sealed',
  accessory: 'accessory',
  wrong_language: 'wrong_language',
  wrong_print: 'wrong_print',
  wrong_set: 'wrong_set',
  grade_unclear: 'grade_unclear',
  unmatched: 'unrelated',
};

export function candidatesFromCatalog(
  listing: Pick<LabelledListing, 'title' | 'description' | 'itemCountry' | 'game'>,
  catalog: Array<CatalogCardRef & { game: JudgeGame }>
): CatalogCardRef[] {
  const parsed = parseEbayListingTitle(listing.title, listing.description, {
    itemCountry: listing.itemCountry,
  });
  const number = lookupNumberFor(parsed, listing.game);
  if (!number) return [];
  const wanted = normalizeCardNumber(number);
  return catalog.filter(
    (card) => card.game === listing.game && normalizeCardNumber(card.cardNumber || '') === wanted
  );
}

export function predictListing(
  listing: LabelledListing,
  catalog: Array<CatalogCardRef & { game: JudgeGame }>
): BenchmarkPrediction {
  const candidates = listing.candidates ?? candidatesFromCatalog(listing, catalog);
  const verdict = judgeListing(
    {
      title: listing.title,
      description: listing.description,
      itemCountry: listing.itemCountry,
      game: listing.game,
    },
    candidates
  );
  if (verdict.decision === 'reject') {
    return {
      id: listing.id,
      outcome: 'reject',
      predicted: REJECT_CLASS[verdict.reason] ?? 'unrelated',
      print: null,
      grade: null,
      detail: verdict.evidence ? `${verdict.reason}: ${verdict.evidence}` : verdict.reason,
    };
  }
  const grade =
    verdict.parsed.isGraded && verdict.parsed.grade
      ? `${verdict.parsed.grade.grader}:${verdict.parsed.grade.grade}`
      : 'raw';
  const review = verdict.reviewReasons.length > 0;
  return {
    id: listing.id,
    outcome: review ? 'review' : 'accept',
    predicted: review ? null : 'exact',
    print: verdict.card.uniqueIdentifier,
    grade,
    detail: review ? verdict.reviewReasons.join(', ') : null,
  };
}

const ratio = (num: number, den: number): number | null =>
  den > 0 ? Math.round((num / den) * 10_000) / 10_000 : null;

export function runMatchBenchmark(
  listings: LabelledListing[],
  catalog: Array<CatalogCardRef & { game: JudgeGame }>
): BenchmarkReport {
  const predictions = listings.map((listing) => predictListing(listing, catalog));
  const correctAccept = (listing: LabelledListing, prediction: BenchmarkPrediction): boolean =>
    prediction.outcome === 'accept' &&
    listing.truth.class === 'exact' &&
    prediction.print === listing.truth.print &&
    prediction.grade === (listing.truth.grade ?? 'raw');

  const classes: ClassMetrics[] = BENCHMARK_CLASSES.map((cls) => {
    let support = 0;
    let truePositives = 0;
    let predicted = 0;
    let review = 0;
    let wrongAccepts = 0;
    listings.forEach((listing, index) => {
      const prediction = predictions[index];
      const isTruth = listing.truth.class === cls;
      if (isTruth) support += 1;
      if (prediction.predicted === cls) predicted += 1;
      if (isTruth && prediction.outcome === 'review') review += 1;
      if (isTruth && prediction.outcome === 'accept' && !correctAccept(listing, prediction)) {
        wrongAccepts += 1;
      }
      if (cls === 'exact') {
        if (correctAccept(listing, prediction)) truePositives += 1;
      } else if (isTruth && prediction.predicted === cls) {
        truePositives += 1;
      }
    });
    return {
      class: cls,
      support,
      truePositives,
      predicted,
      precision: ratio(truePositives, predicted),
      recall: ratio(truePositives, support),
      review,
      wrongAccepts,
    };
  });

  const accepted = predictions.filter((p) => p.outcome === 'accept').length;
  const acceptedCorrect = listings.filter((listing, index) =>
    correctAccept(listing, predictions[index])
  ).length;
  const exact = classes.find((c) => c.class === 'exact');
  const wrongAccepts = listings
    .map((listing, index) => ({ listing, prediction: predictions[index] }))
    .filter(
      ({ listing, prediction }) =>
        prediction.outcome === 'accept' && !correctAccept(listing, prediction)
    )
    .map(({ listing, prediction }) => ({
      id: listing.id,
      title: listing.title,
      truth: listing.truth.class,
      print: prediction.print,
    }));

  return {
    cases: listings.length,
    accepted,
    acceptedCorrect,
    acceptPrecision: ratio(acceptedCorrect, accepted),
    exactRecall: exact ? exact.recall : null,
    reviewRate:
      ratio(predictions.filter((p) => p.outcome === 'review').length, listings.length) ?? 0,
    classes,
    wrongAccepts,
    predictions,
  };
}

const pct = (value: number | null): string =>
  value == null ? 'n/a' : `${(value * 100).toFixed(1)}%`;

/** A fixed-width table for a terminal or a log. */
export function formatBenchmarkReport(report: BenchmarkReport): string {
  const header = ['class', 'n', 'precision', 'recall', 'review', 'wrong accepts'];
  const rows = report.classes.map((c) => [
    c.class,
    String(c.support),
    pct(c.precision),
    pct(c.recall),
    String(c.review),
    String(c.wrongAccepts),
  ]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]) => cells.map((cell, i) => cell.padEnd(widths[i])).join('  ');
  return [
    `${report.cases} labelled listings · ${report.accepted} accepted, ${report.acceptedCorrect} correct · accept precision ${pct(report.acceptPrecision)} · exact recall ${pct(report.exactRecall)} · review rate ${pct(report.reviewRate)}`,
    line(header),
    ...rows.map(line),
  ].join('\n');
}
