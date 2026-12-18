import { journal } from '@tcgtracker/shared';
import { getDb } from '../../../db/database';
import { addDays } from '../../../research/labels/policy';
import * as frozenStore from '../frozenStore';
import {
  CAPTAIN,
  CAPTAIN_PARALLEL,
  DAY,
  FOX_PRINT,
  exec,
  seedReplayFixture,
} from '../replayFixture';
import { outcomeForDay, outcomeForRecord, replayAsOf } from '../service';

/**
 * Review cases for the replay engine: One Piece rows and frozen records filed
 * after the day never reach its reconstruction, and an outcome a caller did
 * not ask for, or that is not mature, never carries a figure. In-memory
 * SQLite, injected clock, invented cards and prices.
 */

let now = '2026-09-01T12:00:00.000Z';
const clock = { now: () => new Date(now) };

const OP_PRINT: journal.PrintRef = { game: 'onepiece', cardId: CAPTAIN, finish: null };

describe('replay engine (review)', () => {
  const db = getDb();

  beforeAll(async () => {
    await seedReplayFixture(db);
  }, 60_000);

  beforeEach(() => {
    now = '2026-09-01T12:00:00.000Z';
  });

  it('keeps a One Piece day unchanged by later rows, a later parallel and later frozen records', async () => {
    const before = await replayAsOf(OP_PRINT, DAY, 30, clock);
    const hidden = await outcomeForDay(OP_PRINT, DAY, 30, false, clock);
    expect(before!.reconstruction.view.quote.amountCents).toBe(2_000);

    // A spike on the print, a crash on its parallel and a future-only parallel, all after the
    // day; rows already filed after the day are overwritten.
    await exec(db, 'BEGIN');
    for (let offset = 1; offset <= 45; offset++) {
      const date = addDays(DAY, offset);
      for (const [catalogId, dollars] of [
        [CAPTAIN, 900 + offset],
        [CAPTAIN_PARALLEL, 0.5],
        ['TS-01::TS01-120_p9::Harbor Captain (Late Parallel)', 20],
      ] as const) {
        await exec(
          db,
          `INSERT OR REPLACE INTO onepiece_price_history (catalogId, date, marketPrice, inventoryPrice, source)
           VALUES (?, ?, ?, ?, 'optcg')`,
          [catalogId, date, dollars, dollars]
        );
      }
    }
    await exec(db, 'COMMIT');
    // Something the app said a week after the day.
    now = `${addDays(DAY, 7)}T15:00:00.000Z`;
    const later = await frozenStore.freezeRecord({ source: 'research', print: OP_PRINT }, clock);
    expect(later!.asOfDay > DAY).toBe(true);
    now = '2026-09-01T12:00:00.000Z';

    const after = await replayAsOf(OP_PRINT, DAY, 30, clock);
    expect(journal.canonicalJson(after!.reconstruction.view)).toBe(
      journal.canonicalJson(before!.reconstruction.view)
    );
    expect(after!.madeAtTheTime).toEqual(before!.madeAtTheTime);
    expect(after!.madeAtTheTime.some((m) => m.kind === 'frozen_record')).toBe(false);
    expect(await outcomeForDay(OP_PRINT, DAY, 30, false, clock)).toEqual(hidden);

    // The later record is listed from its own day on.
    const fromItsDay = await replayAsOf(OP_PRINT, later!.asOfDay, 30, clock);
    expect(
      fromItsDay!.madeAtTheTime.filter((m) => m.kind === 'frozen_record').map((m) => m.id)
    ).toContain(later!.id);
  });

  it('never puts a figure in an outcome that was not asked for or is not mature', async () => {
    now = `${DAY}T15:00:00.000Z`;
    const record = (await frozenStore.freezeRecord(
      { source: 'research', print: FOX_PRINT },
      clock
    ))!;
    const numbersIn = (value: unknown): number[] =>
      typeof value === 'number'
        ? [value]
        : value && typeof value === 'object'
          ? Object.values(value).flatMap(numbersIn)
          : [];

    // Every day from the decision to just before maturity: a state with a date, no money.
    for (const offset of [0, 1, 10, 29, 32]) {
      now = `${addDays(DAY, offset)}T12:00:00.000Z`;
      const revealed = await outcomeForRecord(record.id, true, clock);
      expect(revealed!.status).toBe('immature');
      const { daysUntilMature, ...rest } = revealed as Extract<
        journal.OutcomeView,
        { status: 'immature' }
      >;
      expect(daysUntilMature).toBeGreaterThan(0);
      expect(numbersIn(rest)).toEqual([]);
    }
    // Long after maturity, not asking still shows nothing but the state.
    now = '2026-12-01T12:00:00.000Z';
    const notAsked = await outcomeForRecord(record.id, false, clock);
    expect(notAsked).toEqual({ status: 'hidden', maturesOn: '2026-07-04', mature: true });
    expect((await outcomeForRecord(record.id, true, clock))!.status).toBe('resolved');
  });
});
