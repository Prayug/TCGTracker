import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { journal } from '@tcgtracker/shared';
import { env } from '../../../config/env';
import { getDb } from '../../../db/database';
import { createJournalRouter } from '../../../routes/journal';
import { createReplayRouter } from '../../../routes/replay';
import { DAY, FOX, MOTH, all, seedReplayFixture } from '../../replay/replayFixture';
import { deleteEntriesForUser } from '../service';

/**
 * The decision journal over HTTP on in-memory SQLite with an injected clock
 * and two invented accounts.
 */

const DECISION_INSTANT = '2026-06-01T15:00:00.000Z';
const LATER = '2026-09-01T12:00:00.000Z';
let now = DECISION_INSTANT;
const clock = { now: () => new Date(now) };

const tokenFor = (id: number, name: string): string =>
  jwt.sign({ id, email: `${name}@example.test`, username: name }, env.jwt.secret, {
    expiresIn: '1h',
  });
const ADA = tokenFor(1, 'mirelle');
const BEN = tokenFor(2, 'oswin');

const numbersIn = (value: unknown): number[] => {
  if (typeof value === 'number') return [value];
  if (Array.isArray(value)) return value.flatMap(numbersIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
  return [];
};
const keysIn = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.flatMap(keysIn);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => [key, ...keysIn(item)]);
  }
  return [];
};

describe('decision journal', () => {
  const db = getDb();
  const app = express();
  app.use(express.json());
  app.use('/api/replay', createReplayRouter(clock));
  app.use('/api/journal', createJournalRouter(clock));

  const as = (token: string) => ({
    post: (body: unknown) =>
      request(app)
        .post('/api/journal/entries')
        .set('Authorization', `Bearer ${token}`)
        .send(body as object),
    get: (path = '') =>
      request(app).get(`/api/journal/entries${path}`).set('Authorization', `Bearer ${token}`),
    del: (id: number) =>
      request(app).delete(`/api/journal/entries/${id}`).set('Authorization', `Bearer ${token}`),
  });

  let bought: journal.JournalEntry;
  let passed: journal.JournalEntry;
  let passedWolf: journal.JournalEntry;

  beforeAll(async () => {
    await seedReplayFixture(db);
    now = DECISION_INSTANT;
    const first = await as(ADA).post({
      action: 'bought',
      game: 'pokemon',
      cardId: FOX,
      finish: 'holofoil',
      reason: 'Seller came down to my number, quillfeather',
      targetCents: 876_543,
      paidCents: 9_431,
      said: { recommendation: { stance: 'buy', label: 'Fair at this price' } },
    });
    bought = first.body.entry;
    now = '2026-06-01T15:05:00.000Z';
    const second = await as(ADA).post({
      action: 'passed',
      cardId: FOX,
      finish: 'holofoil',
      reason: 'Too rich for a second copy',
      said: { recommendation: { stance: 'pass', label: 'Wait', warnings: ['Price ran up'] } },
    });
    passed = second.body.entry;
    now = '2026-06-01T15:10:00.000Z';
    const third = await as(ADA).post({
      action: 'passed',
      cardId: 'tst1-2',
      reason: 'Did not like the trend',
      said: { recommendation: { stance: 'pass', label: 'Wait', warnings: ['Falling for weeks'] } },
    });
    passedWolf = third.body.entry;
    await as(BEN).post({ action: 'watched', cardId: MOTH, reason: 'Keeping an eye on it' });
  }, 60_000);

  beforeEach(() => {
    now = DECISION_INSTANT;
  });

  it('adds an entry in one step, linked to the frozen record of what the app said', async () => {
    expect(bought).toMatchObject({
      action: 'bought',
      print: { game: 'pokemon', cardId: FOX, finish: 'holofoil' },
      reason: 'Seller came down to my number, quillfeather',
      targetCents: 876_543,
      paidCents: 9_431,
      horizonDays: 30,
      decidedOn: DAY,
      createdAt: DECISION_INSTANT,
    });
    const record = await request(app).get(`/api/replay/records/${bought.frozenRecordId}`);
    expect(record.status).toBe(200);
    expect(record.body.record.source).toBe('journal');
    expect(record.body.record.payload.said.recommendation.stance).toBe('buy');
    // The frozen record carries nothing personal.
    expect(record.body.record.payloadText).not.toMatch(/quillfeather|mirelle|example\.test/);
    expect(numbersIn(record.body.record.payload)).not.toContain(876_543);
    expect(numbersIn(record.body.record.payload)).not.toContain(9_431);

    const reused = await as(ADA).post({
      action: 'graded',
      reason: 'Sent it in',
      frozenRecordId: bought.frozenRecordId,
    });
    expect(reused.status).toBe(201);
    expect(reused.body.entry.frozenRecordId).toBe(bought.frozenRecordId);
    expect(reused.body.entry.print.cardId).toBe(FOX);
    await as(ADA).del(reused.body.entry.id);
  });

  it('rejects bad input and requests without a sign-in', async () => {
    expect((await request(app).get('/api/journal/entries')).status).toBe(401);
    expect(
      (await request(app).post('/api/journal/entries').send({ action: 'bought' })).status
    ).toBe(401);
    expect((await as(ADA).post({ action: 'sold', cardId: FOX })).status).toBe(400);
    expect((await as(ADA).post({ action: 'bought', cardId: FOX, paidCents: 12.5 })).status).toBe(
      400
    );
    expect((await as(ADA).post({ action: 'bought', cardId: FOX, targetCents: -1 })).status).toBe(
      400
    );
    expect((await as(ADA).post({ action: 'bought', cardId: FOX, horizonDays: 45 })).status).toBe(
      400
    );
    expect((await as(ADA).post({ action: 'bought', cardId: 'nope-1' })).status).toBe(400);
    expect((await as(ADA).post({ action: 'bought' })).status).toBe(400);
    expect((await as(ADA).post({ action: 'bought', frozenRecordId: 'frz_nope' })).status).toBe(400);
    expect((await as(ADA).get('?sort=luck')).status).toBe(400);
  });

  it('keeps two accounts apart', async () => {
    const adas = await as(ADA).get();
    const bens = await as(BEN).get();
    expect(adas.body.entries.map((e: journal.JournalEntry) => e.id).sort()).toEqual(
      [bought.id, passed.id, passedWolf.id].sort()
    );
    expect(bens.body.entries).toHaveLength(1);
    expect(bens.body.entries[0].print.cardId).toBe(MOTH);

    expect((await as(BEN).get(`/${bought.id}`)).status).toBe(404);
    expect((await as(BEN).get(`/${bought.id}/receipt`)).status).toBe(404);
    expect((await as(BEN).del(bought.id)).status).toBe(404);
    expect((await as(ADA).get(`/${bought.id}`)).status).toBe(200);
    now = LATER;
    const bensScored = await as(BEN).get('?sort=largest_errors');
    expect(bensScored.body.entries.map((e: journal.JournalEntry) => e.print.cardId)).toEqual([
      MOTH,
    ]);
  });

  it('reads nothing after the decision day unless scores are asked for', async () => {
    now = LATER;
    const plain = await as(ADA).get();
    expect(plain.body.scored).toBe(false);
    expect(plain.body.failureTypes).toEqual([]);
    expect(keysIn(plain.body.entries)).not.toEqual(expect.arrayContaining(['outcome']));
    expect(plain.body.entries.map((e: journal.JournalEntry) => e.id)).toEqual([
      passedWolf.id,
      passed.id,
      bought.id,
    ]);
  });

  it('lists each entry with the printed name and the call from its frozen record', async () => {
    now = LATER;
    const plain = await as(ADA).get();
    const records = plain.body.records as Record<string, Record<string, unknown>>;
    expect(Object.keys(records).sort()).toEqual(
      [bought.frozenRecordId, passed.frozenRecordId, passedWolf.frozenRecordId].sort()
    );
    expect(records[bought.frozenRecordId]).toEqual({
      name: 'Emberfox',
      setName: 'Test Skies',
      number: '1',
      finishLabel: 'Holofoil',
      frozenAt: DECISION_INSTANT,
      stance: 'buy',
      label: 'Fair at this price',
      warnings: [],
      quoteCents: 10_000,
      maxEntryCents: records[bought.frozenRecordId].maxEntryCents,
    });
    expect(records[passed.frozenRecordId]).toMatchObject({
      stance: 'pass',
      label: 'Wait',
      warnings: ['Price ran up'],
    });
    // The summary is market data: nothing I typed or paid, and nothing after the decision day.
    const text = JSON.stringify(records);
    expect(text).not.toMatch(/quillfeather|mirelle|example\.test/i);
    expect(numbersIn(records)).not.toContain(9_431);
    expect(numbersIn(records)).not.toContain(876_543);
    expect(keysIn(records)).not.toEqual(expect.arrayContaining(['outcome', 'path', 'exitCents']));
    const scored = await as(ADA).get('?sort=largest_errors');
    expect(scored.body.records).toEqual(plain.body.records);
  });

  it('scores the advice and my own action separately once the outcome is mature', async () => {
    now = '2026-06-20T12:00:00.000Z';
    const early = await as(ADA).get('?scores=1');
    for (const entry of early.body.entries as journal.ScoredJournalEntry[]) {
      expect(entry.outcome).toEqual({
        status: 'immature',
        maturesOn: '2026-07-04',
        daysUntilMature: 15,
      });
      expect(entry.advice).toEqual({ state: 'not_scored', reason: 'outcome_immature' });
      expect(entry.mine).toEqual({ state: 'not_scored', reason: 'outcome_immature' });
    }

    now = LATER;
    const scored = await as(ADA).get('?scores=1');
    const byId = new Map<number, journal.ScoredJournalEntry>(
      (scored.body.entries as journal.ScoredJournalEntry[]).map((e) => [e.id, e])
    );
    // Buying at the $100.00 quote made $1.80 after costs: the buy call was right.
    expect(byId.get(bought.id)!.advice).toEqual({
      state: 'scored',
      stance: 'buy',
      verdict: 'right',
      errorCents: 0,
      avoidedLossCents: 0,
    });
    // I paid $94.31, not $100.00: $102.80 net of selling costs less $95.31 all-in.
    expect(byId.get(bought.id)!.mine).toEqual({
      state: 'scored',
      verdict: 'right',
      errorCents: 0,
      realizedCents: 10_280 - 9_531,
      followedAdvice: true,
    });
    // The pass call on the same print missed that $1.80, and so did I by following it.
    expect(byId.get(passed.id)!.advice).toEqual({
      state: 'scored',
      stance: 'pass',
      verdict: 'wrong',
      errorCents: 180,
      avoidedLossCents: 0,
    });
    expect(byId.get(passed.id)!.mine).toEqual({
      state: 'scored',
      verdict: 'wrong',
      errorCents: 180,
      realizedCents: 0,
      followedAdvice: true,
    });
    // Passing on the wolf avoided a $22.23 loss.
    expect(byId.get(passedWolf.id)!.advice).toEqual({
      state: 'scored',
      stance: 'pass',
      verdict: 'right',
      errorCents: 0,
      avoidedLossCents: 2_223,
    });
    expect(byId.get(passedWolf.id)!.brokenAssumption).toBe('no_expectation');
  });

  it('sorts by largest errors, most useful warnings and recurring failure types', async () => {
    now = LATER;
    const ids = async (sort: string): Promise<number[]> =>
      ((await as(ADA).get(`?sort=${sort}`)).body.entries as journal.JournalEntry[]).map(
        (e) => e.id
      );
    expect((await ids('largest_errors'))[0]).toBe(passed.id);
    expect((await ids('useful_warnings'))[0]).toBe(passedWolf.id);

    const grouped = await as(ADA).get('?sort=failure_types');
    expect(grouped.body.scored).toBe(true);
    const entries = grouped.body.entries as journal.ScoredJournalEntry[];
    const failures = grouped.body.failureTypes as journal.FailureType[];
    const broken = entries
      .map((e) => e.brokenAssumption)
      .filter((code) => code && code !== 'range_held' && code !== 'no_expectation');
    expect(failures.reduce((sum, f) => sum + f.count, 0)).toBe(broken.length);
    if (failures.length > 0) expect(entries[0].brokenAssumption).toBe(failures[0].code);
    const fox = entries.filter((e) => e.print.cardId === FOX);
    expect(fox).toHaveLength(2);
    for (const entry of fox) expect(entry.brokenAssumption).not.toBeNull();
    // The bought entry paid less than the quote; that is counted apart from the price path.
    const mine = fox.find((e) => e.id === bought.id)!;
    if (mine.outcome.status !== 'resolved') throw new Error('expected a resolved outcome');
    expect(mine.outcome.explanation.contributions[1]).toEqual({ code: 'entry_price', cents: 569 });
  });

  it('exports an anonymized research receipt with no account, cost or collection data', async () => {
    const response = await as(ADA).get(`/${bought.id}/receipt?download=1`);
    expect(response.status).toBe(200);
    expect(response.headers['content-disposition']).toContain('attachment');
    const receipt = response.body.receipt as journal.ResearchReceipt;
    expect(receipt.kind).toBe('research-receipt/1');
    expect(receipt.recordId).toBe(bought.frozenRecordId);
    expect(receipt.print).toEqual({
      game: 'pokemon',
      cardId: FOX,
      finish: 'holofoil',
      name: 'Emberfox',
      setName: 'Test Skies',
      number: '1',
    });
    expect(receipt.quote.amountCents).toBe(10_000);
    expect(receipt.recommendation).toEqual({
      stance: 'buy',
      label: 'Fair at this price',
      warnings: [],
    });
    expect(receipt.evidence.length).toBeGreaterThan(0);

    const text = JSON.stringify(response.body);
    expect(text).not.toMatch(/quillfeather|mirelle|example\.test/i);
    expect(numbersIn(receipt)).not.toContain(9_431);
    expect(numbersIn(receipt)).not.toContain(876_543);
    const keys = keysIn(receipt);
    expect(keys.join(' ')).not.toMatch(
      /user|email|account|paid|target|owned|quantity|collection|vault/i
    );
    expect(keys).not.toContain('reason');
  });

  it('deletes only the entry; the frozen record stays', async () => {
    const extra = await as(ADA).post({ action: 'watched', cardId: FOX, reason: 'For later' });
    const id = extra.body.entry.id as number;
    const recordId = extra.body.entry.frozenRecordId as string;
    expect((await as(ADA).del(id)).status).toBe(204);
    expect((await as(ADA).get(`/${id}`)).status).toBe(404);
    expect((await request(app).get(`/api/replay/records/${recordId}`)).status).toBe(200);

    // Removing an account's journal leaves every other account's entries and all frozen records.
    const frozenBefore = await all<{ n: number }>(
      db,
      `SELECT COUNT(*) AS n FROM replay_frozen_records`
    );
    expect(await deleteEntriesForUser(2)).toBe(1);
    expect((await as(BEN).get()).body.entries).toEqual([]);
    expect((await as(ADA).get()).body.entries).toHaveLength(3);
    expect(await all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM replay_frozen_records`)).toEqual(
      frozenBefore
    );
  });
});
