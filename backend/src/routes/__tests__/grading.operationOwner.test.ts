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
import { JPEG_FRONT_B64 } from '../../test/fixtures/visionImages';
import { createGradingRouter, OperationPayload } from '../grading';

/**
 * An operation the in-memory ledger still remembers answers only the account
 * that started it: anyone else who knows the id gets the answer for an id the
 * server never saw, and cannot resume it. Local fake vision service only.
 */

const FRONT = `data:image/jpeg;base64,${JPEG_FRONT_B64}`;
const OP = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const exec = (db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

const tokenFor = (id: number): string =>
  jwt.sign(
    { id, email: `collector${id}@example.test`, username: `collector${id}` },
    process.env.JWT_SECRET as string
  );
const A = tokenFor(1);
const B = tokenFor(2);

describe('grading operations answer only their owner', () => {
  let fake: FakeVisionServer;
  let db: sqlite3.Database;
  let app: express.Express;
  let captureDir: string;
  let now: number;
  let visionUrl: string | null;
  let ids: number;
  let closedUrl: string;

  beforeAll(async () => {
    fake = await startFakeVisionServer();
    // An address that refuses connections. Port 2 is privileged and below every
    // ephemeral range, so no server a test starts can be handed it, as a port freed by
    // closing a server can be; fetch refuses ports 1, 7 and 9 itself, so they would not do.
    closedUrl = 'http://127.0.0.1:2';
    captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grading-owner-test-capture-'));
  });
  afterAll(async () => {
    await fake.close();
    fs.rmSync(captureDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    fake.reset();
    visionUrl = fake.url;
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
    app = express();
    app.use(express.json({ limit: '20mb' }));
    app.use(
      '/api/grading',
      createGradingRouter({
        db: () => db,
        visionConfig: () => ({
          baseUrl: visionUrl,
          address: visionUrl ? 'configured' : 'not-configured',
        }),
        now: () => now,
        newId: () => `id${String((ids += 1)).padStart(6, '0')}`,
        captureStore: () => createCaptureSessionStore({ dir: captureDir, now: () => now }),
        ledger: new OperationLedger<OperationPayload>({ now: () => now }),
        timeouts: { identifyMs: 2_000, gradeMs: 2_000, readinessMs: 1_000 },
        apiVersion: 'test',
      })
    );
  });
  afterEach(() => new Promise<void>((resolve) => db.close(() => resolve())));

  const as = <T extends request.Test>(req: T, token?: string): T =>
    token ? (req.set('Authorization', `Bearer ${token}`) as T) : req;
  const check = (op: string, token?: string) =>
    as(request(app).get(`/api/grading/operations/${op}`), token);
  const resume = (op: string, token?: string) =>
    as(request(app).post(`/api/grading/operations/${op}/resume`), token);

  it("does not show one account's settled identification to another", async () => {
    const started = await as(
      request(app).post('/api/grading/identify').set('X-Operation-Id', OP(1)),
      A
    ).send({ image: FRONT, game: 'pokemon' });
    expect(started.status).toBe(200);

    for (const other of [B, undefined]) {
      const res = await check(OP(1), other);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ operationId: OP(1), state: 'unknown' });
    }

    const mine = await check(OP(1), A);
    expect(mine.body.data).toMatchObject({ state: 'done', kind: 'identify' });
    expect(mine.body.data.response.data.identification.status).toBe('matched');
  });

  it("does not let another account check or resume an interrupted estimate's held photos", async () => {
    visionUrl = closedUrl;
    const started = await as(
      request(app).post('/api/grading/analyze').set('X-Operation-Id', OP(2)),
      A
    ).send({ image: FRONT });
    expect(started.status).toBe(503);
    visionUrl = fake.url;

    expect((await check(OP(2), B)).body.data).toEqual({ operationId: OP(2), state: 'unknown' });
    const theirs = await resume(OP(2), B);
    expect(theirs.status).toBe(404);
    expect(theirs.body).toMatchObject({ code: 'operation_unknown', resumable: false });
    expect(fake.work()).toHaveLength(0);

    expect((await check(OP(2), A)).body.data).toMatchObject({ state: 'interrupted' });
    const mine = await resume(OP(2), A);
    expect(mine.status).toBe(200);
    expect(mine.body.data.grading.grade).toBe(8.5);
    expect(fake.work()).toHaveLength(1);
  });
});
