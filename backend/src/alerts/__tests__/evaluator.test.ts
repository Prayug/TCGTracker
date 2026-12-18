/**
 * The evaluator on its own: a pure function of (rule, previous state, newest
 * reading, clock). Every instant below is a fixed string; nothing reads the
 * system clock.
 */
import {
  evaluateAlert,
  type AlertObservation,
  type AlertReading,
  type AlertRule,
  type AlertState,
  type Evaluation,
} from '../evaluator';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

const rule = (overrides: Partial<AlertRule> = {}): AlertRule => ({
  kind: 'above',
  version: 1,
  thresholdCents: 10_000,
  thresholdPpm: null,
  direction: 'up',
  cooldownMs: DAY,
  rearmBandPpm: 10_000,
  ...overrides,
});

const obs = (
  day: string,
  cents: number,
  extra: Partial<AlertObservation> = {}
): AlertObservation => ({
  key: `obs:${day}:${cents}`,
  value: cents,
  unit: 'cents',
  observedDay: day,
  basis: 'TCGplayer market price, Holofoil, Near Mint, Alert policy',
  traceRef: `trace:${day}`,
  ...extra,
});

const seen = (observation: AlertObservation): AlertReading => ({ status: 'eligible', observation });
const stale = (day: string): AlertReading => ({
  status: 'ineligible',
  reason: 'stale',
  detail: day,
});
const missing: AlertReading = { status: 'ineligible', reason: 'no_observation', detail: null };

/** Runs readings in order and returns every evaluation. */
function play(
  r: AlertRule,
  steps: Array<[string, AlertReading]>,
  start: AlertState | null = null
): Evaluation[] {
  let state = start;
  return steps.map(([at, reading]) => {
    const result = evaluateAlert(r, state, reading, at);
    state = result.state;
    return result;
  });
}

const fires = (results: Evaluation[]) => results.filter((result) => result.fire != null);

describe('alert evaluator', () => {
  it('never fires on a stale or missing reading, and those never count as a side of a crossing', () => {
    const results = play(rule(), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))],
      // The stale row says $150, but it is not an observation.
      ['2026-12-05T20:00:00Z', stale('2026-12-02')],
      ['2026-12-06T20:00:00Z', missing],
      ['2026-12-07T20:00:00Z', seen(obs('2026-12-07', 9_500))],
    ]);
    expect(fires(results)).toHaveLength(0);
    expect(results.map((r) => r.outcome)).toEqual([
      'watching',
      'no_eligible_observation',
      'no_eligible_observation',
      'watching',
    ]);
    expect(results[1].ineligible).toEqual({ reason: 'stale', detail: '2026-12-02' });
    // The stale reading left the previous eligible observation alone.
    expect(results[2].state.previous?.observedDay).toBe('2026-12-01');
  });

  it('does not fire for a rule that is already met when created', () => {
    const results = play(rule(), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 12_000))],
      ['2026-12-02T20:00:00Z', stale('2026-11-20')],
      ['2026-12-03T20:00:00Z', seen(obs('2026-12-03', 12_500))],
    ]);
    expect(fires(results)).toHaveLength(0);
    expect(results[0].outcome).toBe('met_without_crossing');
    expect(results[2].outcome).toBe('waiting_for_recovery');
  });

  it('fires exactly once for one true crossing, however often it is refreshed', () => {
    const crossing = obs('2026-12-02', 12_000);
    const results = play(rule(), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))],
      ['2026-12-02T20:00:00Z', seen(crossing)],
      ['2026-12-02T21:00:00Z', seen(crossing)],
      ['2026-12-02T22:00:00Z', seen(crossing)],
      ['2026-12-03T20:00:00Z', seen(obs('2026-12-03', 12_500))],
    ]);
    expect(fires(results)).toHaveLength(1);
    const fire = results[1].fire!;
    expect(fire.firedAt).toBe('2026-12-02T20:00:00Z');
    expect(fire.previous?.value).toBe(9_000);
    expect(fire.observation.value).toBe(12_000);
    expect(fire.dedupeSuffix).toBe('v1:after:obs:2026-12-01:9000:since:never');
    expect(results.slice(2).map((r) => r.outcome)).toEqual([
      'nothing_new',
      'nothing_new',
      'waiting_for_recovery',
    ]);
  });

  it('rearms only after a recovery past the band, and holds a crossing inside the cooldown', () => {
    const recrossing = obs('2026-12-03', 11_000);
    const results = play(rule({ cooldownMs: 2 * DAY }), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))],
      ['2026-12-02T20:00:00Z', seen(obs('2026-12-02', 12_000))],
      // $99.50 is under $100 but inside the 1% band: still waiting.
      ['2026-12-02T21:00:00Z', seen(obs('2026-12-02b', 9_950))],
      ['2026-12-03T08:00:00Z', seen(obs('2026-12-03a', 9_800))],
      ['2026-12-03T20:00:00Z', seen(recrossing)],
      // The cooldown ends at 2026-12-04T20:00Z; the held crossing still holds.
      ['2026-12-04T20:00:00Z', seen(recrossing)],
      ['2026-12-04T21:00:00Z', seen(recrossing)],
    ]);
    expect(results.map((r) => r.outcome)).toEqual([
      'watching',
      'crossed',
      'waiting_for_recovery',
      'rearmed',
      'held_for_cooldown',
      'crossed',
      'nothing_new',
    ]);
    const second = results[5].fire!;
    // The event names the observation before the crossing, not the refresh that delivered it.
    expect(second.previous?.value).toBe(9_800);
    expect(second.observation.value).toBe(11_000);
    expect(fires(results)).toHaveLength(2);
  });

  it('drops a held crossing that no longer holds when the cooldown ends', () => {
    const results = play(rule({ cooldownMs: 2 * DAY }), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))],
      ['2026-12-02T20:00:00Z', seen(obs('2026-12-02', 12_000))],
      ['2026-12-03T08:00:00Z', seen(obs('2026-12-03a', 9_000))],
      ['2026-12-03T20:00:00Z', seen(obs('2026-12-03b', 11_000))],
      ['2026-12-05T20:00:00Z', seen(obs('2026-12-05', 9_500))],
    ]);
    expect(fires(results)).toHaveLength(1);
    expect(results[4].outcome).toBe('watching');
  });

  it('a threshold edit never fires by itself; a real crossing of the new line fires once', () => {
    const v1 = rule();
    const before = play(v1, [['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))]]);
    // Lowering the line to $80 makes the price already above it: no event for the edit.
    const v2 = rule({ version: 2, thresholdCents: 8_000 });
    const after = play(
      v2,
      [
        ['2026-12-01T21:00:00Z', seen(obs('2026-12-01', 9_000))],
        ['2026-12-02T20:00:00Z', seen(obs('2026-12-02', 9_200))],
        ['2026-12-03T20:00:00Z', seen(obs('2026-12-03', 7_000))],
        ['2026-12-04T20:00:00Z', seen(obs('2026-12-04', 8_500))],
      ],
      before[0].state
    );
    expect(after.map((r) => r.outcome)).toEqual([
      'nothing_new',
      'waiting_for_recovery',
      'rearmed',
      'crossed',
    ]);
    expect(after[0].state.metWithoutCrossing).toBe(true);
    expect(after[3].fire?.ruleVersion).toBe(2);
    expect(after[3].fire?.dedupeSuffix.startsWith('v2:')).toBe(true);

    // Raising the line above the price re-arms it; the next crossing of $200 fires.
    const v3 = rule({ version: 3, thresholdCents: 20_000 });
    const raised = play(
      v3,
      [
        ['2026-12-06T20:00:00Z', seen(obs('2026-12-06', 15_000))],
        ['2026-12-07T20:00:00Z', seen(obs('2026-12-07', 21_000))],
      ],
      after[3].state
    );
    expect(raised.map((r) => r.outcome)).toEqual(['watching', 'crossed']);
  });

  it('after a week without runs, one evaluation gives one event measured from the week-old observation', () => {
    const results = play(rule(), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))],
      ['2026-12-08T20:00:00Z', seen(obs('2026-12-08', 15_000))],
    ]);
    expect(fires(results)).toHaveLength(1);
    expect(results[1].fire?.previous?.observedDay).toBe('2026-12-01');
  });

  it('measures the cooldown in elapsed time, so a daylight-saving change does not move it', () => {
    // US clocks spring forward on 8 March 2026; a 24 h cooldown still ends 24 h later.
    const results = play(rule(), [
      ['2026-03-06T18:00:00Z', seen(obs('2026-03-06', 9_000))],
      ['2026-03-07T18:00:00Z', seen(obs('2026-03-07', 12_000))],
      ['2026-03-07T20:00:00Z', seen(obs('2026-03-07b', 9_000))],
      ['2026-03-08T17:30:00Z', seen(obs('2026-03-08', 11_000))],
      ['2026-03-08T18:00:00Z', seen(obs('2026-03-08', 11_000))],
    ]);
    expect(results.map((r) => r.outcome)).toEqual([
      'watching',
      'crossed',
      'rearmed',
      'held_for_cooldown',
      'crossed',
    ]);
    expect(results[1].state.cooldownUntil).toBe('2026-03-08T18:00:00.000Z');
  });

  it('percent change compares exact integers and measures the next move from the price that fired', () => {
    const r = rule({ kind: 'percent_change', thresholdCents: null, thresholdPpm: 100_000 });
    const results = play(r, [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 10_000))],
      ['2026-12-02T20:00:00Z', seen(obs('2026-12-02', 10_999))],
      ['2026-12-03T20:00:00Z', seen(obs('2026-12-03', 11_000))],
      ['2026-12-05T20:00:00Z', seen(obs('2026-12-05', 12_000))],
    ]);
    expect(results.map((x) => x.outcome)).toEqual([
      'baseline_recorded',
      'watching',
      'crossed',
      'watching',
    ]);
    expect(results[2].fire?.changePpm).toBe(100_000);
    expect(results[2].fire?.baseline?.value).toBe(10_000);
  });

  it('a saved search fires once for the prints that newly match', () => {
    const r = rule({ kind: 'saved_search', thresholdCents: null });
    const search = (day: string, members: string[]): AlertObservation => ({
      ...obs(day, members.length),
      key: `search:${members.join(',')}`,
      unit: 'matches',
      members,
    });
    const results = play(r, [
      ['2026-12-01T20:00:00Z', seen(search('2026-12-01', ['a', 'b']))],
      ['2026-12-02T20:00:00Z', seen(search('2026-12-02', ['a', 'b']))],
      ['2026-12-03T20:00:00Z', seen(search('2026-12-03', ['a', 'b', 'c']))],
      ['2026-12-04T20:00:00Z', seen(search('2026-12-04', ['a', 'b', 'c']))],
    ]);
    expect(fires(results)).toHaveLength(1);
    expect(results[2].fire?.newMatches).toEqual(['c']);
  });

  it('an incomplete rule reports itself and never fires', () => {
    const results = play(rule({ thresholdCents: null }), [
      ['2026-12-01T20:00:00Z', seen(obs('2026-12-01', 9_000))],
      ['2026-12-02T20:00:00Z', seen(obs('2026-12-02', 50_000))],
    ]);
    expect(fires(results)).toHaveLength(0);
    expect(results[1].ineligible?.reason).toBe('incomplete_rule');
  });
});
