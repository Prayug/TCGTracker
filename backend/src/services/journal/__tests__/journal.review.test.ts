import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { journal, pricing } from '@tcgtracker/shared';
import { env } from '../../../config/env';
import { getDb } from '../../../db/database';
import { createJournalRouter } from '../../../routes/journal';
import { createReplayRouter } from '../../../routes/replay';
import * as frozenStore from '../../replay/frozenStore';
import { FOX, FOX_PRINT, exec, seedReplayFixture } from '../../replay/replayFixture';
import { MAX_LISTED_ENTRIES } from '../service';

/**
 * Review cases for the journal: no decision written with hindsight, an honest
 * count when only the newest entries are listed, and a receipt that carries
 * nothing of the account even when the entry does. In-memory SQLite, injected
 * clock, invented accounts and cards.
 */

const DECISION_INSTANT = '2026-06-01T15:00:00.000Z';
const TWO_MONTHS_ON = '2026-08-01T20:00:00.000Z';
let now = DECISION_INSTANT;
const clock = { now: () => new Date(now) };

const tokenFor = (id: number, name: string): string =>
  jwt.sign({ id, email: `${name}@example.test`, username: name }, env.jwt.secret, {
    expiresIn: '1h',
  });
const CARA = tokenFor(7, 'caradoc');
const numbersIn = (value: unknown): number[] => {
  if (typeof value === 'number') return [value];
  if (Array.isArray(value)) return value.flatMap(numbersIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
  return [];
};
const DEV = tokenFor(8, 'devorah');

describe('decision journal (review)', () => {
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
  });

  beforeAll(async () => {
    await seedReplayFixture(db);
  }, 60_000);

  beforeEach(() => {
    now = DECISION_INSTANT;
  });

  it('refuses to hang a new decision on a record frozen on an earlier day', async () => {
    const record = (await frozenStore.freezeRecord(
      { source: 'research', print: FOX_PRINT },
      clock
    ))!;
    // The same day the app said it, the record can carry the decision.
    const sameDay = await as(CARA).post({ action: 'watched', frozenRecordId: record.id });
    expect(sameDay.status).toBe(201);
    expect(sameDay.body.entry.decidedOn).toBe(record.asOfDay);

    // Two months on the outcome is visible; writing "passed" against the old call
    // would score a decision made with hindsight.
    now = TWO_MONTHS_ON;
    const late = await as(CARA).post({
      action: 'passed',
      reason: 'Saw it drop',
      frozenRecordId: record.id,
    });
    expect(late.status).toBe(400);
    expect(late.body.error).toMatch(/earlier day/);

    // Recording it now freezes what the app says today instead.
    const fresh = await as(CARA).post({ action: 'passed', cardId: FOX, finish: 'holofoil' });
    expect(fresh.status).toBe(201);
    expect(fresh.body.entry.frozenRecordId).not.toBe(record.id);
    expect(fresh.body.entry.decidedOn).toBe(pricing.marketDayOfInstant(TWO_MONTHS_ON));

    const listed = await as(CARA).get();
    expect(listed.body.entries.map((e: journal.JournalEntry) => e.action).sort()).toEqual([
      'passed',
      'watched',
    ]);
  });

  it('says how many entries exist when only the newest are listed and sorted', async () => {
    const record = (await frozenStore.freezeRecord(
      { source: 'research', print: FOX_PRINT },
      clock
    ))!;
    const extra = 5;
    await exec(db, 'BEGIN');
    for (let i = 0; i < MAX_LISTED_ENTRIES + extra; i++) {
      const second = String(i % 60).padStart(2, '0');
      const minute = String(Math.floor(i / 60)).padStart(2, '0');
      await exec(
        db,
        `INSERT INTO journal_entries
           (user_id, created_at, action, game, card_id, finish, reason, target_cents, paid_cents,
            horizon_days, frozen_record_id, decided_on)
         VALUES (8, ?, 'watched', 'pokemon', ?, 'holofoil', '', NULL, NULL, 30, ?, ?)`,
        [`2026-06-01T15:${minute}:${second}.000Z`, FOX, record.id, record.asOfDay]
      );
    }
    await exec(db, 'COMMIT');

    const plain = await as(DEV).get();
    expect(plain.status).toBe(200);
    expect(plain.body.entries).toHaveLength(MAX_LISTED_ENTRIES);
    expect(plain.body.total).toBe(MAX_LISTED_ENTRIES + extra);

    const sorted = await as(DEV).get('?sort=largest_errors');
    expect(sorted.body.entries).toHaveLength(MAX_LISTED_ENTRIES);
    expect(sorted.body.total).toBe(MAX_LISTED_ENTRIES + extra);

    // Another account's count is its own.
    const caras = await as(CARA).get();
    expect(caras.body.total).toBe(caras.body.entries.length);
  });

  it("keeps the entry's reason, target and price paid out of the frozen record and the receipt", async () => {
    const posted = await as(CARA).post({
      action: 'bought',
      cardId: FOX,
      finish: 'holofoil',
      reason: 'Paid cash at table 14, Wexford show',
      targetCents: 777_777,
      paidCents: 6_543,
    });
    expect(posted.status).toBe(201);
    const entry = posted.body.entry as journal.JournalEntry;

    const record = await request(app).get(`/api/replay/records/${entry.frozenRecordId}`);
    const receipt = await as(CARA).get(`/${entry.id}/receipt`);
    for (const body of [record.body, receipt.body]) {
      const text = JSON.stringify(body);
      expect(text).not.toMatch(/Wexford|table 14|caradoc|example\.test/);
      expect(numbersIn(body)).not.toContain(777_777);
      expect(numbersIn(body)).not.toContain(6_543);
    }
    // Another account cannot read the entry's receipt.
    expect((await as(DEV).get(`/${entry.id}/receipt`)).status).toBe(404);
  });
});
