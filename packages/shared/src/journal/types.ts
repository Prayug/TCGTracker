/**
 * Market replay and decision journal contract, shared by the server and the
 * browser. Amounts are integer US cents, rates are parts per million, days are
 * `YYYY-MM-DD` market days, and unknown is `null`, never 0.
 */

import type { Game, QuoteReceipt } from '../pricing';

export const FROZEN_RECORD_SCHEMA = 'frozen-record/1';
export const REPLAY_ENGINE_VERSION = 'replay/1';

/** Horizons a replay can be asked for, in days. */
export const REPLAY_HORIZONS = [7, 30, 90] as const;
export type ReplayHorizon = (typeof REPLAY_HORIZONS)[number];

export type JournalAction = 'bought' | 'passed' | 'graded' | 'traded' | 'watched';
export const JOURNAL_ACTIONS: JournalAction[] = ['bought', 'passed', 'graded', 'traded', 'watched'];

/** Feature that asked for the record to be frozen. */
export type FreezeSource = 'research' | 'investments' | 'show' | 'journal' | 'alerts' | 'trade';
export const FREEZE_SOURCES: FreezeSource[] = [
  'research',
  'investments',
  'show',
  'journal',
  'alerts',
  'trade',
];

export interface PrintRef {
  game: Game;
  cardId: string;
  /** Variant key ("holofoil"). `null`: the catalog's default finish. */
  finish: string | null;
}

export type ReplayGapCode =
  /** Price rows carry a market date but not when they arrived. */
  | 'first_seen_not_recorded'
  /** Name, set, finish list and quarantine state come from today's catalog. */
  | 'present_day_catalog_metadata'
  /** No usable quote for the print on or before the date. */
  | 'no_quote_on_date'
  /** Asking prices on that date were never stored; today's asks are not used. */
  | 'listing_book_not_recorded'
  /** No PSA 10 guide for the print on or before the date. */
  | 'grade_premium_not_recorded'
  /** No population count on or before the date. */
  | 'population_not_recorded'
  /** No other print of the set had a comparable price on the date. */
  | 'peers_not_recorded'
  /** Too little finished history on the date to state a range. */
  | 'forecast_withheld'
  /** Nothing the app said about this print on or before the date was stored. */
  | 'no_prediction_made'
  /** The build that produced a record did not report its version. */
  | 'code_version_not_recorded';

export interface ReplayGap {
  code: ReplayGapCode;
  message: string;
}

export interface ReplayQuote {
  status: 'resolved' | 'unknown';
  purpose: string;
  /** `null` when unknown or not in US dollars. */
  amountCents: number | null;
  finish: string;
  kind: string | null;
  feed: string | null;
  freshness: 'fresh' | 'aging' | 'stale' | null;
  observedDay: string | null;
  unknownReason: string | null;
  policyVersion: string;
  traceRef: string;
  receipt: QuoteReceipt;
}

export interface ReplayEvidenceItem {
  /** Provenance id of the observation. */
  id: string;
  role: 'selected' | 'considered';
  kind: string;
  feed: string;
  /** Market day the row is filed under. */
  day: string;
  /** Day the value was really read (differs for a carried-forward copy). */
  observedDay: string;
  amountCents: number | null;
  /** When the row arrived. `null`: never recorded. */
  firstAvailableAt: string | null;
}

export interface ReplayPeer {
  cardId: string;
  seriesId: string;
  name: string | null;
  number: string | null;
  finish: string | null;
  priceCents: number;
  /** Day of the peer's price, on or before the replay date. */
  day: string;
}

export interface ReplayGradePremium {
  grader: 'psa';
  grade: '10';
  slabCents: number;
  slabDay: string;
  rawCents: number;
  /** slab minus raw. */
  premiumCents: number;
  /** slab divided by raw, in parts per million (2_500_000 is 2.5x). */
  multiplePpm: number;
  /** PSA 10 population on or before the date. `null`: none recorded. */
  population: number | null;
}

export interface ReplayInterval {
  lowCents: number;
  midCents: number;
  highCents: number;
  lowReturnPpm: number;
  midReturnPpm: number;
  highReturnPpm: number;
}

export type ForecastWithheldReason =
  | 'no_entry_price'
  | 'stale_entry_price'
  | 'insufficient_matured_history';

export interface ReplayForecast {
  horizonDays: number;
  method: 'own_history_base_rate';
  /** Plain description of the method. */
  methodLabel: string;
  /** 10th, 50th and 90th percentile outcome. `null`: withheld. */
  interval: ReplayInterval | null;
  withheldReason: ForecastWithheldReason | null;
  /** Past moves of this horizon that had finished by the date. */
  resolvedSamples: number;
  /** Non-overlapping periods of this horizon inside the history used. */
  independentPeriods: number;
  historyFrom: string | null;
  historyTo: string | null;
  /** Price basis of the series ("raw:tcgcsv"). */
  basis: string | null;
  entryCents: number | null;
  entryDay: string | null;
}

export interface ReplayCostTerms {
  buyerShippingCents: number;
  marketplaceFeePpm: number;
  paymentFeePpm: number;
  fixedFeeCents: number;
  sellerShippingCents: number;
}

export interface ReplayEntry {
  /** The quote on the date. */
  quoteCents: number | null;
  /** Highest price at which the midpoint outcome still clears costs. `null`: withheld. */
  maxEntryCents: number | null;
  stance: 'at_or_below_entry' | 'above_entry' | 'withheld';
  costs: ReplayCostTerms;
}

export interface ReplayUncertainty {
  level: 'low' | 'medium' | 'high' | 'withheld';
  /** (high - low) / entry in parts per million. */
  intervalWidthPpm: number | null;
  /**
   * `as_known`: every row used carried an arrival time on or before the date.
   * `retrospective`: at least one did not, so this is today's account of that date.
   */
  knowledge: 'as_known' | 'retrospective';
  reasons: string[];
}

export interface ReplayVersions {
  recordSchema: string;
  replayEngine: string;
  quotePolicy: string;
  labelPolicy: string;
  /** Build identifier. `null`: not reported by the running build. */
  code: string | null;
}

/** Everything that was knowable about a print on one day. */
export interface AsOfView {
  print: PrintRef;
  asOfDay: string;
  horizonDays: number;
  quote: ReplayQuote;
  peers: ReplayPeer[];
  gradePremium: ReplayGradePremium | null;
  evidence: ReplayEvidenceItem[];
  forecast: ReplayForecast;
  entry: ReplayEntry;
  uncertainty: ReplayUncertainty;
  gaps: ReplayGap[];
  versions: ReplayVersions;
  /** Hash of every row the view was built from. */
  dataFingerprint: string;
  /**
   * The same hash over dated history rows only. A view frozen today also reads
   * tables that are overwritten in place; this part stays comparable with a
   * later rebuild, so a correction to the underlying rows can be detected.
   */
  historyFingerprint: string;
}

export type AdviceStance = 'buy' | 'pass' | 'withheld';

/** What a screen showed in its own words, kept exactly as given. */
export interface SaidByApp {
  /** The call as displayed. Used to score the advice. */
  recommendation?: { stance: AdviceStance; label?: string; warnings?: string[] };
  /** Screen-specific analysis. Must hold no account, cost or collection data. */
  analysis?: unknown;
}

export interface FrozenRecordPayload {
  schema: typeof FROZEN_RECORD_SCHEMA;
  /** ISO instant the record was written. */
  createdAt: string;
  source: FreezeSource;
  view: AsOfView;
  said: SaidByApp | null;
}

export interface FrozenRecord {
  id: string;
  /** SHA-256 of `payloadText`. */
  sha256: string;
  createdAt: string;
  source: FreezeSource;
  print: PrintRef;
  asOfDay: string;
  payload: FrozenRecordPayload;
  /** The stored bytes. */
  payloadText: string;
}

/** A stored model prediction that existed on the replay date. */
export interface StoredPrediction {
  kind: 'stored_prediction';
  predictionDate: string;
  /** When the run wrote it. `null`: never recorded. */
  createdAt: string | null;
  modelVersion: string | null;
  currentCents: number | null;
  horizonDays: number;
  lowCents: number | null;
  midCents: number | null;
  highCents: number | null;
  category: string | null;
  suggestedAction: string | null;
}

export interface FrozenRecordRef {
  kind: 'frozen_record';
  id: string;
  createdAt: string;
  asOfDay: string;
  source: FreezeSource;
}

export interface ReplayResponse {
  /** Computed now from rows dated on or before the date. Never stored. */
  reconstruction: {
    kind: 'reconstructed_experiment';
    computedAt: string;
    view: AsOfView;
  };
  /** What was actually said on or before the date, newest first. */
  madeAtTheTime: Array<StoredPrediction | FrozenRecordRef>;
  /** Outcomes stay out until asked for with `reveal`. */
  outcome: { status: 'hidden'; maturesOn: string; mature: boolean };
}

export interface PathPoint {
  day: string;
  cents: number;
}

export interface CostedResult {
  entryCents: number;
  exitCents: number;
  /** Entry plus the buyer's shipping. */
  cashCostCents: number;
  /** Exit minus selling fees and postage. */
  netProceedsCents: number;
  feesCents: number;
  grossResultCents: number;
  netResultCents: number;
  /** Net result over cash cost, in parts per million. */
  netReturnPpm: number;
}

export type BrokenAssumptionCode =
  /** The price went the other way. */
  | 'price_direction'
  /** Right direction, but outside the stated range. */
  | 'price_beyond_range'
  /** The price paid differed from the quote the call assumed. */
  | 'entry_price'
  /** The outcome landed inside the stated range. */
  | 'range_held'
  /** No range was stated, so nothing could break. */
  | 'no_expectation';

export interface GapContribution {
  code: 'price_path' | 'entry_price';
  cents: number;
}

export interface GapExplanation {
  expectedNetCents: number | null;
  realizedNetCents: number;
  /** realized minus expected. */
  gapCents: number | null;
  /** Sums exactly to `gapCents`. */
  contributions: GapContribution[];
  broken: { code: BrokenAssumptionCode; label: string; contributionCents: number };
}

export type OutcomeMissingReason =
  | 'no_entry'
  | 'stale_entry'
  | 'no_quote_after_entry'
  | 'outside_tolerance'
  | 'insufficient_elapsed'
  | 'stale_copy'
  | 'basis_mismatch';

export interface AlternativeOutcome {
  /** How the alternative was matched, in plain words. */
  rule: string;
  peer: ReplayPeer | null;
  status: 'resolved' | 'missing' | 'none';
  result: CostedResult | null;
  /** This print's net result minus the alternative's. */
  versusCents: number | null;
}

export interface ResolvedOutcome {
  status: 'resolved';
  asOfDay: string;
  horizonDays: number;
  maturesOn: string;
  labelPolicy: string;
  /** Mark-to-market: a later price mark, not a sale that happened. */
  basis: string;
  exitDay: string;
  /** exit day minus the target day (negative: early). */
  lagDays: number;
  unchangedSinceEntry: boolean;
  path: PathPoint[];
  result: CostedResult;
  /** Passing keeps the cash: 0 by definition. */
  versusPassCents: number;
  alternative: AlternativeOutcome;
  explanation: GapExplanation;
}

export type OutcomeView =
  | { status: 'hidden'; maturesOn: string; mature: boolean }
  /** Not finished yet. There is no number to show. */
  | { status: 'immature'; maturesOn: string; daysUntilMature: number }
  /** Finished, but no qualifying later price exists. */
  | { status: 'missing'; maturesOn: string; reason: OutcomeMissingReason }
  | ResolvedOutcome;

export type ScoreSkipReason =
  | 'outcome_immature'
  | 'outcome_missing'
  | 'no_call'
  /** Grading and trades are not scored from the raw price path. */
  | 'needs_own_outcome';

export type AdviceScore =
  | { state: 'not_scored'; reason: ScoreSkipReason }
  | {
      state: 'scored';
      stance: 'buy' | 'pass';
      verdict: 'right' | 'wrong';
      /** Loss a buy call led to, or gain a pass call missed. 0 when right. */
      errorCents: number;
      /** Loss a pass call avoided. 0 otherwise. */
      avoidedLossCents: number;
    };

export type ActionScore =
  | { state: 'not_scored'; reason: ScoreSkipReason }
  | {
      state: 'scored';
      verdict: 'right' | 'wrong';
      errorCents: number;
      /** Net result of what was done: the trade for a buy, 0 for staying out. */
      realizedCents: number;
      followedAdvice: boolean | null;
    };

export interface JournalEntry {
  id: number;
  createdAt: string;
  action: JournalAction;
  print: PrintRef;
  reason: string;
  /** Price I was aiming for. */
  targetCents: number | null;
  /** What I paid, for a purchase. */
  paidCents: number | null;
  horizonDays: number;
  frozenRecordId: string;
  /** Day the frozen record describes. */
  decidedOn: string;
}

export interface ScoredJournalEntry extends JournalEntry {
  outcome: OutcomeView;
  advice: AdviceScore;
  mine: ActionScore;
  brokenAssumption: BrokenAssumptionCode | null;
}

export type JournalSort = 'recent' | 'largest_errors' | 'useful_warnings' | 'failure_types';
export const JOURNAL_SORTS: JournalSort[] = [
  'recent',
  'largest_errors',
  'useful_warnings',
  'failure_types',
];

export interface FailureType {
  code: BrokenAssumptionCode;
  count: number;
  /** Sum of the absolute gaps, in cents. */
  totalGapCents: number;
}

/** A research receipt with no account, cost or collection data in it. */
export interface ResearchReceipt {
  kind: 'research-receipt/1';
  recordId: string;
  sha256: string;
  frozenAt: string;
  asOfDay: string;
  print: PrintRef & { name: string | null; setName: string | null; number: string | null };
  quote: {
    line: string;
    amountCents: number | null;
    kind: string | null;
    feed: string | null;
    freshness: string | null;
    observedDay: string | null;
    traceRef: string;
  };
  forecast: ReplayForecast;
  entry: ReplayEntry;
  uncertainty: ReplayUncertainty;
  gradePremium: ReplayGradePremium | null;
  peers: ReplayPeer[];
  evidence: ReplayEvidenceItem[];
  gaps: ReplayGap[];
  recommendation: { stance: AdviceStance; label: string | null; warnings: string[] };
  versions: ReplayVersions;
  dataFingerprint: string;
}
