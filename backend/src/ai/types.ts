/**
 * Core contracts of the AI layer.
 *
 * A model never produces a number, a date or an id. Code computes typed
 * `Fact`s, groups them into `EvidenceItem`s with stable ids, and a model (or
 * the deterministic writer) may only produce `Claim`s that cite those ids.
 * Every claim is checked against the facts it cites before anything is shown.
 */

export type Direction = 'up' | 'down' | 'flat';

interface FactBase {
  /** Stable name inside its evidence item, e.g. `current_price`. */
  key: string;
  /** Short human label shown to the model next to the value. */
  label: string;
}

export interface MoneyFact extends FactBase {
  kind: 'money';
  cents: number;
  /** Set when the amount is a change, so "rose"/"fell" can be checked. */
  direction?: Direction;
}

export interface PercentFact extends FactBase {
  kind: 'percent';
  /** Percent points, already rounded to `decimals`. */
  value: number;
  decimals: number;
  /** True when the sign carries meaning (a change), false for a share. */
  signed: boolean;
}

/** A calibrated probability from a calculator, in percent points. */
export interface ProbabilityFact extends FactBase {
  kind: 'probability';
  value: number;
  decimals: number;
}

export interface CountFact extends FactBase {
  kind: 'count';
  value: number;
  unit?: string;
}

/** A bounded score such as "72 out of 100". Never a probability. */
export interface ScoreFact extends FactBase {
  kind: 'score';
  value: number;
  outOf: number;
}

export interface DateFact extends FactBase {
  kind: 'date';
  /** Calendar date, `YYYY-MM-DD`. */
  iso: string;
}

export interface RatioFact extends FactBase {
  kind: 'ratio';
  value: number;
  decimals: number;
}

/** A categorical value from a calculator, e.g. a rating label. */
export interface LabelFact extends FactBase {
  kind: 'label';
  value: string;
}

export type Fact =
  | MoneyFact
  | PercentFact
  | ProbabilityFact
  | CountFact
  | ScoreFact
  | DateFact
  | RatioFact
  | LabelFact;

/** Where an evidence item came from. Only the first two are trusted. */
export type EvidenceSource =
  | 'calculator'
  | 'market_data'
  | 'external_signal'
  | 'listing'
  | 'ocr'
  | 'user_prompt';

export const TRUSTED_SOURCES: readonly EvidenceSource[] = ['calculator', 'market_data'];

/**
 * What a claim is allowed to do with an item.
 *  - `basis`: the thing being explained is computed from it (a rating from a forecast).
 *  - `forecast`: a calculator's statement about the future.
 *  - `proved_driver`: a measured mechanism that code has tied to the outcome.
 *  - `context`: happened around the same time; not shown to be a cause.
 */
export type EvidenceTag = 'basis' | 'forecast' | 'proved_driver' | 'context';

export type Stance = 'positive' | 'negative' | 'neutral' | 'mixed';

export interface EntityRef {
  type: 'card' | 'set' | 'character' | 'market';
  /** Card id / set id when known. */
  id?: string;
  /** Names a claim may use for this entity (card name, set name, variant, grade). */
  labels: string[];
}

export interface EvidenceItem {
  /** Stable id a claim cites, e.g. `calc.forecast`, `sig.3`. */
  id: string;
  source: EvidenceSource;
  tags: EvidenceTag[];
  /** One calculator-written sentence describing the item. Trusted text. */
  title: string;
  facts: Fact[];
  /** Lower-case words a claim would use when it really is about this item. */
  topics: string[];
  entity?: EntityRef;
  /** Qualitative lean of the item, when it has one. */
  stance?: Stance;
  /** Items sharing a group are about the same question and may disagree. */
  disagreementGroup?: string;
  /** Text from outside the app. Sanitized; data, never instructions. */
  untrustedText?: string;
  /** True when the untrusted text looked like an instruction to the model. */
  suspicious?: boolean;
  /** Private to one account; leaves the process only with explicit consent. */
  private?: boolean;
  /** Source timestamp (ISO) and link, kept for display. */
  occurredAt?: string | null;
  url?: string | null;
}

export type ClaimRole = 'summary' | 'driver' | 'context' | 'unknown';

export interface Claim {
  text: string;
  evidence: string[];
  role: ClaimRole;
}

export interface SubjectRef {
  /** The id the model must echo back. A different id rejects the whole output. */
  id: string;
  entity: EntityRef;
}

export type WithheldCode =
  | 'unknown_evidence_id'
  | 'no_citation'
  | 'irrelevant_citation'
  | 'unsupported_number'
  | 'false_precision'
  | 'wrong_sign'
  | 'unsupported_date'
  | 'unsupported_comparison'
  | 'direction_contradiction'
  | 'direction_unsupported'
  | 'prediction_unsupported'
  | 'certainty_language'
  | 'causal_unsupported'
  | 'unknown_id'
  | 'variant_mismatch'
  | 'unsafe_content'
  | 'copied_untrusted_text'
  | 'suspicious_source'
  | 'too_long'
  | 'duplicate'
  | 'unsupported_attribution';

export interface WithheldClaim {
  /** Position of the claim in the model output. The text itself is not kept. */
  index: number;
  codes: WithheldCode[];
}

export type FallbackReason =
  | 'no_provider'
  | 'privacy_blocked'
  | 'budget_exhausted'
  | 'circuit_open'
  | 'timeout'
  | 'provider_error'
  | 'empty_output'
  | 'malformed_json'
  | 'schema_invalid'
  | 'subject_mismatch'
  | 'validation_failed';

export interface PublicEvidence {
  id: string;
  source: EvidenceSource;
  tags: EvidenceTag[];
  title: string;
  facts: Array<{ key: string; label: string; display: string }>;
  stance?: Stance;
  occurredAt?: string | null;
  url?: string | null;
}

export interface AiResult {
  task: string;
  schemaVersion: string;
  mode: 'model' | 'deterministic';
  fallbackReason?: FallbackReason;
  /** Display-ready text built only from accepted claims. */
  text: string;
  claims: Claim[];
  /** Evidence the accepted claims cite, in a shape safe to send to a browser. */
  evidence: PublicEvidence[];
  withheld: WithheldClaim[];
  /** Code-computed notes (disagreement, unknowns). Never model text. */
  notes: string[];
  inputVersion: string;
  provider?: { name: string; model: string };
  cached: boolean;
  generatedAt: string;
}

export type Clock = () => number;
