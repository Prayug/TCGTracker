/**
 * The alert evaluator: a pure function of (rule, previous state, the newest
 * eligible observation, clock). It reads no database, no system clock and no
 * card id, so every rule below can be tested with a fake clock.
 *
 * An alert fires on a crossing, never on a refresh:
 *
 *   - a crossing is an eligible observation that meets the rule right after
 *     an eligible observation that did not;
 *   - a missing, stale or carried-forward reading is not an observation: it
 *     changes nothing, never fires and never counts as either side;
 *   - a rule that is already met when it is created or edited does not fire.
 *     It waits for the value to recover and cross again;
 *   - after firing, a price rule waits for a recovery past the rearm band, and
 *     nothing fires again inside the cooldown. A crossing inside the cooldown
 *     is held and delivered once the cooldown ends, if it still holds.
 */

export type AlertKind =
  | 'above'
  | 'below'
  | 'percent_change'
  | 'landed_ask'
  | 'psa_premium'
  | 'saved_search';

export const ALERT_KINDS: AlertKind[] = [
  'above',
  'below',
  'percent_change',
  'landed_ask',
  'psa_premium',
  'saved_search',
];

export type PercentDirection = 'up' | 'down' | 'either';

export const PPM = 1_000_000;
export const DEFAULT_COOLDOWN_MINUTES = 24 * 60;
/** A fired price rule rearms once the value is back past the line by this much. */
export const DEFAULT_REARM_BAND_PPM = 10_000;

export interface AlertRule {
  kind: AlertKind;
  /** Bumped by every threshold edit. */
  version: number;
  /** above, below, landed_ask: integer cents. */
  thresholdCents: number | null;
  /** percent_change, psa_premium: parts per million (10% is 100000). */
  thresholdPpm: number | null;
  /** percent_change only. */
  direction: PercentDirection;
  cooldownMs: number;
  rearmBandPpm: number;
}

export type ObservationUnit = 'cents' | 'ppm' | 'matches';

export interface AlertObservation {
  /** Names this exact reading. The same reading can never fire twice. */
  key: string;
  /** Cents for a price, ppm for a premium, the number of matches for a saved search. */
  value: number;
  unit: ObservationUnit;
  /** Market day the value was really observed. */
  observedDay: string;
  /** One sentence naming the price basis ("TCGplayer market price, Near Mint holofoil"). */
  basis: string;
  /** Reference into the shared quote contract, when the value came from it. */
  traceRef: string | null;
  /** saved_search: the prints that match now. */
  members?: string[];
  /** Parts of a derived value (landed ask, PSA premium), for the receipt. */
  parts?: Array<{ label: string; value: number; unit: ObservationUnit; observedDay?: string }>;
}

export type IneligibleReason =
  | 'no_observation'
  | 'stale'
  | 'carried_forward'
  | 'unknown_print'
  | 'unsupported_kind'
  | 'incomplete_rule'
  | 'too_broad'
  | 'source_error';

export type AlertReading =
  | { status: 'eligible'; observation: AlertObservation }
  | { status: 'ineligible'; reason: IneligibleReason; detail: string | null };

export type AlertPhase = 'new' | 'armed' | 'pending' | 'fired';

export interface AlertState {
  /** Rule version this state was last evaluated under. */
  version: number;
  phase: AlertPhase;
  /** The previous eligible observation. In `pending` it is the one before the crossing. */
  previous: AlertObservation | null;
  /** percent_change: the observation the change is measured from. */
  baseline: AlertObservation | null;
  /** saved_search: the prints that matched at the previous eligible observation. */
  known: string[] | null;
  lastFiredAt: string | null;
  cooldownUntil: string | null;
  /** True while a `fired` phase was entered without an event (met at creation or edit). */
  metWithoutCrossing: boolean;
}

export type EvaluationOutcome =
  | 'no_eligible_observation'
  | 'nothing_new'
  | 'baseline_recorded'
  | 'met_without_crossing'
  | 'watching'
  | 'crossed'
  | 'held_for_cooldown'
  | 'waiting_for_recovery'
  | 'rearmed';

export interface AlertFire {
  /**
   * Names the crossing, not the reading that confirmed it: the rule version,
   * the eligible observation before it and the previous fire time. A run that
   * is repeated or raced after the event was stored but before the state was
   * saved therefore produces the same key, whatever newer reading it sees,
   * while a later crossing from the same starting observation (a correction
   * that removed a newer row, a search whose matches came back) gets its own.
   */
  dedupeSuffix: string;
  firedAt: string;
  ruleVersion: number;
  observation: AlertObservation;
  /** The eligible observation before the crossing. */
  previous: AlertObservation | null;
  /** percent_change: what the change was measured from. */
  baseline: AlertObservation | null;
  /** percent_change: the signed change in ppm. */
  changePpm: number | null;
  /** saved_search: the prints that newly match. */
  newMatches: string[] | null;
}

export interface Evaluation {
  state: AlertState;
  fire: AlertFire | null;
  outcome: EvaluationOutcome;
  /** Set when the reading was not eligible. */
  ineligible: { reason: IneligibleReason; detail: string | null } | null;
}

export function initialState(rule: AlertRule): AlertState {
  return {
    version: rule.version,
    phase: 'new',
    previous: null,
    baseline: null,
    known: null,
    lastFiredAt: null,
    cooldownUntil: null,
    metWithoutCrossing: false,
  };
}

const scaleDown = (threshold: number, bandPpm: number): number =>
  Math.floor((threshold * (PPM - bandPpm)) / PPM);
const scaleUp = (threshold: number, bandPpm: number): number =>
  Math.ceil((threshold * (PPM + bandPpm)) / PPM);

/** Signed change from `from` to `to` in ppm, or null when there is nothing to measure from. */
export function changePpm(from: number, to: number): number | null {
  if (!(from > 0)) return null;
  return Math.round(((to - from) * PPM) / from);
}

/** A rule the evaluator can act on. Anything else is reported, never guessed. */
export function ruleIsComplete(rule: AlertRule): boolean {
  switch (rule.kind) {
    case 'above':
    case 'below':
    case 'landed_ask':
      return rule.thresholdCents != null && rule.thresholdCents > 0;
    case 'percent_change':
    case 'psa_premium':
      return rule.thresholdPpm != null && rule.thresholdPpm > 0;
    case 'saved_search':
      return true;
    default:
      return false;
  }
}

function meets(rule: AlertRule, value: number): boolean {
  switch (rule.kind) {
    case 'above':
      return value >= (rule.thresholdCents as number);
    case 'below':
    case 'landed_ask':
      return value <= (rule.thresholdCents as number);
    case 'psa_premium':
      return value >= (rule.thresholdPpm as number);
    default:
      return false;
  }
}

function recovered(rule: AlertRule, value: number): boolean {
  switch (rule.kind) {
    case 'above':
      return value < scaleDown(rule.thresholdCents as number, rule.rearmBandPpm);
    case 'below':
    case 'landed_ask':
      return value > scaleUp(rule.thresholdCents as number, rule.rearmBandPpm);
    case 'psa_premium':
      return value < scaleDown(rule.thresholdPpm as number, rule.rearmBandPpm);
    default:
      return true;
  }
}

/** percent_change: exact integer comparison, no rounded percentage decides a fire. */
function movedEnough(rule: AlertRule, baseline: number, value: number): boolean {
  if (!(baseline > 0)) return false;
  const threshold = rule.thresholdPpm as number;
  const delta = value - baseline;
  const up = delta * PPM >= threshold * baseline;
  const down = -delta * PPM >= threshold * baseline;
  if (rule.direction === 'up') return up;
  if (rule.direction === 'down') return down;
  return up || down;
}

const coolingDown = (state: AlertState, now: string): boolean =>
  state.cooldownUntil != null && Date.parse(now) < Date.parse(state.cooldownUntil);

function fireFor(
  rule: AlertRule,
  state: AlertState,
  observation: AlertObservation,
  now: string,
  extra: Pick<AlertFire, 'changePpm' | 'newMatches'>
): AlertFire {
  return {
    dedupeSuffix: `v${rule.version}:after:${state.previous ? state.previous.key : 'start'}:since:${state.lastFiredAt ?? 'never'}`,
    firedAt: now,
    ruleVersion: rule.version,
    observation,
    previous: state.previous,
    baseline: state.baseline,
    ...extra,
  };
}

const cooldownEnd = (rule: AlertRule, now: string): string =>
  new Date(Date.parse(now) + rule.cooldownMs).toISOString();

/**
 * After a threshold edit the state is re-read under the new rule from the
 * observation already on record, so the edit itself can never fire but a real
 * crossing of the new line afterwards still does. The cooldown starts over:
 * the dedupe key carries the rule version, so nothing can repeat.
 */
function rebase(rule: AlertRule, state: AlertState): AlertState {
  const base: AlertState = { ...state, version: rule.version, cooldownUntil: null };
  if (rule.kind === 'percent_change' || rule.kind === 'saved_search') {
    return { ...base, phase: state.phase === 'new' ? 'new' : 'armed', metWithoutCrossing: false };
  }
  if (!state.previous) return { ...base, phase: 'new', metWithoutCrossing: false };
  const met = meets(rule, state.previous.value);
  return { ...base, phase: met ? 'fired' : 'armed', metWithoutCrossing: met };
}

function evaluateThreshold(
  rule: AlertRule,
  state: AlertState,
  observation: AlertObservation,
  now: string
): Evaluation {
  const met = meets(rule, observation.value);
  const done = (next: AlertState, outcome: EvaluationOutcome, fire: AlertFire | null = null) => ({
    state: next,
    fire,
    outcome,
    ineligible: null,
  });

  if (state.phase === 'new') {
    return met
      ? done(
          { ...state, phase: 'fired', previous: observation, metWithoutCrossing: true },
          'met_without_crossing'
        )
      : done({ ...state, phase: 'armed', previous: observation }, 'watching');
  }
  if (state.phase === 'fired') {
    return recovered(rule, observation.value)
      ? done(
          { ...state, phase: 'armed', previous: observation, metWithoutCrossing: false },
          'rearmed'
        )
      : done({ ...state, previous: observation }, 'waiting_for_recovery');
  }
  // armed or pending
  if (!met) return done({ ...state, phase: 'armed', previous: observation }, 'watching');
  if (coolingDown(state, now)) {
    // `previous` stays the observation before the crossing until it is delivered.
    return done({ ...state, phase: 'pending' }, 'held_for_cooldown');
  }
  const fire = fireFor(rule, state, observation, now, { changePpm: null, newMatches: null });
  return done(
    {
      ...state,
      phase: 'fired',
      previous: observation,
      lastFiredAt: now,
      cooldownUntil: cooldownEnd(rule, now),
      metWithoutCrossing: false,
    },
    'crossed',
    fire
  );
}

function evaluatePercentChange(
  rule: AlertRule,
  state: AlertState,
  observation: AlertObservation,
  now: string
): Evaluation {
  const done = (next: AlertState, outcome: EvaluationOutcome, fire: AlertFire | null = null) => ({
    state: next,
    fire,
    outcome,
    ineligible: null,
  });
  if (!state.baseline) {
    return done(
      { ...state, phase: 'armed', baseline: observation, previous: observation },
      'baseline_recorded'
    );
  }
  if (!movedEnough(rule, state.baseline.value, observation.value)) {
    return done({ ...state, phase: 'armed', previous: observation }, 'watching');
  }
  if (coolingDown(state, now)) return done({ ...state, phase: 'pending' }, 'held_for_cooldown');
  const fire = fireFor(rule, state, observation, now, {
    changePpm: changePpm(state.baseline.value, observation.value),
    newMatches: null,
  });
  // The next move is measured from the price that fired.
  return done(
    {
      ...state,
      phase: 'armed',
      baseline: observation,
      previous: observation,
      lastFiredAt: now,
      cooldownUntil: cooldownEnd(rule, now),
    },
    'crossed',
    fire
  );
}

function evaluateSavedSearch(
  rule: AlertRule,
  state: AlertState,
  observation: AlertObservation,
  now: string
): Evaluation {
  const done = (next: AlertState, outcome: EvaluationOutcome, fire: AlertFire | null = null) => ({
    state: next,
    fire,
    outcome,
    ineligible: null,
  });
  const members = observation.members ?? [];
  if (state.known == null) {
    return done(
      { ...state, phase: 'armed', known: members, previous: observation },
      'baseline_recorded'
    );
  }
  const known = new Set(state.known);
  const entered = members.filter((id) => !known.has(id));
  if (entered.length === 0) {
    return done({ ...state, phase: 'armed', known: members, previous: observation }, 'watching');
  }
  // Held matches stay unknown, so they are all in the one event that follows.
  if (coolingDown(state, now)) return done({ ...state, phase: 'pending' }, 'held_for_cooldown');
  const fire = fireFor(rule, state, observation, now, { changePpm: null, newMatches: entered });
  return done(
    {
      ...state,
      phase: 'armed',
      known: members,
      previous: observation,
      lastFiredAt: now,
      cooldownUntil: cooldownEnd(rule, now),
    },
    'crossed',
    fire
  );
}

export function evaluateAlert(
  rule: AlertRule,
  previousState: AlertState | null,
  reading: AlertReading,
  now: string
): Evaluation {
  let state = previousState ?? initialState(rule);
  if (state.version !== rule.version) state = rebase(rule, state);

  if (!ruleIsComplete(rule)) {
    return {
      state,
      fire: null,
      outcome: 'no_eligible_observation',
      ineligible: { reason: 'incomplete_rule', detail: null },
    };
  }
  if (reading.status !== 'eligible') {
    return {
      state,
      fire: null,
      outcome: 'no_eligible_observation',
      ineligible: { reason: reading.reason, detail: reading.detail },
    };
  }
  const { observation } = reading;
  // The same reading again is a refresh, not news. A held crossing is the one
  // exception: it is delivered when its cooldown ends even if nothing moved.
  if (state.phase !== 'pending' && state.previous && state.previous.key === observation.key) {
    return { state, fire: null, outcome: 'nothing_new', ineligible: null };
  }
  if (rule.kind === 'percent_change') return evaluatePercentChange(rule, state, observation, now);
  if (rule.kind === 'saved_search') return evaluateSavedSearch(rule, state, observation, now);
  return evaluateThreshold(rule, state, observation, now);
}
