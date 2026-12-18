import { getDb } from '../../../db/database';
import { dbRun } from '../../../db/promisified';
import { rebuildAllCalibrationModels } from '../../../services/returnCalibration';
import { addDays } from '../../labels/policy';
import {
  FreezeRequest,
  FrozenRun,
  FrozenView,
  compareViews,
  fetchPopulationAsOf,
  freezeRun,
  verifyFrozen,
} from '../harness';
import { Scenario, addCalibrationPeriod, appendFuture, buildScenario } from '../scenario';
import { fingerprint, seededSample } from '../seeded';
import { addRawQuotes, createSyntheticSchema, dropSyntheticSchema } from '../syntheticMarket';

// The engines do real work per card; leave room on a loaded machine.
jest.setTimeout(120000);

let scenario: Scenario;
let rawRequest: FreezeRequest;
let slabRequest: FreezeRequest;
let frozenRaw: FrozenRun;
let frozenSlab: FrozenRun;

beforeAll(async () => {
  await createSyntheticSchema();
  scenario = await buildScenario();
  const now = addDays(scenario.cutoff, 1);
  rawRequest = {
    asset: 'raw',
    cutoff: scenario.cutoff,
    horizonDays: 30,
    sampleSize: 10,
    seed: 11,
    now,
  };
  slabRequest = { asset: 'psa10', cutoff: scenario.cutoff, horizonDays: 30, now };
  frozenRaw = await freezeRun(rawRequest);
  frozenSlab = await freezeRun(slabRequest);
  await appendFuture(scenario);
  await rebuildAllCalibrationModels();
}, 120000);

afterAll(async () => {
  await dropSyntheticSchema();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('freezeRun', () => {
  it('captures universe, features, predictions, ranks, weights, confidence and calibration', () => {
    const { view } = frozenRaw;
    expect(view.universe).toHaveLength(10);
    expect(view.ranks).toHaveLength(10);
    expect(view.sample).toMatchObject({ seed: 11, requested: 10, candidates: 14, drawn: 10 });
    const card = view.cards[view.universe[0]];
    expect(card.statisticalWeight).toBeGreaterThan(0);
    expect(card.confidence).toEqual(expect.any(String));
    expect(view.calibration.basis).toBe('as_of');
    expect(view.calibration.models['30']).toEqual(expect.any(String));
    // No 90 day label had matured by the cutoff, so that horizon stays uncalibrated.
    expect(view.calibration.models['90']).toBeNull();
    expect(view.knowledge).toBe('retrospective');
  });

  it('reads population as of the cutoff', () => {
    for (const card of Object.values(frozenSlab.view.cards)) {
      expect(card.population).toBeGreaterThanOrEqual(510);
      expect(card.population).toBeLessThanOrEqual(580);
    }
  });

  it('has no resolved label while the window is open', () => {
    expect(Object.values(frozenRaw.labels).every((l) => l.status === 'immature')).toBe(true);
  });
});

describe('after the future arrives', () => {
  const later = () => addDays(scenario.cutoff, 200);

  it('the raw view is byte-identical and only labels changed', async () => {
    const { report, rerun } = await verifyFrozen(frozenRaw.view, { ...rawRequest, now: later() });
    expect(report.leaks).toEqual([]);
    expect(report.revisions).toEqual([]);
    expect(report).toMatchObject({ identical: true, comparison: 'as_known' });
    expect(rerun.view.fingerprint).toBe(frozenRaw.view.fingerprint);
    expect(Object.values(rerun.labels).every((l) => l.status === 'resolved')).toBe(true);
  });

  it('the slab view is byte-identical and only labels changed', async () => {
    const { report, rerun } = await verifyFrozen(frozenSlab.view, { ...slabRequest, now: later() });
    expect(report.leaks).toEqual([]);
    expect(report).toMatchObject({ identical: true, comparison: 'as_known' });
    expect(rerun.view.universe).toContain(scenario.crashedSlabCardId);
    expect(rerun.view.universe).not.toContain(scenario.futureOnlySlabCardId);
    expect(rerun.labels[scenario.spikedSlabCardId].realizedReturn).toBeGreaterThan(5);
  });

  it('a future population jump does not reach the cutoff', async () => {
    const cardId = scenario.slabCardIds[0];
    expect(await fetchPopulationAsOf(cardId, scenario.cutoff)).toBe(510);
    expect(await fetchPopulationAsOf(cardId, addDays(scenario.cutoff, 10))).toBe(5100);
    expect(await fetchPopulationAsOf(scenario.futureOnlySlabCardId, scenario.cutoff)).toBeNull();
  });

  it('a sale that arrives late with a pre-cutoff date is reported as a revision, not a leak', async () => {
    const uid = frozenRaw.view.universe[3];
    const price = frozenRaw.view.cards[uid].currentPrice;
    await addRawQuotes(uid, [[addDays(scenario.cutoff, -1), price * 3]], 'tcgdex');

    const { report } = await verifyFrozen(frozenRaw.view, { ...rawRequest, now: later() });
    expect(report.identical).toBe(false);
    expect(report.comparison).toBe('retrospective');
    expect(report.revisedIds).toEqual([uid]);
    expect(report.leaks).toEqual([]);
    expect(report.revisions.length).toBeGreaterThan(0);
    expect(report.revisions.every((d) => d.cause === 'revised_history' && d.id === uid)).toBe(true);

    await dbRun(`DELETE FROM price_history WHERE uniqueIdentifier = ? AND source = 'tcgdex'`, [
      uid,
    ]);
  });

  it('a calibration label backdated before the cutoff is reported as a revision', async () => {
    await addCalibrationPeriod({
      tag: 'tt-backdated',
      firstPredictionDate: addDays(scenario.cutoff, -90),
      count: 60,
      relation: (signal) => -0.3 - signal,
      seed: 9,
    });
    const { report } = await verifyFrozen(frozenRaw.view, { ...rawRequest, now: later() });
    expect(report.comparison).toBe('retrospective');
    expect(report.leaks).toEqual([]);
    expect(report.revisions.some((d) => d.field === 'calibration.models.30')).toBe(true);
    expect(report.revisions.every((d) => d.cause === 'revised_calibration_labels')).toBe(true);
    await dbRun(`DELETE FROM calibration_samples WHERE card_id LIKE 'tt-backdated-%'`);
  });
});

describe('compareViews', () => {
  const clone = (view: FrozenView): FrozenView => JSON.parse(JSON.stringify(view));
  const refingerprint = (view: FrozenView): FrozenView => {
    const { fingerprint: _old, ...body } = view;
    return { ...body, fingerprint: fingerprint(body) };
  };

  it('calls a moved prediction with unchanged inputs a leak', () => {
    const after = clone(frozenRaw.view);
    const id = after.universe[0];
    after.cards[id].predictedReturn += 0.05;
    const report = compareViews(frozenRaw.view, refingerprint(after));
    expect(report.identical).toBe(false);
    expect(report.comparison).toBe('as_known');
    expect(report.leaks).toEqual([
      expect.objectContaining({ cause: 'leak', id, field: 'predictedReturn' }),
    ]);
  });

  it('calls a card that joins the universe with unchanged inputs a leak', () => {
    const after = clone(frozenSlab.view);
    after.universe.push('zz-new');
    after.cards['zz-new'] = { ...after.cards[after.universe[0]], id: 'zz-new', cardId: 'zz-new' };
    after.ranks.unshift('zz-new');
    const report = compareViews(frozenSlab.view, refingerprint(after));
    expect(report.leaks).toEqual([
      expect.objectContaining({ cause: 'leak', id: 'zz-new', field: 'universe' }),
    ]);
  });

  it('calls a reordered ranking a leak', () => {
    const after = clone(frozenSlab.view);
    after.ranks.reverse();
    const report = compareViews(frozenSlab.view, refingerprint(after));
    expect(report.leaks).toEqual([expect.objectContaining({ field: 'ranks', id: null })]);
  });

  it('calls a changed calibration model with unchanged labels a leak', () => {
    const after = clone(frozenRaw.view);
    after.calibration.models['30'] = 'different';
    const report = compareViews(frozenRaw.view, refingerprint(after));
    expect(report.leaks).toEqual([
      expect.objectContaining({ cause: 'leak', field: 'calibration.models.30' }),
    ]);
  });

  it('attributes a change to present-day metadata when only that moved', () => {
    const after = clone(frozenSlab.view);
    const id = after.universe[0];
    after.inputs[id].metadata = 'renamed';
    after.cards[id].category = 'changed';
    const report = compareViews(frozenSlab.view, refingerprint(after));
    expect(report.leaks).toEqual([]);
    expect(report.revisions).toEqual([
      expect.objectContaining({ cause: 'present_day_metadata', id, field: 'category' }),
    ]);
    expect(report.comparison).toBe('retrospective');
  });
});

describe('seeded sampling', () => {
  const ids = Array.from({ length: 200 }, (_, i) => `card-${i}`);

  it('is deterministic and independent of input order', () => {
    const a = seededSample(ids, 20, 7);
    expect(seededSample([...ids].reverse(), 20, 7)).toEqual(a);
    expect(seededSample(ids, 20, 7)).toEqual(a);
    expect(seededSample(ids, 20, 8)).not.toEqual(a);
    expect(new Set(a).size).toBe(20);
  });

  it('displaces at most one pick when an unrelated id joins the pool', () => {
    const a = seededSample(ids, 20, 7);
    const b = seededSample([...ids, 'newcomer'], 20, 7);
    expect(b.filter((id) => !a.includes(id)).length).toBeLessThanOrEqual(1);
  });

  it('fingerprints content, not key order', () => {
    expect(fingerprint({ a: 1, b: [1, 2] })).toBe(fingerprint({ b: [1, 2], a: 1 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});
