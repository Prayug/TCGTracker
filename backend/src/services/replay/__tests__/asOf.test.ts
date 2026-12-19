import { journal } from '@tcgtracker/shared';
import { getDb } from '../../../db/database';
import { addDays } from '../../../research/labels/policy';
import {
  CAPTAIN,
  CAPTAIN_PARALLEL,
  DAY,
  FOX,
  FOX_PRINT,
  FOX_UID,
  HARE_UID,
  MOTH,
  MOTH_UID,
  WOLF_UID,
  exec,
  poisonAfter,
  seedReplayFixture,
} from '../replayFixture';
import { outcomeForDay, replayAsOf } from '../service';

/**
 * As-of reconstruction on in-memory SQLite with an injected clock. Cards and
 * prices are invented.
 */

let now = '2026-09-01T12:00:00.000Z';
const clock = { now: () => new Date(now) };

describe('as-of reconstruction', () => {
  const db = getDb();

  beforeAll(async () => {
    await seedReplayFixture(db);
  }, 60_000);

  beforeEach(() => {
    now = '2026-09-01T12:00:00.000Z';
  });

  it('rebuilds the quote, peers, grade premium, evidence, range, entry and uncertainty from the day', async () => {
    const replay = await replayAsOf(FOX_PRINT, DAY, 30, clock);
    const view = replay!.reconstruction.view;
    expect(replay!.reconstruction.kind).toBe('reconstructed_experiment');
    expect(replay!.reconstruction.computedAt).toBe(now);
    expect(view.quote.status).toBe('resolved');
    expect(view.quote.amountCents).toBe(10_000);
    expect(view.quote.receipt.line.day).toBe(DAY);
    expect(view.forecast.basis).toBe('raw:tcgcsv');
    expect(view.forecast.entryCents).toBe(10_000);
    expect(view.forecast.entryDay).toBe(DAY);
    // Peers: same set, between half and double, closest first. The $300 owl is out of band.
    expect(view.peers.map((p) => [p.seriesId, p.priceCents])).toEqual([
      [WOLF_UID, 9_800],
      [HARE_UID, 8_000],
      [MOTH_UID, 5_000],
    ]);
    expect(view.gradePremium).toEqual({
      grader: 'psa',
      grade: '10',
      slabCents: 40_000,
      slabDay: addDays(DAY, -5),
      rawCents: 10_000,
      premiumCents: 30_000,
      multiplePpm: 4_000_000,
      population: 120,
    });
    expect(view.evidence.filter((e) => e.role === 'selected')).toHaveLength(1);
    expect(view.evidence[0].day).toBe(DAY);
    expect(view.forecast.interval).not.toBeNull();
    expect(view.forecast.resolvedSamples).toBeGreaterThanOrEqual(8);
    const { lowCents, midCents, highCents } = view.forecast.interval!;
    expect(lowCents).toBeLessThanOrEqual(midCents);
    expect(midCents).toBeLessThanOrEqual(highCents);
    expect(view.entry.maxEntryCents).toBe(journal.maxEntryForExit(midCents, view.entry.costs));
    expect(view.entry.stance).toBe(
      10_000 <= view.entry.maxEntryCents! ? 'at_or_below_entry' : 'above_entry'
    );
    expect(view.uncertainty.level).not.toBe('withheld');
    expect(replay!.outcome.status).toBe('hidden');
  });

  it('says which history was never recorded instead of pretending', async () => {
    const replay = await replayAsOf(FOX_PRINT, DAY, 30, clock);
    const codes = replay!.reconstruction.view.gaps.map((g) => g.code);
    // No arrival times on price rows: this is today's account of that day, and it says so.
    expect(replay!.reconstruction.view.uncertainty.knowledge).toBe('retrospective');
    expect(codes).toEqual(
      expect.arrayContaining([
        'first_seen_not_recorded',
        'present_day_catalog_metadata',
        'listing_book_not_recorded',
        'no_prediction_made',
        'code_version_not_recorded',
      ])
    );
    expect(replay!.madeAtTheTime).toEqual([]);

    const moth = await replayAsOf({ game: 'pokemon', cardId: MOTH, finish: null }, DAY, 30, clock);
    const mothView = moth!.reconstruction.view;
    expect(mothView.forecast.interval).toBeNull();
    expect(mothView.forecast.withheldReason).toBe('insufficient_matured_history');
    expect(mothView.entry.stance).toBe('withheld');
    expect(mothView.uncertainty.level).toBe('withheld');
    expect(mothView.gradePremium).toBeNull();
    expect(mothView.gaps.map((g) => g.code)).toEqual(
      expect.arrayContaining([
        'forecast_withheld',
        'grade_premium_not_recorded',
        'population_not_recorded',
      ])
    );
  });

  it('withholds a day with no price and refuses a future day or an unknown card', async () => {
    const early = await replayAsOf(FOX_PRINT, '2024-01-01', 30, clock);
    expect(early!.reconstruction.view.quote.status).toBe('unknown');
    expect(early!.reconstruction.view.quote.amountCents).toBeNull();
    expect(early!.reconstruction.view.gaps.map((g) => g.code)).toContain('no_quote_on_date');
    await expect(replayAsOf(FOX_PRINT, '2026-09-02', 30, clock)).rejects.toThrow(/future/);
    expect(
      await replayAsOf({ game: 'pokemon', cardId: 'nope-1', finish: null }, DAY, 30, clock)
    ).toBeNull();
  });

  it('lists a stored prediction made by the day apart from the reconstruction, with its creation time', async () => {
    await exec(db, `INSERT INTO prediction_runs (created_at, model_version) VALUES (?, '3.2.0')`, [
      `${addDays(DAY, -2)} 03:00:00`,
    ]);
    await exec(
      db,
      `INSERT INTO card_predictions (run_id, card_id, prediction_date, current_price, predicted_30d_low,
           predicted_30d_mid, predicted_30d_high, category, suggested_action, model_version, unique_identifier)
         VALUES ((SELECT MAX(id) FROM prediction_runs), ?, ?, 99.5, 90, 104.25, 131, 'hold', 'wait', '3.2.0', ?)`,
      [FOX, addDays(DAY, -2), FOX_UID]
    );
    const replay = await replayAsOf(FOX_PRINT, DAY, 30, clock);
    expect(replay!.madeAtTheTime).toEqual([
      {
        kind: 'stored_prediction',
        predictionDate: addDays(DAY, -2),
        createdAt: `${addDays(DAY, -2)} 03:00:00`,
        modelVersion: '3.2.0',
        currentCents: 9_950,
        horizonDays: 30,
        lowCents: 9_000,
        midCents: 10_425,
        highCents: 13_100,
        category: 'hold',
        suggestedAction: 'wait',
      },
    ]);
    expect(replay!.reconstruction.view.gaps.map((g) => g.code)).not.toContain('no_prediction_made');
    // The day before the prediction existed, it is not there.
    const before = await replayAsOf(FOX_PRINT, addDays(DAY, -3), 30, clock);
    expect(before!.madeAtTheTime).toEqual([]);
  });

  it('replays a One Piece print by its catalog id, with its parallel as the matched alternative', async () => {
    const print: journal.PrintRef = { game: 'onepiece', cardId: CAPTAIN, finish: null };
    const replay = await replayAsOf(print, DAY, 30, clock);
    const view = replay!.reconstruction.view;
    expect(view.quote.amountCents).toBe(2_000);
    expect(view.forecast.basis).toBe('op:optcg');
    expect(view.forecast.entryCents).toBe(2_000);
    // Ten days of history cannot support a range.
    expect(view.forecast.interval).toBeNull();
    expect(view.peers.map((p) => [p.cardId, p.priceCents])).toEqual([[CAPTAIN_PARALLEL, 2_400]]);

    const outcome = await outcomeForDay(print, DAY, 30, true, clock);
    if (outcome?.status !== 'resolved')
      throw new Error(`expected resolved, got ${outcome?.status}`);
    expect(outcome.result.exitCents).toBe(2_600);
    // $26.00 less 13.25% ($3.45 after rounding), $0.30 and $1.00, against $20.00 plus $1.00 shipping.
    expect(outcome.result.netResultCents).toBe(2_600 - 345 - 30 - 100 - 2_100);
    expect(outcome.alternative.peer!.cardId).toBe(CAPTAIN_PARALLEL);
    expect(outcome.alternative.result!.exitCents).toBe(2_400);
    expect(outcome.explanation.broken.code).toBe('no_expectation');
  });

  it('is unchanged by anything filed after the day (property: poisoned later rows)', async () => {
    const days = [addDays(DAY, -90), addDays(DAY, -31), DAY, addDays(DAY, 12)];
    let seedValue = 1;
    for (const day of days) {
      for (const print of [FOX_PRINT, { ...FOX_PRINT, finish: null }]) {
        const before = await replayAsOf(print, day, 30, clock);
        const hidden = await outcomeForDay(print, day, 30, false, clock);
        for (let round = 0; round < 2; round++) {
          await poisonAfter(db, day, seedValue++);
          const after = await replayAsOf(print, day, 30, clock);
          expect(journal.canonicalJson(after!.reconstruction.view)).toBe(
            journal.canonicalJson(before!.reconstruction.view)
          );
          expect(after!.madeAtTheTime).toEqual(before!.madeAtTheTime);
          expect(await outcomeForDay(print, day, 30, false, clock)).toEqual(hidden);
        }
      }
    }
  }, 120_000);
});
