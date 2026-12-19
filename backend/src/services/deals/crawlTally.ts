/**
 * What happened to every listing a crawl read. The Deals page uses these
 * counts to tell "nothing matched" apart from "everything that matched was
 * rejected", and to say why.
 */

export const REJECT_REASONS = [
  'wrong_language',
  'proxy_custom',
  'lot',
  'sealed',
  'accessory',
  'non_usd_currency',
  'wrong_print',
  'wrong_set',
  'unpriced_grade',
  'grade_unclear',
] as const;

export type RejectReason = (typeof REJECT_REASONS)[number];

export type ListingOutcome =
  /** No tracked card carries this listing's number and name. */
  | { kind: 'unmatched' }
  | { kind: 'rejected'; reason: RejectReason }
  /** Matched a card, but there is no price we trust for this copy. */
  | { kind: 'no_market' }
  | { kind: 'deal' }
  | { kind: 'review' };

export interface CrawlTally {
  evaluated: number;
  unmatched: number;
  noMarket: number;
  deals: number;
  review: number;
  rejected: Record<RejectReason, number>;
}

export function emptyTally(): CrawlTally {
  return {
    evaluated: 0,
    unmatched: 0,
    noMarket: 0,
    deals: 0,
    review: 0,
    rejected: Object.fromEntries(REJECT_REASONS.map((r) => [r, 0])) as Record<RejectReason, number>,
  };
}

export function addOutcome(tally: CrawlTally, outcome: ListingOutcome): void {
  tally.evaluated += 1;
  switch (outcome.kind) {
    case 'unmatched':
      tally.unmatched += 1;
      return;
    case 'no_market':
      tally.noMarket += 1;
      return;
    case 'deal':
      tally.deals += 1;
      return;
    case 'review':
      tally.review += 1;
      return;
    case 'rejected':
      tally.rejected[outcome.reason] += 1;
      return;
  }
}

export function rejectedTotal(tally: CrawlTally): number {
  return REJECT_REASONS.reduce((sum, reason) => sum + (tally.rejected[reason] ?? 0), 0);
}

/** Fill in reasons added after a tally was stored. */
export function normalizeTally(raw: unknown): CrawlTally {
  const base = emptyTally();
  if (!raw || typeof raw !== 'object') return base;
  const source = raw as Partial<CrawlTally>;
  const num = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  base.evaluated = num(source.evaluated);
  base.unmatched = num(source.unmatched);
  base.noMarket = num(source.noMarket);
  base.deals = num(source.deals);
  base.review = num(source.review);
  const rejected = (source.rejected ?? {}) as Record<string, unknown>;
  for (const reason of REJECT_REASONS) base.rejected[reason] = num(rejected[reason]);
  return base;
}

const tallies = new Map<string, CrawlTally>();

/** The running tally for a feed. A quick scan adds to the full scan before it. */
export function tallyFor(key: string): CrawlTally {
  let tally = tallies.get(key);
  if (!tally) {
    tally = emptyTally();
    tallies.set(key, tally);
  }
  return tally;
}

export function resetTally(key: string): void {
  tallies.set(key, emptyTally());
}

export function restoreTally(key: string, tally: CrawlTally): void {
  if (!tallies.has(key)) tallies.set(key, tally);
}

export function resetTalliesForTests(): void {
  tallies.clear();
}
