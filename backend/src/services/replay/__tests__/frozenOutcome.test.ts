import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { journal } from '@tcgtracker/shared';
import { env } from '../../../config/env';
import { getDb } from '../../../db/database';
import { getCardQuote } from '../../../pricing/quoteService';
import { createReplayRouter } from '../../../routes/replay';
import * as frozenStore from '../frozenStore';
import {
  DAY,
  FOX,
  FOX_PRINT,
  FOX_UID,
  MOTH,
  WOLF_UID,
  all,
  exec,
  seedReplayFixture,
} from '../replayFixture';
import { outcomeForDay, outcomeForRecord, replayAsOf } from '../service';

/**
 * Frozen records and outcomes on in-memory SQLite with an injected clock.
 * Cards and prices are invented.
 */

const FREEZE_INSTANT = '2026-06-01T15:00:00.000Z';
const LATER = '2026-09-01T12:00:00.000Z';
let now = FREEZE_INSTANT;
const clock = { now: () => new Date(now) };
const TOKEN = jwt.sign(
  { id: 7, email: 'tester@example.test', username: 'tester' },
  env.jwt.secret,
  {
    expiresIn: '1h',
  }
);

/** Every calendar day written anywhere in a view, leaving out the quote policy's dated version tag. */
const daysIn = (view: journal.AsOfView): string[] =>
  JSON.stringify(view)
    .split(view.quote.policyVersion)
    .join('')
    .match(/\d{4}-\d{2}-\d{2}/g) ?? [];

describe('frozen records and outcomes', () => {
  const db = getDb();
  const app = express();
  app.use(express.json());
  app.use('/api/replay', createReplayRouter(clock));

  beforeAll(async () => {
    await seedReplayFixture(db);
  }, 60_000);

  beforeEach(() => {
    now = FREEZE_INSTANT;
  });

  it('freezes what the app says now: quote with receipt, range, entry, evidence, versions, fingerprints', async () => {
    const record = await frozenStore.freezeRecord(
      {
        source: 'research',
        print: FOX_PRINT,
        said: {
          recommendation: {
            stance: 'pass',
            label: 'Wait for a pullback',
            warnings: ['Thin sales'],
          },
          analysis: { category: 'watch', score: 61 },
        },
      },
      clock,
      'build-abc123'
    );
    expect(record!.id).toMatch(/^frz_[0-9a-f]{32}$/);
    expect(record!.createdAt).toBe(FREEZE_INSTANT);
    expect(record!.asOfDay).toBe(DAY);
    expect(record!.payloadText).toBe(journal.canonicalJson(record!.payload));
    expect(record!.sha256).toBe(journal.recordSha256(record!.payloadText));

    const view = record!.payload.view;
    expect(view.quote.amountCents).toBe(10_000);
    expect(view.quote.receipt.print.name).toBe('Emberfox');
    expect(view.evidence.some((e) => e.role === 'selected' && e.day === DAY)).toBe(true);
    expect(view.forecast.interval).not.toBeNull();
    expect(view.entry.maxEntryCents).not.toBeNull();
    expect(view.versions).toEqual({
      recordSchema: 'frozen-record/1',
      replayEngine: 'replay/1',
      quotePolicy: view.quote.policyVersion,
      labelPolicy: 'forecast-label/1',
      code: 'build-abc123',
    });
    expect(view.dataFingerprint).toMatch(/^[0-9a-f]{24}$/);
    expect(view.gaps.map((g) => g.code)).not.toContain('code_version_not_recorded');
    expect(record!.payload.said).toEqual({
      recommendation: { stance: 'pass', label: 'Wait for a pullback', warnings: ['Thin sales'] },
      analysis: { category: 'watch', score: 61 },
    });

    // It is the same quote the live endpoint resolves at that instant.
    const live = await getCardQuote(
      { game: 'pokemon', cardId: FOX, finish: 'holofoil', purpose: 'market_mark' },
      clock
    );
    expect(view.quote.traceRef).toBe(live!.quote.traceRef);

    // Nothing after the freeze day reached it, although later rows are on file.
    expect(daysIn(view).filter((day) => day > DAY)).toEqual([]);
  });

  it('records that the build did not report a version instead of inventing one', async () => {
    const record = await frozenStore.freezeRecord(
      { source: 'show', print: FOX_PRINT },
      clock,
      null
    );
    expect(record!.payload.view.versions.code).toBeNull();
    expect(record!.payload.view.gaps.map((g) => g.code)).toContain('code_version_not_recorded');
    expect(record!.payload.said).toBeNull();
  });

  it('refuses anything personal in what a screen asks to freeze', async () => {
    await expect(
      frozenStore.freezeRecord(
        { source: 'show', print: FOX_PRINT, said: { analysis: { budgetCents: 30_000 } } },
        clock
      )
    ).rejects.toThrow(/account, cost or collection/);
    const response = await request(app)
      .post('/api/replay/freeze')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ cardId: FOX, finish: 'holofoil', said: { analysis: { deal: { paidCents: 5 } } } });
    expect(response.status).toBe(400);
    const stance = await request(app)
      .post('/api/replay/freeze')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ cardId: FOX, said: { recommendation: { stance: 'moon' } } });
    expect(stance.status).toBe(400);
  });

  it('has no update or delete path, in the module or in the database', async () => {
    const record = (await frozenStore.freezeRecord(
      { source: 'investments', print: FOX_PRINT },
      clock
    ))!;
    expect(
      Object.keys(frozenStore).filter((name) => /update|delete|remove|edit|purge/i.test(name))
    ).toEqual([]);
    await expect(
      exec(db, `UPDATE replay_frozen_records SET payload = '{}' WHERE id = ?`, [record.id])
    ).rejects.toThrow(/append-only/);
    await expect(
      exec(db, `DELETE FROM replay_frozen_records WHERE id = ?`, [record.id])
    ).rejects.toThrow(/append-only/);
    // INSERT OR REPLACE would swap the row without a delete trigger firing; it is skipped instead.
    await exec(
      db,
      `INSERT OR REPLACE INTO replay_frozen_records
         (id, created_at, source, game, card_id, finish, as_of_day, schema_version, payload, payload_sha256)
       VALUES (?, 'x', 'research', 'pokemon', 'x', NULL, 'x', 'x', 'tampered', 'x')`,
      [record.id]
    );
    const rows = await all<{ payload: string }>(
      db,
      `SELECT payload FROM replay_frozen_records WHERE id = ?`,
      [record.id]
    );
    expect(rows).toEqual([{ payload: record.payloadText }]);
    // Freezing the same statement again is the same row.
    const again = await frozenStore.freezeRecord(
      { source: 'investments', print: FOX_PRINT },
      clock
    );
    expect(again!.id).toBe(record.id);
  });

  it('serves freeze, record, receipt, as-of and outcome over HTTP', async () => {
    const frozen = await request(app)
      .post('/api/replay/freeze')
      .set('Authorization', `Bearer ${TOKEN}`)
      .send({ source: 'investments', cardId: FOX, finish: 'holofoil', horizon: 30 });
    expect(frozen.status).toBe(201);
    const id = frozen.body.record.id as string;

    const read = await request(app).get(`/api/replay/records/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.kind).toBe('made_at_the_time');
    expect(read.body.record.payloadText).toBe(frozen.body.record.payloadText);
    expect(read.body.integrity).toEqual({ intact: true, dataRevisedSince: false });

    const receipt = await request(app).get(`/api/replay/records/${id}/receipt?download=1`);
    expect(receipt.status).toBe(200);
    expect(receipt.headers['content-disposition']).toContain(`research-receipt-${id}.json`);
    expect(receipt.body.receipt.kind).toBe('research-receipt/1');

    // Freezing writes a row, so it needs a sign-in; reading a record by its hash does not.
    expect((await request(app).post('/api/replay/freeze').send({ cardId: FOX })).status).toBe(401);
    expect((await request(app).get('/api/replay/records/frz_nope')).status).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/replay/freeze')
          .set('Authorization', `Bearer ${TOKEN}`)
          .send({ cardId: 'nope-1' })
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .post('/api/replay/freeze')
          .set('Authorization', `Bearer ${TOKEN}`)
          .send({ cardId: FOX, horizon: 45 })
      ).status
    ).toBe(400);

    now = LATER;
    const asOf = await request(app).get(
      `/api/replay/as-of?cardId=${FOX}&finish=holofoil&date=${DAY}&horizon=30`
    );
    expect(asOf.status).toBe(200);
    expect(asOf.body.reconstruction.kind).toBe('reconstructed_experiment');
    expect(asOf.body.madeAtTheTime.map((m: { kind: string }) => m.kind)).toContain('frozen_record');
    expect(asOf.body.outcome).toEqual({ status: 'hidden', maturesOn: '2026-07-04', mature: true });
    expect((await request(app).get(`/api/replay/as-of?cardId=${FOX}&date=tomorrow`)).status).toBe(
      400
    );
    expect((await request(app).get(`/api/replay/as-of?cardId=${FOX}&date=2027-01-01`)).status).toBe(
      400
    );
    expect((await request(app).get(`/api/replay/as-of?cardId=${FOX}`)).status).toBe(400);

    const hidden = await request(app).get(
      `/api/replay/outcome?cardId=${FOX}&finish=holofoil&date=${DAY}`
    );
    expect(hidden.body.outcome.status).toBe('hidden');
    const revealed = await request(app).get(`/api/replay/records/${id}/outcome?reveal=1`);
    expect(revealed.body.outcome.status).toBe('resolved');
  });

  describe('outcome', () => {
    it('stays out of the answer until asked for', async () => {
      now = LATER;
      const hidden = await outcomeForDay(FOX_PRINT, DAY, 30, false, clock);
      expect(hidden).toEqual({ status: 'hidden', maturesOn: '2026-07-04', mature: true });
      const replay = await replayAsOf(FOX_PRINT, DAY, 30, clock);
      // No day after the replay day appears anywhere in what was rebuilt.
      expect(daysIn(replay!.reconstruction.view).filter((day) => day > DAY)).toEqual([]);
      expect(Object.keys(replay!.outcome).sort()).toEqual(['mature', 'maturesOn', 'status']);
    });

    it('is a state with a date, never a number, until the label matures', async () => {
      const record = (await frozenStore.freezeRecord(
        { source: 'research', print: FOX_PRINT },
        clock
      ))!;
      now = '2026-06-20T12:00:00.000Z';
      const early = await outcomeForRecord(record.id, true, clock);
      expect(early).toEqual({ status: 'immature', maturesOn: '2026-07-04', daysUntilMature: 15 });
      // The target day has passed and a mark exists, but the window is still open.
      now = '2026-07-04T12:00:00.000Z';
      expect(await outcomeForRecord(record.id, true, clock)).toEqual({
        status: 'immature',
        maturesOn: '2026-07-04',
        daysUntilMature: 1,
      });
      now = '2026-07-05T00:30:00.000Z';
      expect((await outcomeForRecord(record.id, true, clock))!.status).toBe('resolved');
    });

    it('after maturity shows the path, the result after costs, passing, the matched alternative and what broke', async () => {
      const record = (await frozenStore.freezeRecord(
        { source: 'research', print: FOX_PRINT },
        clock
      ))!;
      now = LATER;
      const outcome = await outcomeForRecord(record.id, true, clock);
      if (outcome?.status !== 'resolved')
        throw new Error(`expected resolved, got ${outcome?.status}`);

      expect(outcome.exitDay).toBe('2026-07-01');
      expect(outcome.lagDays).toBe(0);
      expect(outcome.labelPolicy).toBe('forecast-label/1');
      expect(outcome.path[0]).toEqual({ day: DAY, cents: 10_000 });
      expect(outcome.path[outcome.path.length - 1]).toEqual({ day: '2026-07-01', cents: 12_000 });
      expect(outcome.path).toHaveLength(31);

      // Buy at $100.00 plus $1.00 shipping; sell at $120.00 less 13.25% ($15.90), $0.30 and $1.00 postage.
      expect(outcome.result).toEqual({
        entryCents: 10_000,
        exitCents: 12_000,
        cashCostCents: 10_100,
        netProceedsCents: 10_280,
        feesCents: 1_720,
        grossResultCents: 2_000,
        netResultCents: 180,
        netReturnPpm: 17_822,
      });
      expect(outcome.versusPassCents).toBe(180);

      // The wolf was the closest price in the set on the day: $98.00, marked $90.00 thirty days on.
      expect(outcome.alternative.peer!.seriesId).toBe(WOLF_UID);
      expect(outcome.alternative.status).toBe('resolved');
      expect(outcome.alternative.result!.netResultCents).toBe(9_000 - 1_193 - 30 - 100 - 9_900);
      expect(outcome.alternative.versusCents).toBe(180 + 2_223);

      const { explanation } = outcome;
      const interval = record.payload.view.forecast.interval!;
      const expectedNet = journal.resultAfterCosts(
        10_000,
        interval.midCents,
        record.payload.view.entry.costs
      ).netResultCents;
      expect(explanation.expectedNetCents).toBe(expectedNet);
      expect(explanation.gapCents).toBe(180 - expectedNet);
      expect(explanation.contributions.reduce((sum, c) => sum + c.cents, 0)).toBe(
        explanation.gapCents
      );
      expect(explanation.contributions).toEqual([
        { code: 'price_path', cents: 180 - expectedNet },
        { code: 'entry_price', cents: 0 },
      ]);
      const expectedCode =
        12_000 >= interval.lowCents && 12_000 <= interval.highCents
          ? 'range_held'
          : interval.midCents < 10_000
            ? 'price_direction'
            : 'price_beyond_range';
      expect(explanation.broken.code).toBe(expectedCode);

      // A rebuilt view of the same day reaches the same outcome.
      const rebuilt = await outcomeForDay(FOX_PRINT, DAY, 30, true, clock);
      expect(rebuilt).toEqual(outcome);
    });

    it('says an outcome is missing when nothing was quoted afterwards', async () => {
      now = LATER;
      const outcome = await outcomeForDay(
        { game: 'pokemon', cardId: MOTH, finish: null },
        DAY,
        30,
        true,
        clock
      );
      expect(outcome).toEqual({
        status: 'missing',
        maturesOn: '2026-07-04',
        reason: 'no_quote_after_entry',
      });
    });
  });

  it('survives a correction to the underlying prices byte for byte', async () => {
    const record = (await frozenStore.freezeRecord(
      { source: 'research', print: FOX_PRINT },
      clock
    ))!;
    const stored = async (): Promise<{ payload: string; payload_sha256: string; bytes: string }> =>
      (
        await all<{ payload: string; payload_sha256: string; bytes: string }>(
          db,
          `SELECT payload, payload_sha256, hex(payload) AS bytes FROM replay_frozen_records WHERE id = ?`,
          [record.id]
        )
      )[0];
    const before = await stored();
    expect(await frozenStore.checkIntegrity(record)).toEqual({
      intact: true,
      dataRevisedSince: false,
    });

    // The data team corrects the series: every stored price of the print is rewritten.
    await exec(
      db,
      `UPDATE price_history SET price = price * 3, marketPrice = marketPrice * 3 WHERE uniqueIdentifier = ?`,
      [FOX_UID]
    );
    await exec(db, `UPDATE graded_price_history SET price = 5 WHERE cardId = ?`, [FOX]);
    await exec(db, `UPDATE population_history SET psa10 = 1 WHERE cardId = ?`, [FOX]);
    await exec(db, `UPDATE card_mappings SET cardName = 'Renamed' WHERE cardId = ?`, [FOX]);

    const after = await stored();
    expect(after).toEqual(before);
    expect(Buffer.from(after.payload, 'utf8').equals(Buffer.from(record.payloadText, 'utf8'))).toBe(
      true
    );
    const reread = (await frozenStore.getFrozenRecord(record.id))!;
    expect(reread.payloadText).toBe(record.payloadText);
    expect(journal.recordSha256(reread.payloadText)).toBe(record.sha256);
    expect(reread.payload.view.quote.amountCents).toBe(10_000);

    // The record did not move; the check reports that the rows behind it did.
    expect(await frozenStore.checkIntegrity(reread)).toEqual({
      intact: true,
      dataRevisedSince: true,
    });
    // A reconstruction of the same day now reads the corrected rows, and is labelled as rebuilt.
    now = LATER;
    const rebuilt = await replayAsOf(FOX_PRINT, DAY, 30, clock);
    expect(rebuilt!.reconstruction.kind).toBe('reconstructed_experiment');
    expect(rebuilt!.reconstruction.view.quote.amountCents).toBe(30_000);
    expect(
      rebuilt!.madeAtTheTime.some((m) => m.kind === 'frozen_record' && m.id === record.id)
    ).toBe(true);
  });
});
