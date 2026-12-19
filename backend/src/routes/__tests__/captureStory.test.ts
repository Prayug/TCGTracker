/**
 * The capture story end to end through the real routers: a phone sends the
 * front, its back upload breaks and is resent, the desktop collects both,
 * grades with an operation id, asks again after a dropped response without a
 * second grading, disputes a false detection, and the copy is stored once.
 */
import express from 'express';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import os from 'os';
import path from 'path';
import request from 'supertest';
import sqlite3 from 'sqlite3';
import { CREATE_GRADING_RESULTS_SQL } from '../../db/gradingSchema';
import { gradingMigrations } from '../../db/migrationModules/grading';
import { createCaptureSessionStore } from '../../services/captureSessionStore';
import { OperationLedger } from '../../services/vision/operationLedger';
import { FakeVisionServer, startFakeVisionServer } from '../../test/fakeVisionServer';
import { JPEG_BACK_B64, JPEG_FRONT_B64 } from '../../test/fixtures/visionImages';
import { createCaptureSessionsRouter } from '../captureSessions';
import { createGradingRouter, OperationPayload } from '../grading';

const FRONT = `data:image/jpeg;base64,${JPEG_FRONT_B64}`;
const BACK = `data:image/jpeg;base64,${JPEG_BACK_B64}`;
const PHONE = 'phone-aaaaaaaaaaaaaaaa';
const OP = '00000000-0000-4000-8000-000000000101';

const all = <T>(db: sqlite3.Database, sql: string): Promise<T[]> =>
  new Promise((resolve, reject) =>
    db.all(sql, [], (e, rows) => (e ? reject(e) : resolve(rows as T[])))
  );
const exec = (db: sqlite3.Database, sql: string): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, [], (e) => (e ? reject(e) : resolve())));

describe('phone to one stored estimate', () => {
  let fake: FakeVisionServer;
  let db: sqlite3.Database;
  let captureDir: string;
  let now: number;
  let ids: number;

  beforeAll(async () => {
    fake = await startFakeVisionServer();
    captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-story-'));
  });
  afterAll(async () => {
    await fake.close();
    fs.rmSync(captureDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    fake.reset();
    now = Date.UTC(2026, 11, 18, 18, 0, 0);
    ids = 0;
    db = new sqlite3.Database(':memory:');
    await exec(db, CREATE_GRADING_RESULTS_SQL);
    await exec(
      db,
      `CREATE TABLE grading_feedback (id TEXT PRIMARY KEY, user_id TEXT, grading_id TEXT, card_id TEXT,
         card_name TEXT, finish_type TEXT, predicted_defect TEXT NOT NULL, predicted_category TEXT,
         model_confidence REAL, user_verdict TEXT NOT NULL, user_reason TEXT, location TEXT,
         created_at TEXT NOT NULL DEFAULT (datetime('now')))`
    );
    for (const migration of gradingMigrations) await migration.up(db);
  });
  afterEach(() => new Promise<void>((resolve) => db.close(() => resolve())));

  function app() {
    const store = createCaptureSessionStore({ dir: captureDir, now: () => now });
    const next = express();
    next.use(express.json({ limit: '20mb' }));
    next.use(
      '/api/capture-sessions',
      createCaptureSessionsRouter(() => store)
    );
    next.use(
      '/api/grading',
      createGradingRouter({
        db: () => db,
        visionConfig: () => ({ baseUrl: fake.url, address: 'configured' }),
        now: () => now,
        newId: () => `id${String((ids += 1)).padStart(6, '0')}`,
        captureStore: () => store,
        ledger: new OperationLedger<OperationPayload>({ now: () => now }),
        timeouts: { identifyMs: 2_000, gradeMs: 2_000, readinessMs: 1_000 },
        apiVersion: 'test',
      })
    );
    return next;
  }

  it('sends the front, survives a broken back, grades once, keeps a dispute beside the output', async () => {
    const server = app();
    const token = jwt.sign(
      { id: 7, email: 'collector7@example.test', username: 'collector7' },
      process.env.JWT_SECRET as string
    );
    const upload = (id: string, uploadToken: string, side: string, image: string) =>
      request(server)
        .post(`/api/capture-sessions/${id}/image`)
        .set('X-Capture-Token', uploadToken)
        .set('X-Capture-Device', PHONE)
        .send({ side, image });

    // The desktop shows a QR code; the phone sends the front.
    const opened = await request(server).post('/api/capture-sessions').send({ purpose: 'grade' });
    expect(opened.status).toBe(201);
    const s = opened.body.data as { id: string; readToken: string; uploadToken: string };
    expect((await upload(s.id, s.uploadToken, 'front', FRONT)).status).toBe(200);

    // The back upload is cut off: refused, and the front is kept.
    const broken = await upload(
      s.id,
      s.uploadToken,
      'back',
      BACK.slice(0, Math.floor(BACK.length / 2))
    );
    expect(broken.status).toBe(400);
    expect(broken.body.code).toBe('image_undecodable');
    const midway = await request(server)
      .get(`/api/capture-sessions/${s.id}`)
      .set('X-Capture-Token', s.readToken);
    expect(midway.body.data).toMatchObject({ hasFront: true, hasBack: false });

    // The phone resends the back and finishes; the desktop collects the pair.
    expect((await upload(s.id, s.uploadToken, 'back', BACK)).status).toBe(200);
    const done = await request(server)
      .post(`/api/capture-sessions/${s.id}/complete`)
      .set('X-Capture-Token', s.uploadToken);
    expect(done.body.data.status).toBe('ready');
    const collected = await request(server)
      .post(`/api/capture-sessions/${s.id}/collect`)
      .set('X-Capture-Token', s.readToken);
    expect(collected.status).toBe(200);
    const { frontImage, backImage } = collected.body.data as {
      frontImage: string;
      backImage: string;
    };
    expect(frontImage).toBe(FRONT);
    expect(backImage).toBe(BACK);

    // Grade with an operation id; the confirmed print travels with the photos.
    const body = {
      image: frontImage,
      backImage,
      game: 'pokemon',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      cardConfirmed: true,
    };
    const analyze = () =>
      request(server)
        .post('/api/grading/analyze')
        .set('X-Operation-Id', OP)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
    const first = await analyze();
    expect(first.status).toBe(200);
    const report = first.body.data.grading;
    expect(report.claims).toHaveLength(1);

    // The response was lost on a bad connection; asking again grades nothing new.
    const again = await analyze();
    expect(again.body.data.replayed).toBe(true);
    expect(again.body.data.grading.id).toBe(report.id);
    expect(fake.work()).toHaveLength(1);

    // The collector marks the corner finding as printing, not wear.
    const dispute = await request(server)
      .post(`/api/grading/reports/${report.id}/reviews`)
      .set('Authorization', `Bearer ${token}`)
      .send({
        kind: 'dispute',
        claimId: report.claims[0].id,
        label: report.claims[0].label,
        reason: 'print',
      });
    expect(dispute.status).toBe(201);
    expect(dispute.body.data.model.grade).toBe(report.grade);

    // One copy, one stored estimate; the confirmed print and the dispute sit beside it.
    expect(await all(db, 'SELECT id FROM grading_reports')).toHaveLength(1);
    const reviews = await all<{ kind: string }>(db, 'SELECT kind FROM grading_report_reviews');
    expect(reviews.map((r) => r.kind)).toEqual(['identity', 'dispute']);
    const history = await request(server)
      .get('/api/grading/history')
      .set('Authorization', `Bearer ${token}`);
    expect(history.status).toBe(200);
    const entries = (history.body.data?.history ?? history.body.data) as Array<{ id: string }>;
    expect(entries.map((e) => e.id)).toEqual([report.id]);
  });
});
