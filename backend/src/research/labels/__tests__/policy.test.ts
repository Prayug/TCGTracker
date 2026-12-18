import {
  DEFAULT_LABEL_POLICY,
  LABEL_POLICY_VERSION,
  LabelObservation,
  LabelPolicy,
  addDays,
  daysBetween,
  isLabelMature,
  labelWindow,
  latestMatureAsOf,
  minElapsedDaysForHorizon,
  resolveLabel,
  summarizeLabels,
  toleranceDaysForHorizon,
} from '../policy';

const T = '2026-03-01';
const BASIS = 'raw:tcgcsv';
const FAR_FUTURE = '2027-12-31';

const quote = (date: string, price: number, extra: Partial<LabelObservation> = {}) => ({
  date,
  price,
  basis: BASIS,
  ...extra,
});

describe('label window', () => {
  it('scales tolerance with the horizon and clamps it', () => {
    expect(toleranceDaysForHorizon(7)).toBe(1);
    expect(toleranceDaysForHorizon(30)).toBe(3);
    expect(toleranceDaysForHorizon(90)).toBe(9);
    expect(toleranceDaysForHorizon(180)).toBe(14);
    expect(toleranceDaysForHorizon(365)).toBe(14);
  });

  it('requires most of the horizon to have elapsed', () => {
    expect(minElapsedDaysForHorizon(7)).toBe(6);
    expect(minElapsedDaysForHorizon(90)).toBe(68);
  });

  it('describes the window around the target', () => {
    expect(labelWindow(T, 90)).toEqual({
      targetDate: '2026-05-30',
      toleranceDays: 9,
      minElapsedDays: 68,
      windowStart: '2026-05-21',
      windowEnd: '2026-06-08',
      maturesOn: '2026-06-08',
    });
  });

  it('lets a minimum elapsed time tighten a generous tolerance', () => {
    const loose: LabelPolicy = {
      ...DEFAULT_LABEL_POLICY,
      toleranceFraction: 0.9,
      maxToleranceDays: 400,
    };
    const w = labelWindow(T, 90, loose);
    expect(w.toleranceDays).toBe(81);
    expect(w.windowStart).toBe(addDays(T, 68));
  });

  it('rejects malformed input instead of guessing', () => {
    expect(() => labelWindow('March 1', 90)).toThrow(/Invalid calendar date/);
    expect(() => labelWindow(T, 0)).toThrow(/positive whole number/);
    expect(() => labelWindow(T, 7.5)).toThrow(/positive whole number/);
  });
});

describe('resolveLabel', () => {
  it('T only: a start-only history is missing, never a 0% outcome', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20)],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('missing');
    expect(label.reason).toBe('no_quote_after_entry');
    expect(label.realizedReturn).toBeNull();
    expect(label.entryPrice).toBe(20);
  });

  it('T+1 with a 90 day horizon is outside tolerance', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20), quote(addDays(T, 1), 20.5)],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('missing');
    expect(label.reason).toBe('outside_tolerance');
    expect(label.realizedReturn).toBeNull();
  });

  it('resolves on the exact target with zero lag', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20), quote(addDays(T, 90), 25)],
      now: FAR_FUTURE,
    });
    expect(label).toMatchObject({
      status: 'resolved',
      reason: 'in_window',
      policyVersion: LABEL_POLICY_VERSION,
      targetDate: '2026-05-30',
      exitDate: '2026-05-30',
      exitPrice: 25,
      realizedReturn: 0.25,
      realizedLagDays: 0,
      realizedDays: 90,
      entryAgeDays: 0,
      basis: BASIS,
      unchangedSinceEntry: false,
    });
  });

  it.each([
    ['just inside, early', -9, 'resolved'],
    ['just outside, early', -10, 'missing'],
    ['just inside, late', 9, 'resolved'],
    ['just outside, late', 10, 'missing'],
  ])('%s (target %i days)', (_name, offset, status) => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20), quote(addDays(T, 90 + offset), 30)],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe(status);
    if (status === 'resolved') {
      expect(label.realizedLagDays).toBe(offset);
      expect(label.realizedDays).toBe(90 + offset);
      expect(label.realizedReturn).toBe(0.5);
    } else {
      expect(label.reason).toBe('outside_tolerance');
      expect(label.realizedReturn).toBeNull();
    }
  });

  it('an old copied price at the target is a stale copy, not an outcome', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [
        quote(T, 20),
        // Row filed on the target date, but it repeats the print from T.
        quote(addDays(T, 90), 20, { observedOn: T }),
      ],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('missing');
    expect(label.reason).toBe('stale_copy');
    expect(label.realizedReturn).toBeNull();
  });

  it('accepts a copy whose original print is itself inside the window', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20), quote(addDays(T, 90), 22, { observedOn: addDays(T, 85) })],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('resolved');
    expect(label.realizedReturn).toBe(0.1);
  });

  it('reports a flat mark as unchanged, and can be told to treat it as stale', () => {
    const observations = [quote(T, 20), quote(addDays(T, 45), 20), quote(addDays(T, 90), 20)];
    const lenient = resolveLabel({ asOf: T, horizonDays: 90, observations, now: FAR_FUTURE });
    expect(lenient.status).toBe('resolved');
    expect(lenient.realizedReturn).toBe(0);
    expect(lenient.unchangedSinceEntry).toBe(true);

    const strict = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations,
      now: FAR_FUTURE,
      policy: { ...DEFAULT_LABEL_POLICY, unchangedSinceEntryIsStale: true },
    });
    expect(strict.status).toBe('missing');
    expect(strict.reason).toBe('stale_copy');
  });

  it('never crosses price bases', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 30,
      observations: [
        quote(T, 20, { basis: 'raw:pricecharting_sold' }),
        quote(addDays(T, 30), 35, { basis: 'raw:tcgcsv' }),
      ],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('missing');
    expect(label.reason).toBe('basis_mismatch');
    expect(label.basis).toBe('raw:pricecharting_sold');
  });

  it('uses the entry the forecast was made on and checks how old it was', () => {
    const fresh = resolveLabel({
      asOf: T,
      horizonDays: 30,
      entry: { date: addDays(T, -3), price: 10, basis: BASIS },
      observations: [quote(addDays(T, 30), 12)],
      now: FAR_FUTURE,
    });
    expect(fresh.status).toBe('resolved');
    expect(fresh.entryAgeDays).toBe(3);
    expect(fresh.realizedDays).toBe(33);
    expect(fresh.realizedReturn).toBe(0.2);

    const stale = resolveLabel({
      asOf: T,
      horizonDays: 30,
      entry: { date: addDays(T, -4), price: 10, basis: BASIS },
      observations: [quote(addDays(T, 30), 12)],
      now: FAR_FUTURE,
    });
    expect(stale.status).toBe('missing');
    expect(stale.reason).toBe('stale_entry');
  });

  it('prefers the newest quote at or before the target over a later one', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 30,
      observations: [
        quote(T, 10),
        quote(addDays(T, 27), 11),
        quote(addDays(T, 29), 12),
        quote(addDays(T, 31), 13),
      ],
      now: FAR_FUTURE,
    });
    expect(label.exitDate).toBe(addDays(T, 29));
    expect(label.realizedReturn).toBe(0.2);
  });

  it('computes returns on whole cents', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 7,
      observations: [quote(T, 0.1), quote(addDays(T, 7), 0.3)],
      now: FAR_FUTURE,
    });
    expect(label.realizedReturn).toBe(2);
  });

  it('ignores non-positive and non-finite prices', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 7,
      observations: [quote(T, 10), quote(addDays(T, 7), 0), quote(addDays(T, 8), Number.NaN)],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('missing');
    expect(label.reason).toBe('no_quote_after_entry');
  });

  it('has no entry when nothing was quoted at or before the decision date', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 7,
      observations: [quote(addDays(T, 7), 12)],
      now: FAR_FUTURE,
    });
    expect(label.status).toBe('missing');
    expect(label.reason).toBe('no_entry');
    expect(label.entryPrice).toBeNull();
  });
});

describe('maturity', () => {
  const observations = [quote(T, 20), quote(addDays(T, 88), 24), quote(addDays(T, 90), 26)];

  it('stays immature until the target date has passed, then never changes', () => {
    const before = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations,
      now: addDays(T, 89),
    });
    expect(before.status).toBe('immature');
    expect(before.reason).toBe('window_open');
    expect(before.realizedReturn).toBeNull();

    const onTarget = resolveLabel({ asOf: T, horizonDays: 90, observations, now: addDays(T, 90) });
    const later = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [...observations, quote(addDays(T, 91), 99), quote(addDays(T, 400), 500)],
      now: FAR_FUTURE,
    });
    expect(onTarget.status).toBe('resolved');
    expect(onTarget.realizedReturn).toBe(0.3);
    expect(later.exitDate).toBe(onTarget.exitDate);
    expect(later.realizedReturn).toBe(onTarget.realizedReturn);
  });

  it('waits for the window to close before calling a label missing', () => {
    const open = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20)],
      now: addDays(T, 98),
    });
    expect(open.status).toBe('immature');
    const closed = resolveLabel({
      asOf: T,
      horizonDays: 90,
      observations: [quote(T, 20)],
      now: addDays(T, 99),
    });
    expect(closed.status).toBe('missing');
    expect(closed.maturesOn).toBe(addDays(T, 99));
  });

  it('cannot see quotes dated or first seen after the evaluation clock', () => {
    const hidden = resolveLabel({
      asOf: T,
      horizonDays: 7,
      observations: [quote(T, 10), quote(addDays(T, 7), 12)],
      now: addDays(T, 6),
    });
    expect(hidden.status).toBe('immature');

    const lateArrival = resolveLabel({
      asOf: T,
      horizonDays: 7,
      observations: [
        quote(T, 10, { firstSeenAt: T }),
        quote(addDays(T, 7), 12, { firstSeenAt: addDays(T, 40) }),
      ],
      now: addDays(T, 20),
    });
    expect(lateArrival.status).toBe('missing');
    expect(lateArrival.knowledge).toBe('as_known');
  });

  it('marks labels built from rows without a first-seen time as retrospective', () => {
    const label = resolveLabel({
      asOf: T,
      horizonDays: 7,
      observations: [quote(T, 10), quote(addDays(T, 7), 12)],
      now: FAR_FUTURE,
    });
    expect(label.knowledge).toBe('retrospective');
  });

  it('exposes the maturity rule for training cutoffs', () => {
    expect(isLabelMature(T, 90, addDays(T, 98))).toBe(false);
    expect(isLabelMature(T, 90, addDays(T, 99))).toBe(true);
    expect(latestMatureAsOf('2026-06-08', 90)).toBe(T);
    expect(daysBetween(T, '2026-06-08')).toBe(99);
  });
});

describe('a label as the clock moves on', () => {
  // Seeded histories with gaps, copies and a second feed; the clock walks day
  // by day over a fixed history, the way the forward trackers see it.
  let state = 5;
  const next = () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
  const histories = Array.from({ length: 60 }, () => {
    const out: LabelObservation[] = [quote(T, 20)];
    let price = 20;
    for (let d = 1; d <= 130; d++) {
      if (next() < 0.75) continue;
      price = Math.max(0.5, price * (1 + (next() - 0.5) * 0.2));
      const copy = next() < 0.1 ? { observedOn: addDays(T, Math.max(0, d - 20)) } : {};
      out.push(quote(addDays(T, d), Math.round(price * 100) / 100, copy));
      if (next() < 0.1) out.push({ date: addDays(T, d), price: price * 3, basis: 'psa10:other' });
    }
    return out;
  });

  it.each([7, 30, 90])('%i days: resolves or goes missing once, then never changes', (horizon) => {
    const window = labelWindow(T, horizon);
    let settled = 0;
    for (const observations of histories) {
      let final: ReturnType<typeof resolveLabel> | null = null;
      for (let d = 0; d <= horizon + 40; d++) {
        const now = addDays(T, d);
        const label = resolveLabel({ asOf: T, horizonDays: horizon, observations, now });
        if (final) {
          // Status, dates and return are final. Only the diagnosis of a missing
          // label may sharpen once quotes after the window come into view.
          const { reason, ...rest } = label;
          const { reason: firstReason, ...firstRest } = final;
          expect(rest).toEqual(firstRest);
          if (reason !== firstReason) {
            expect(label.status).toBe('missing');
            expect(['no_quote_after_entry', 'basis_mismatch']).toContain(firstReason);
            expect(['outside_tolerance', 'basis_mismatch']).toContain(reason);
          }
          continue;
        }
        if (label.status === 'immature') continue;
        // Nothing settles before the target date, and nothing is missing while the window is open.
        expect(now >= window.targetDate).toBe(true);
        if (label.status === 'missing') expect(now >= window.maturesOn).toBe(true);
        if (label.status === 'resolved') {
          expect(label.exitDate! >= window.windowStart && label.exitDate! <= window.windowEnd).toBe(
            true
          );
          expect(label.basis).toBe(BASIS);
        }
        final = label;
        settled++;
      }
      expect(final).not.toBeNull();
    }
    expect(settled).toBe(histories.length);
  });
});

describe('summarizeLabels', () => {
  it('counts statuses and reasons without turning unknowns into zeros', () => {
    const resolved = resolveLabel({
      asOf: T,
      horizonDays: 30,
      observations: [quote(T, 10), quote(addDays(T, 32), 11)],
      now: FAR_FUTURE,
    });
    const missing = resolveLabel({
      asOf: T,
      horizonDays: 30,
      observations: [quote(T, 10)],
      now: FAR_FUTURE,
    });
    const immature = resolveLabel({
      asOf: T,
      horizonDays: 30,
      observations: [quote(T, 10)],
      now: addDays(T, 5),
    });
    expect(summarizeLabels([resolved, missing, immature])).toEqual({
      policyVersion: LABEL_POLICY_VERSION,
      total: 3,
      resolved: 1,
      immature: 1,
      missing: 1,
      resolvedShareOfMature: 0.5,
      byReason: { in_window: 1, no_quote_after_entry: 1, window_open: 1 },
      retrospective: 3,
      unchangedSinceEntry: 0,
      meanAbsLagDays: 2,
      maxAbsLagDays: 2,
    });
    expect(summarizeLabels([]).resolvedShareOfMature).toBeNull();
    expect(summarizeLabels([]).meanAbsLagDays).toBeNull();
  });
});
