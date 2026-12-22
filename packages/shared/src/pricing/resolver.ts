/**
 * Deterministic quote resolver.
 *
 * Inputs: the requested identity, a purpose, a cutoff, a currency and the
 * observations on hand. Output: the selected quote with its basis and
 * freshness, a reason code for every candidate that was not selected, and a
 * trace reference that is a hash of the inputs.
 *
 * The same inputs always give the same cents and the same reference, in any
 * input order, on the server and in the browser. Nothing reads a clock, a
 * random source, or a card id.
 */

import { daysBetween, marketDayOfInstant } from './days';
import {
  identityKey,
  scopeMismatches,
  type AssetScope,
  type Edition,
  type QuoteIdentity,
  type ScopeMismatch,
} from './identity';
import { convertMoney, findFxRate, type CurrencyCode, type FxRate, type Money } from './money';
import {
  observedDayOf,
  type FeedClass,
  type Marketplace,
  type ObservationKind,
  type ObservationSample,
  type PriceObservation,
} from './observation';
import {
  QUOTE_POLICIES,
  QUOTE_POLICY_VERSION,
  freshnessWindowFor,
  type QuotePolicy,
  type QuotePurpose,
} from './policies';
import { traceRefFor, type Sha256Hex } from './trace';

export interface QuoteRequest {
  identity: QuoteIdentity;
  purpose: QuotePurpose;
  /** ISO instant (or market day). Nothing first available after it may be used. */
  cutoff: string;
  currency: CurrencyCode;
  /** Dated rates the resolver may use. Without one, a foreign amount is rejected, not guessed. */
  fx?: FxRate[];
  /** Names the data snapshot the observations came from (for the trace). */
  snapshotId?: string | null;
}

export type RejectionReason =
  | ScopeMismatch
  | 'kind_not_allowed_for_purpose'
  | 'after_cutoff'
  | 'point_in_time_unknown'
  | 'unknown_amount'
  | 'non_positive_amount'
  | 'quarantined_mapping'
  | 'marketplace_not_allowed'
  | 'feed_class_not_allowed'
  | 'carried_forward_not_allowed'
  | 'self_contradicting_quote'
  | 'guide_contradicts_last_sale'
  | 'currency_not_convertible'
  | 'insufficient_sample'
  | 'too_old_for_purpose'
  | 'lower_priority_than_selected';

export type RankCriterion =
  | 'kind'
  | 'marketplace'
  | 'freshness'
  | 'feed_class'
  | 'observation_day'
  | 'tie_break';

export type SelectionReason =
  | 'only_eligible_candidate'
  | 'preferred_kind'
  | 'preferred_marketplace'
  | 'fresher_than_alternatives'
  | 'most_direct_feed'
  | 'most_recent_observation'
  | 'stable_tie_break'
  | 'stale_last_reliable_observation'
  | 'carried_forward_shown_at_source_day'
  | 'mixed_condition_basis'
  | 'single_sale_basis'
  | 'currency_converted';

export type FreshnessState = 'fresh' | 'aging' | 'stale';

export interface RejectedCandidate {
  observationId: string;
  sourceKey: string;
  feed: string;
  feedClass: FeedClass;
  marketplace: Marketplace;
  kind: ObservationKind;
  asOfDay: string;
  observedDay: string;
  /** Native amount, exactly as observed. */
  amount: Money | null;
  reason: RejectionReason;
  /** Every scope difference, or which ranking step decided it. */
  detail: string | null;
}

export interface QuoteBasis {
  kind: ObservationKind;
  marketplace: Marketplace;
  feed: string;
  feedClass: FeedClass;
  language: string;
  edition: Edition;
  finish: string;
  /** Asset the selected observation actually prices (may be mixed condition). */
  asset: AssetScope;
  sample: ObservationSample | null;
}

export interface QuoteFreshness {
  state: FreshnessState;
  /** Market day of the cutoff the age is measured from. */
  cutoffDay: string;
  /** Day the selected value was really observed. */
  observedDay: string;
  /** Latest day the same value was re-filed (the refresh date). */
  refreshDay: string;
  /** First day of the current unbroken run of this exact value: when the price last changed. */
  lastChangedDay: string | null;
  ageDays: number;
  /** The selected row is a carried-forward copy standing in for its source day. */
  carriedForward: boolean;
}

export interface FeedAmount {
  feed: string;
  sourceKey: string;
  observationId: string;
  observedDay: string;
  amount: Money;
}

export interface QuoteSpread {
  day: string;
  low: Money;
  high: Money;
  feeds: FeedAmount[];
}

export interface QuoteCoverage {
  /** Observations supplied. */
  observations: number;
  /** Distinct feed + kind + scope series among them. */
  series: number;
  /** Series heads that were evaluated (the latest row of each series at the cutoff). */
  candidates: number;
  eligible: number;
  /** Earlier rows of the evaluated series, used only to date the last change. */
  historyRows: number;
  /** Rows filed after the cutoff. */
  afterCutoffRows: number;
  feedsSeen: string[];
  feedsEligible: string[];
}

export interface ResolvedQuote {
  status: 'resolved' | 'unknown';
  purpose: QuotePurpose;
  policyVersion: string;
  identity: QuoteIdentity;
  identityKey: string;
  cutoff: string;
  cutoffDay: string;
  currency: CurrencyCode;
  snapshotId: string | null;
  /** Selected amount in the requested currency. `null` when unknown, never 0. */
  amount: Money | null;
  /** The same amount in the source's own currency. */
  nativeAmount: Money | null;
  /** Rate used when `amount` and `nativeAmount` differ in currency. */
  fx: FxRate | null;
  basis: QuoteBasis | null;
  selectedObservationId: string | null;
  freshness: QuoteFreshness | null;
  /** Same kind and marketplace, same observed day, different feeds: kept, not averaged. */
  spread: QuoteSpread | null;
  /** Every eligible feed's latest figure for the selected kind and marketplace. */
  feedRange: FeedAmount[];
  /** Most recent single sale of the exact scope, separate from any guide. */
  lastSale: { amount: Money; day: string; observationId: string } | null;
  whySelected: SelectionReason[];
  rejected: RejectedCandidate[];
  coverage: QuoteCoverage;
  unknownReason: 'no_observations' | 'no_eligible_observation' | null;
  traceRef: string;
}

interface Head {
  observation: PriceObservation;
  observedDay: string;
  refreshDay: string;
  lastChangedDay: string | null;
  historyRows: number;
}

interface Eligible extends Head {
  amount: Money;
  fx: FxRate | null;
  ageDays: number;
  state: FreshnessState;
  rank: number[];
}

const FRESHNESS_RANK: Record<FreshnessState, number> = { fresh: 0, aging: 1, stale: 2 };

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sameAmount(a: Money | null, b: Money | null): boolean {
  if (a == null || b == null) return false;
  return a.minor === b.minor && a.currency === b.currency;
}

function instantOf(value: string): number | null {
  const trimmed = value.trim();
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

type CutoffTest = (observation: PriceObservation) => boolean;

/**
 * Tells whether an observation was filed or first available after the cutoff.
 * Every row an ingestion run wrote shares one arrival time, so each distinct
 * time is judged once.
 */
function afterCutoffTest(cutoff: string, cutoffDay: string): CutoffTest {
  // A date-only cutoff covers its whole market day.
  const wholeDay = /^\d{4}-\d{2}-\d{2}$/.test(cutoff.trim());
  const limit = wholeDay ? null : instantOf(cutoff);
  const arrivedLate = (firstAvailableAt: string): boolean => {
    if (wholeDay) {
      const availableDay = marketDayOfInstant(firstAvailableAt);
      return availableDay != null && availableDay > cutoffDay;
    }
    const available = instantOf(firstAvailableAt);
    return available != null && limit != null && available > limit;
  };
  const judged = new Map<string, boolean>();
  return (observation) => {
    if (observation.asOfDay > cutoffDay) return true;
    if (!observation.firstAvailableAt) return false;
    let late = judged.get(observation.firstAvailableAt);
    if (late === undefined) {
      late = arrivedLate(observation.firstAvailableAt);
      judged.set(observation.firstAvailableAt, late);
    }
    return late;
  };
}

type IdentityKeys = (identity: QuoteIdentity) => string;

/** `identityKey`, built once per identity object: the figures of one row share theirs. */
function identityKeys(): IdentityKeys {
  const keys = new Map<QuoteIdentity, string>();
  return (identity) => {
    let key = keys.get(identity);
    if (key === undefined) {
      key = identityKey(identity);
      keys.set(identity, key);
    }
    return key;
  };
}

/** Latest row of each feed + kind + scope series at the cutoff, with its history summarised. */
function seriesHeads(
  observations: readonly PriceObservation[],
  isAfterCutoff: CutoffTest,
  keyOf: IdentityKeys
): { heads: Head[]; afterCutoff: PriceObservation[]; seriesCount: number; lateRows: number } {
  const series = new Map<string, PriceObservation[]>();
  for (const observation of observations) {
    const key = [
      observation.feed,
      observation.marketplace,
      observation.kind,
      observation.sourceKey,
      keyOf(observation.identity),
    ].join('\u0001');
    const list = series.get(key);
    if (list) list.push(observation);
    else series.set(key, [observation]);
  }

  const heads: Head[] = [];
  const afterCutoff: PriceObservation[] = [];
  let lateRows = 0;
  const keys = Array.from(series.keys()).sort(compareText);
  for (const key of keys) {
    const rows = series.get(key) as PriceObservation[];
    const usable: PriceObservation[] = [];
    const late: PriceObservation[] = [];
    for (const row of rows) {
      if (isAfterCutoff(row)) late.push(row);
      else usable.push(row);
    }
    late.sort((a, b) => compareText(a.asOfDay, b.asOfDay) || compareText(a.id, b.id));
    if (late.length > 0) afterCutoff.push(late[0]);
    lateRows += late.length;
    if (usable.length === 0) continue;
    // Oldest first; on the same observed day the real read sorts before its copies.
    usable.sort(
      (a, b) =>
        compareText(observedDayOf(a), observedDayOf(b)) ||
        Number(b.flags.carriedForward) - Number(a.flags.carriedForward) ||
        compareText(b.asOfDay, a.asOfDay) ||
        compareText(a.id, b.id)
    );
    const headRow = usable[usable.length - 1];
    const headDay = observedDayOf(headRow);

    let refreshDay = headRow.asOfDay;
    let lastChangedDay: string | null = headRow.valueSinceDay;
    let index = usable.length - 1;
    while (index >= 0 && sameAmount(usable[index].amount, headRow.amount)) {
      const row = usable[index];
      if (row.asOfDay > refreshDay) refreshDay = row.asOfDay;
      const day = observedDayOf(row);
      if (lastChangedDay == null || day < lastChangedDay) lastChangedDay = day;
      if (row.valueSinceDay && row.valueSinceDay < lastChangedDay) {
        lastChangedDay = row.valueSinceDay;
      }
      index -= 1;
    }
    // A single row says nothing about when the value last changed unless it carries the day.
    if (usable.length === 1 && headRow.valueSinceDay == null) lastChangedDay = null;

    heads.push({
      observation: headRow,
      observedDay: headDay,
      refreshDay,
      lastChangedDay,
      historyRows: usable.length - 1,
    });
  }
  return { heads, afterCutoff, seriesCount: keys.length, lateRows };
}

function normalize(
  observation: PriceObservation,
  currency: CurrencyCode,
  fx: readonly FxRate[] | undefined
): { amount: Money; fx: FxRate | null } | null {
  const native = observation.amount as Money;
  if (native.currency === currency) return { amount: native, fx: null };
  if (observation.preConverted && observation.preConverted.amount.currency === currency) {
    return { amount: observation.preConverted.amount, fx: observation.preConverted.fx };
  }
  const rate = findFxRate(fx, native.currency, currency);
  if (!rate) return null;
  const converted = convertMoney(native, currency, rate);
  return converted ? { amount: converted, fx: rate } : null;
}

const SCOPE_ORDER: ScopeMismatch[] = [
  'different_game',
  'different_language',
  'different_set',
  'different_card',
  'different_number',
  'different_edition',
  'different_art',
  'different_stamp',
  'different_signature',
  'different_finish',
  'different_asset_kind',
  'different_grading_company',
  'different_grade',
  'different_grade_designation',
  'different_condition',
  'mixed_condition',
  'unspecified_condition',
];

function rejection(
  head: Head,
  reason: RejectionReason,
  detail: string | null = null
): RejectedCandidate {
  const observation = head.observation;
  return {
    observationId: observation.id,
    sourceKey: observation.sourceKey,
    feed: observation.feed,
    feedClass: observation.feedClass,
    marketplace: observation.marketplace,
    kind: observation.kind,
    asOfDay: observation.asOfDay,
    observedDay: head.observedDay,
    amount: observation.amount,
    reason,
    detail,
  };
}

function canonicalInput(
  request: QuoteRequest,
  cutoffDay: string,
  observations: readonly PriceObservation[],
  keyOf: IdentityKeys
): string {
  const money = (m: Money | null): string => (m ? `${m.minor}${m.currency}${m.scale}` : 'null');
  const rate = (r: FxRate): string => `${r.base}>${r.quote}@${r.rate}@${r.asOf ?? '-'}@${r.source}`;
  const rows = observations
    .map((o) =>
      [
        o.id,
        o.kind,
        o.marketplace,
        o.feed,
        o.feedClass,
        o.sourceKey,
        keyOf(o.identity),
        money(o.amount),
        o.preConverted ? `${money(o.preConverted.amount)}/${rate(o.preConverted.fx)}` : '-',
        o.asOfDay,
        o.observedAt ?? '-',
        o.firstAvailableAt ?? '-',
        o.valueSinceDay ?? '-',
        o.sample ? `${o.sample.windowDays ?? '-'}/${o.sample.count ?? '-'}` : '-',
        `${Number(o.flags.carriedForward)}${Number(o.flags.selfContradicting)}${Number(
          o.flags.quarantined
        )}${Number(o.flags.verifiedMapping)}${Number(o.flags.nativeDerived)}${Number(
          o.flags.contradictedByLastSale
        )}`,
      ].join('\u0001')
    )
    .sort(compareText);
  const rates = (request.fx ?? []).map(rate).sort(compareText);
  return [
    QUOTE_POLICY_VERSION,
    identityKey(request.identity),
    request.purpose,
    request.cutoff,
    cutoffDay,
    request.currency,
    request.snapshotId ?? '-',
    rates.join('\u0002'),
    rows.join('\u0002'),
  ].join('\u0003');
}

const CRITERIA: RankCriterion[] = [
  'kind',
  'marketplace',
  'freshness',
  'feed_class',
  'observation_day',
];

function compareEligible(a: Eligible, b: Eligible): number {
  for (let i = 0; i < a.rank.length; i++) {
    if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i];
  }
  return (
    compareText(b.observedDay, a.observedDay) ||
    compareText(a.observation.feed, b.observation.feed) ||
    compareText(a.observation.id, b.observation.id)
  );
}

function decidingCriterion(winner: Eligible, loser: Eligible): RankCriterion {
  for (let i = 0; i < winner.rank.length; i++) {
    if (winner.rank[i] !== loser.rank[i]) return CRITERIA[i];
  }
  if (winner.observedDay !== loser.observedDay) return 'observation_day';
  return 'tie_break';
}

export interface ResolveOptions {
  /** The runtime's own SHA-256, used for the trace reference. Never changes the result. */
  sha256?: Sha256Hex;
}

export function resolveQuote(
  request: QuoteRequest,
  observations: readonly PriceObservation[],
  options: ResolveOptions = {}
): ResolvedQuote {
  const policy: QuotePolicy = QUOTE_POLICIES[request.purpose];
  const cutoffDay = marketDayOfInstant(request.cutoff) ?? request.cutoff.slice(0, 10);
  const allowedKinds = request.identity.asset.kind === 'slab' ? policy.slabKinds : policy.rawKinds;

  const isAfterCutoff = afterCutoffTest(request.cutoff, cutoffDay);
  const keyOf = identityKeys();
  const { heads, afterCutoff, seriesCount, lateRows } = seriesHeads(
    observations,
    isAfterCutoff,
    keyOf
  );
  const rejected: RejectedCandidate[] = [];
  const eligible: Eligible[] = [];

  for (const late of afterCutoff) {
    rejected.push(
      rejection(
        {
          observation: late,
          observedDay: observedDayOf(late),
          refreshDay: late.asOfDay,
          lastChangedDay: null,
          historyRows: 0,
        },
        'after_cutoff'
      )
    );
  }

  for (const head of heads) {
    const observation = head.observation;

    const mismatches = scopeMismatches(request.identity, observation.identity).filter(
      (m) => !(m === 'mixed_condition' && policy.mixedConditionKinds.indexOf(observation.kind) >= 0)
    );
    if (mismatches.length > 0) {
      const first = SCOPE_ORDER.filter((m) => mismatches.indexOf(m) >= 0)[0];
      rejected.push(rejection(head, first, mismatches.join(',')));
      continue;
    }
    const kindRank = allowedKinds.indexOf(observation.kind);
    if (kindRank < 0) {
      rejected.push(rejection(head, 'kind_not_allowed_for_purpose', observation.kind));
      continue;
    }
    if (observation.amount == null) {
      rejected.push(rejection(head, 'unknown_amount'));
      continue;
    }
    if (observation.amount.minor <= 0) {
      rejected.push(rejection(head, 'non_positive_amount'));
      continue;
    }
    if (observation.flags.quarantined) {
      rejected.push(rejection(head, 'quarantined_mapping'));
      continue;
    }
    const marketplaceRank = policy.marketplaces.indexOf(observation.marketplace);
    if (marketplaceRank < 0) {
      rejected.push(rejection(head, 'marketplace_not_allowed', observation.marketplace));
      continue;
    }
    const feedRank = policy.feedClasses.indexOf(observation.feedClass);
    if (feedRank < 0) {
      rejected.push(rejection(head, 'feed_class_not_allowed', observation.feedClass));
      continue;
    }
    if (observation.flags.carriedForward && !policy.allowCarriedForward) {
      rejected.push(rejection(head, 'carried_forward_not_allowed'));
      continue;
    }
    if (
      policy.pointInTime === 'strict' &&
      !observation.firstAvailableAt &&
      !(observation.asOfDay < cutoffDay)
    ) {
      rejected.push(rejection(head, 'point_in_time_unknown'));
      continue;
    }
    if (observation.flags.selfContradicting) {
      rejected.push(rejection(head, 'self_contradicting_quote'));
      continue;
    }
    if (observation.flags.contradictedByLastSale) {
      rejected.push(rejection(head, 'guide_contradicts_last_sale'));
      continue;
    }
    const normalized = normalize(observation, request.currency, request.fx);
    if (!normalized) {
      rejected.push(
        rejection(
          head,
          'currency_not_convertible',
          `${observation.amount.currency}>${request.currency}`
        )
      );
      continue;
    }
    const count = observation.sample ? observation.sample.count : null;
    if (policy.minSampleCount != null && count != null && count < policy.minSampleCount) {
      rejected.push(rejection(head, 'insufficient_sample', `${count}<${policy.minSampleCount}`));
      continue;
    }
    const ageDays = Math.max(0, daysBetween(head.observedDay, cutoffDay) ?? 0);
    if (policy.maxAgeDays != null && ageDays > policy.maxAgeDays) {
      rejected.push(rejection(head, 'too_old_for_purpose', `${ageDays}d>${policy.maxAgeDays}d`));
      continue;
    }
    const window = freshnessWindowFor(policy, observation.kind);
    const state: FreshnessState =
      ageDays <= window.freshDays ? 'fresh' : ageDays <= window.agingDays ? 'aging' : 'stale';

    eligible.push({
      ...head,
      amount: normalized.amount,
      fx: normalized.fx,
      ageDays,
      state,
      rank: [kindRank, marketplaceRank, FRESHNESS_RANK[state], feedRank],
    });
  }

  eligible.sort(compareEligible);
  const selected = eligible.length > 0 ? eligible[0] : null;

  const whySelected: SelectionReason[] = [];
  if (selected) {
    const others = eligible.slice(1);
    if (others.length === 0) {
      whySelected.push('only_eligible_candidate');
    } else {
      const criteria: RankCriterion[] = [];
      for (const other of others) {
        const criterion = decidingCriterion(selected, other);
        if (criteria.indexOf(criterion) < 0) criteria.push(criterion);
        rejected.push(rejection(other, 'lower_priority_than_selected', criterion));
      }
      if (criteria.indexOf('kind') >= 0) whySelected.push('preferred_kind');
      if (criteria.indexOf('marketplace') >= 0) whySelected.push('preferred_marketplace');
      if (criteria.indexOf('freshness') >= 0) whySelected.push('fresher_than_alternatives');
      if (criteria.indexOf('feed_class') >= 0) whySelected.push('most_direct_feed');
      if (criteria.indexOf('observation_day') >= 0) whySelected.push('most_recent_observation');
      if (criteria.indexOf('tie_break') >= 0) whySelected.push('stable_tie_break');
    }
    if (selected.state === 'stale') whySelected.push('stale_last_reliable_observation');
    if (selected.observation.flags.carriedForward) {
      whySelected.push('carried_forward_shown_at_source_day');
    }
    const asset = selected.observation.identity.asset;
    if (asset.kind === 'raw' && asset.condition === 'mixed') {
      whySelected.push('mixed_condition_basis');
    }
    if (selected.observation.kind === 'sale' && request.purpose !== 'sale') {
      whySelected.push('single_sale_basis');
    }
    if (selected.fx) whySelected.push('currency_converted');
  }

  const sameBasis = selected
    ? eligible.filter(
        (e) =>
          e.observation.kind === selected.observation.kind &&
          e.observation.marketplace === selected.observation.marketplace
      )
    : [];
  const feedRange: FeedAmount[] = sameBasis
    .map((e) => ({
      feed: e.observation.feed,
      sourceKey: e.observation.sourceKey,
      observationId: e.observation.id,
      observedDay: e.observedDay,
      amount: e.amount,
    }))
    .sort((a, b) => compareText(a.feed, b.feed) || compareText(a.observationId, b.observationId));

  let spread: QuoteSpread | null = null;
  if (selected) {
    const sameDay = feedRange.filter((f) => f.observedDay === selected.observedDay);
    const minors = sameDay.map((f) => f.amount.minor);
    const low = Math.min.apply(null, minors);
    const high = Math.max.apply(null, minors);
    if (sameDay.length > 1 && low !== high) {
      spread = {
        day: selected.observedDay,
        low: sameDay.filter((f) => f.amount.minor === low)[0].amount,
        high: sameDay.filter((f) => f.amount.minor === high)[0].amount,
        feeds: sameDay,
      };
    }
  }

  // Last executed sale of the exact scope, kept apart from guides and marks.
  let lastSale: ResolvedQuote['lastSale'] = null;
  for (const observation of observations) {
    if (observation.kind !== 'sale') continue;
    if (observation.amount == null || observation.amount.minor <= 0) continue;
    if (observation.flags.quarantined) continue;
    if (isAfterCutoff(observation)) continue;
    if (scopeMismatches(request.identity, observation.identity).length > 0) continue;
    const normalized = normalize(observation, request.currency, request.fx);
    if (!normalized) continue;
    const day = observedDayOf(observation);
    if (
      lastSale == null ||
      day > lastSale.day ||
      (day === lastSale.day && observation.id < lastSale.observationId)
    ) {
      lastSale = { amount: normalized.amount, day, observationId: observation.id };
    }
  }

  rejected.sort(
    (a, b) =>
      compareText(a.feed, b.feed) ||
      compareText(a.kind, b.kind) ||
      compareText(a.observationId, b.observationId)
  );

  const feedsSeen: string[] = [];
  for (const observation of observations) {
    if (feedsSeen.indexOf(observation.feed) < 0) feedsSeen.push(observation.feed);
  }
  feedsSeen.sort(compareText);
  const feedsEligible: string[] = [];
  for (const e of eligible) {
    if (feedsEligible.indexOf(e.observation.feed) < 0) feedsEligible.push(e.observation.feed);
  }
  feedsEligible.sort(compareText);

  const coverage: QuoteCoverage = {
    observations: observations.length,
    series: seriesCount,
    candidates: heads.length,
    eligible: eligible.length,
    historyRows: heads.reduce((sum, h) => sum + h.historyRows, 0),
    afterCutoffRows: lateRows,
    feedsSeen,
    feedsEligible,
  };

  return {
    status: selected ? 'resolved' : 'unknown',
    purpose: request.purpose,
    policyVersion: QUOTE_POLICY_VERSION,
    identity: request.identity,
    identityKey: identityKey(request.identity),
    cutoff: request.cutoff,
    cutoffDay,
    currency: request.currency,
    snapshotId: request.snapshotId ?? null,
    amount: selected ? selected.amount : null,
    nativeAmount: selected ? selected.observation.amount : null,
    fx: selected ? selected.fx : null,
    basis: selected
      ? {
          kind: selected.observation.kind,
          marketplace: selected.observation.marketplace,
          feed: selected.observation.feed,
          feedClass: selected.observation.feedClass,
          language: selected.observation.identity.language,
          edition: selected.observation.identity.printing.edition,
          finish: selected.observation.identity.finish,
          asset: selected.observation.identity.asset,
          sample: selected.observation.sample,
        }
      : null,
    selectedObservationId: selected ? selected.observation.id : null,
    freshness: selected
      ? {
          state: selected.state,
          cutoffDay,
          observedDay: selected.observedDay,
          refreshDay: selected.refreshDay,
          lastChangedDay: selected.lastChangedDay,
          ageDays: selected.ageDays,
          carriedForward: selected.observation.flags.carriedForward,
        }
      : null,
    spread,
    feedRange,
    lastSale,
    whySelected,
    rejected,
    coverage,
    unknownReason: selected
      ? null
      : observations.length === 0
        ? 'no_observations'
        : 'no_eligible_observation',
    traceRef: traceRefFor(canonicalInput(request, cutoffDay, observations, keyOf), options.sha256),
  };
}
