/**
 * Forward-test trackers score a prediction only from a matured label on the
 * same feed and finish the forecast was made on.
 */
import { getDb } from '../../../db/database';
import { dbAll, dbRun } from '../../../db/promisified';
import {
  resolveRawEntry,
  scoreForwardPrediction,
  updateActualResults,
} from '../../../services/forwardTestTracker';
import { resolveSlabEntry, updateSlabActualResults } from '../../../services/slabForwardTest';
import {
  addRawCard,
  addRawQuotes,
  addSlabCard,
  addSlabQuotes,
  clearSyntheticData,
  createSyntheticSchema,
  dropSyntheticSchema,
  syntheticPath,
} from '../../timeTravel/syntheticMarket';
import { addDays } from '../policy';

jest.setTimeout(120000);

const T = '2026-03-01';
const ENTRY = 40;

beforeAll(async () => {
  await createSyntheticSchema();
});

beforeEach(async () => {
  await clearSyntheticData();
});

afterAll(async () => {
  await dropSyntheticSchema();
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

/** Daily history that ends at exactly `ENTRY` on the prediction date. */
const historyTo = (end: string, endPrice: number, seed: number) => {
  const quotes = syntheticPath({
    start: addDays(end, -20),
    points: 21,
    startPrice: endPrice,
    seed,
  });
  quotes[quotes.length - 1] = [end, endPrice];
  return quotes;
};

async function addPrediction(
  table: 'card_predictions' | 'slab_predictions',
  id: number,
  cardId: string,
  uid: string | null,
  price: number
): Promise<void> {
  await dbRun(
    `INSERT INTO ${table}
       (id, run_id, card_id, unique_identifier, prediction_date, current_price,
        expected_7d_return, expected_30d_return, expected_90d_return, signal_score)
     VALUES (?, 1, ?, ?, ?, ?, 0.09, 0.2, 0.3, 0.4)`,
    [id, cardId, uid, T, price]
  );
}

const rawResult = async (id: number) =>
  (
    await dbAll<Record<string, number | string | null>>(
      `SELECT * FROM prediction_results WHERE prediction_id = ?`,
      [id]
    )
  )[0];

describe('raw forward tracker', () => {
  it('waits for the window, then scores on the entry feed only', async () => {
    const uid = await addRawCard({ cardId: 'ft-1', cardName: 'Forward One' });
    await addRawQuotes(uid, historyTo(T, ENTRY, 1));
    await addRawQuotes(uid, [[addDays(T, 7), 44]]);
    // Near the 30 day target only another feed quotes, at a very different level.
    await addRawQuotes(uid, [[addDays(T, 30), 80]], 'tcgdex');
    await addPrediction('card_predictions', 1, 'ft-1', uid, ENTRY);

    expect(await updateActualResults({ now: addDays(T, 6) })).toEqual({ updated: 0 });
    expect(await rawResult(1)).toBeUndefined();

    expect(await updateActualResults({ now: addDays(T, 7) })).toEqual({ updated: 1 });
    let row = await rawResult(1);
    expect(row.actual_7d_price).toBe(44);
    expect(row.actual_7d_return).toBeCloseTo(0.1, 10);
    expect(row.direction_correct_7d).toBe(1);
    expect(row.actual_30d_price).toBeNull();
    expect(row.status).toBe('hit');
    expect(row.label_policy_since).toBe(addDays(T, 7));

    await updateActualResults({ now: addDays(T, 40) });
    row = await rawResult(1);
    // The other feed's $80 is not this forecast's outcome.
    expect(row.actual_30d_price).toBeNull();
    expect(row.actual_30d_return).toBeNull();
    expect(row.actual_7d_price).toBe(44);
    expect(row.status).toBe('hit');
    expect(row.label_policy_since).toBe(addDays(T, 7));
  });

  it('never books a history that stops at the forecast as a 0% outcome', async () => {
    const uid = await addRawCard({ cardId: 'ft-2', cardName: 'Forward Two' });
    await addRawQuotes(uid, historyTo(T, ENTRY, 2));
    await addPrediction('card_predictions', 2, 'ft-2', uid, ENTRY);

    await updateActualResults({ now: addDays(T, 120) });
    const row = await rawResult(2);
    expect(row.actual_7d_return).toBeNull();
    expect(row.actual_30d_return).toBeNull();
    expect(row.actual_90d_return).toBeNull();
    expect(row.status).toBe('no_outcome');

    // Long after every window and its retry period closed it is left alone.
    expect(await updateActualResults({ now: addDays(T, 500) })).toEqual({ updated: 0 });
  });

  it('does not guess a printing for an old prediction that stored only a card id', async () => {
    const holo = await addRawCard({ cardId: 'ft-3', cardName: 'Forward Three' });
    const reverse = await addRawCard({
      cardId: 'ft-3',
      cardName: 'Forward Three',
      uniqueIdentifier: 'ft-3:reverse',
    });
    for (const uid of [holo, reverse]) {
      await addRawQuotes(uid, historyTo(T, ENTRY, 3));
      await addRawQuotes(uid, [[addDays(T, 7), 60]]);
    }
    await addPrediction('card_predictions', 3, 'ft-3', null, ENTRY);
    await updateActualResults({ now: addDays(T, 8) });
    expect((await rawResult(3)).actual_7d_return).toBeNull();
  });

  it('reconstructs the entry feed as of the prediction date', async () => {
    const uid = await addRawCard({ cardId: 'ft-4', cardName: 'Forward Four' });
    await addRawQuotes(uid, historyTo(T, ENTRY, 4));
    await addRawQuotes(uid, [[T, 55]], 'tcgdex');
    // A quote that arrives after the forecast does not change what it was made on.
    await addRawQuotes(uid, [[addDays(T, 1), 70]], 'tcgdex');

    expect(await resolveRawEntry(uid, T, 55)).toEqual({ date: T, price: 55, basis: 'raw:tcgdex' });
    expect(await resolveRawEntry(uid, T, ENTRY)).toEqual({
      date: T,
      price: ENTRY,
      basis: 'raw:tcgcsv',
    });
    expect(await resolveRawEntry('nobody:holofoil', T, ENTRY)).toBeNull();
  });
});

describe('slab forward tracker', () => {
  it('reads the outcome from the finish the forecast was made on', async () => {
    await addSlabCard({ cardId: 'fs-1', cardName: 'Slab One', currentPrice: 100 });
    await addSlabQuotes('fs-1', historyTo(T, 100, 5), 'normal');
    await addSlabQuotes('fs-1', historyTo(T, 1000, 6), 'holofoil');
    await addSlabQuotes('fs-1', [[addDays(T, 7), 120]], 'normal');
    await addSlabQuotes('fs-1', [[addDays(T, 7), 500]], 'holofoil');
    await addPrediction('slab_predictions', 1, 'fs-1', null, 100);
    await addPrediction('slab_predictions', 2, 'fs-1', null, 1000);

    expect(await resolveSlabEntry('fs-1', T, 1000)).toEqual({
      date: T,
      price: 1000,
      basis: 'psa10:holofoil:pricecharting',
    });

    expect(await updateSlabActualResults({ now: addDays(T, 7) })).toEqual({ updated: 2 });
    const rows = await dbAll<{
      prediction_id: number;
      actual_7d_price: number;
      actual_7d_return: number;
    }>(
      `SELECT prediction_id, actual_7d_price, actual_7d_return
       FROM slab_prediction_results ORDER BY prediction_id`
    );
    expect(rows.map((r) => r.actual_7d_price)).toEqual([120, 500]);
    expect(rows[0].actual_7d_return).toBeCloseTo(0.2, 10);
    expect(rows[1].actual_7d_return).toBeCloseTo(-0.5, 10);
  });

  it('leaves a sparse series unscored instead of reaching for a far quote', async () => {
    await addSlabCard({ cardId: 'fs-2', cardName: 'Slab Two', currentPrice: 100 });
    await addSlabQuotes('fs-2', historyTo(T, 100, 7));
    // The next print is 12 days after the 7 day target.
    await addSlabQuotes('fs-2', [[addDays(T, 19), 150]]);
    await addPrediction('slab_predictions', 3, 'fs-2', null, 100);

    await updateSlabActualResults({ now: addDays(T, 25) });
    const [row] = await dbAll<{ actual_7d_price: number | null; status: string }>(
      `SELECT actual_7d_price, status FROM slab_prediction_results WHERE prediction_id = 3`
    );
    expect(row.actual_7d_price).toBeNull();
    expect(row.status).toBe('pending');
  });
});

describe('scoreForwardPrediction', () => {
  const prediction = {
    id: 1,
    prediction_date: T,
    current_price: 100,
    expected_7d_return: 0.1,
    expected_30d_return: 0.1,
    expected_90d_return: 0.1,
    expected_180d_return: null,
    expected_365d_return: null,
    actual_7d_price: null,
    actual_30d_price: null,
    actual_90d_price: null,
    actual_180d_price: null,
    actual_365d_price: null,
  };

  it('is pending with no labels and never invents an outcome', () => {
    const score = scoreForwardPrediction(prediction, {});
    expect(score.status).toBe('pending');
    expect(
      Object.values(score.windows).every((w) => w.price === null && w.actualReturn === null)
    ).toBe(true);
  });
});
