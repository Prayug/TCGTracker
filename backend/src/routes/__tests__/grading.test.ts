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
import { RECORDED_GRADE_ANSWER } from '../../test/fixtures/visionGradeRecorded';
import { JPEG_BACK_B64, JPEG_EXIF_GPS_B64, JPEG_FRONT_B64 } from '../../test/fixtures/visionImages';
import { createGradingRouter, OperationPayload } from '../grading';

const FRONT = `data:image/jpeg;base64,${JPEG_FRONT_B64}`;
const BACK = `data:image/jpeg;base64,${JPEG_BACK_B64}`;
const OP = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const all = <T>(db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<T[]> =>
  new Promise((resolve, reject) =>
    db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows as T[])))
  );
const exec = (db: sqlite3.Database, sql: string, params: unknown[] = []): Promise<void> =>
  new Promise((resolve, reject) => db.run(sql, params, (e) => (e ? reject(e) : resolve())));

const tokenFor = (id: number): string =>
  jwt.sign(
    { id, email: `collector${id}@example.test`, username: `collector${id}` },
    process.env.JWT_SECRET as string
  );

describe('grading routes with a fake vision service', () => {
  let fake: FakeVisionServer;
  let db: sqlite3.Database;
  let app: express.Express;
  let captureDir: string;
  let now: number;
  let visionUrl: string | null;
  let ids: number;
  let closedUrl: string;

  const build = (timeouts = { identifyMs: 2_000, gradeMs: 2_000, readinessMs: 1_000 }) => {
    const next = express();
    next.use(express.json({ limit: '20mb' }));
    next.use(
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
        timeouts,
        apiVersion: 'test',
      })
    );
    return next;
  };

  beforeAll(async () => {
    fake = await startFakeVisionServer();
    // An address that refuses connections. Port 2 is privileged and below every
    // ephemeral range, so no server a test starts can be handed it, as a port freed by
    // closing a server can be; fetch refuses ports 1, 7 and 9 itself, so they would not do.
    closedUrl = 'http://127.0.0.1:2';
    captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grading-test-capture-'));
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
    // Running a migration twice must be harmless.
    for (const migration of gradingMigrations) await migration.up(db);
    app = build();
  });
  afterEach(() => new Promise<void>((resolve) => db.close(() => resolve())));

  const readiness = async () => (await request(app).get('/api/grading/readiness')).body.data;
  const analyze = (op: string, body: object, token?: string) => {
    const req = request(app).post('/api/grading/analyze').set('X-Operation-Id', op);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };
  const identify = (op: string, body: object) =>
    request(app).post('/api/grading/identify').set('X-Operation-Id', op).send(body);

  describe('readiness reports each part separately', () => {
    it('everything ready', async () => {
      const r = await readiness();
      expect(r.api).toEqual({ ready: true, version: 'test' });
      expect(r.vision).toMatchObject({ ready: true, code: 'ok', version: '2.0.0' });
      expect(r.referenceIndex.pokemon).toEqual({
        ready: true,
        cards: 18234,
        version: 'idx-1-3f9a2c41d0aa',
        builtAt: '2026-12-18T10:02:11Z',
        complete: true,
      });
      expect(r.referenceIndex.onepiece).toBeNull();
      expect(
        r.inference.providers.map((p: { id: string; ready: boolean }) => [p.id, p.ready])
      ).toEqual([
        ['classical-cv', true],
        ['onnx-corners', false],
      ]);
      expect(r.phoneCapture).toMatchObject({ ready: true, ttlSeconds: 600 });
      expect(r.capabilities.identify.pokemon).toEqual({ ready: true, code: 'ok', reason: null });
      expect(r.capabilities.identify.onepiece).toMatchObject({
        ready: false,
        code: 'no_reference_index',
      });
      expect(r.capabilities.grade).toEqual({ ready: true, code: 'ok', reason: null });
      // The address itself is never disclosed, only where it came from.
      expect(JSON.stringify(r)).not.toContain('127.0.0.1');
      expect(r.diagnostics.visionAddress).toBe('configured');
    });

    it('vision service not running: the API is alive, nothing else is claimed', async () => {
      visionUrl = closedUrl;
      const r = await readiness();
      expect(r.api.ready).toBe(true);
      expect(r.vision).toMatchObject({ ready: false, code: 'unreachable' });
      // Unknown, not "no index" and not zero cards.
      expect(r.referenceIndex).toBeNull();
      expect(r.inference).toBeNull();
      expect(r.capabilities.grade).toMatchObject({ ready: false, code: 'vision_offline' });
      expect(r.capabilities.identify.pokemon).toMatchObject({
        ready: false,
        code: 'vision_offline',
      });
      // Phone capture is the API's own job and still works.
      expect(r.phoneCapture.ready).toBe(true);
    });

    it('phone link: when photos cannot be stored it is not claimed ready', async () => {
      // A file where the photo folder should be: no folder can be made, even as root.
      const blocker = path.join(captureDir, 'not-a-folder');
      fs.writeFileSync(blocker, '');
      const saved = captureDir;
      captureDir = path.join(blocker, 'photos');
      try {
        const res = await request(app).get('/api/grading/readiness');
        // The whole readiness answer used to fail with a 500 here.
        expect(res.status).toBe(200);
        const r = res.body.data;
        expect(r.phoneCapture).toMatchObject({
          ready: false,
          reason: 'The server cannot store temporary photos right now.',
        });
        // Grading from this device does not depend on the phone link.
        expect(r.capabilities.grade).toEqual({ ready: true, code: 'ok', reason: null });
      } finally {
        captureDir = saved;
        fs.rmSync(blocker, { force: true });
      }
    });

    it('no address configured', async () => {
      visionUrl = null;
      const r = await readiness();
      expect(r.vision).toMatchObject({ ready: false, code: 'not_configured' });
      expect(r.diagnostics.visionAddress).toBe('not-configured');
    });

    it('missing reference data: grading still works, identification does not', async () => {
      fake.state.readiness = 'no-index';
      const r = await readiness();
      expect(r.vision.ready).toBe(true);
      expect(r.referenceIndex).toEqual({ pokemon: null, onepiece: null });
      expect(r.capabilities.identify.pokemon).toMatchObject({
        ready: false,
        code: 'no_reference_index',
      });
      expect(r.capabilities.grade.ready).toBe(true);
    });

    it('a partial index is usable and says so', async () => {
      fake.state.readiness = 'partial-index';
      const r = await readiness();
      expect(r.referenceIndex.pokemon).toMatchObject({
        ready: false,
        complete: false,
        cards: 2140,
      });
      expect(r.capabilities.identify.pokemon).toMatchObject({
        ready: true,
        code: 'reference_index_partial',
      });
      expect(r.capabilities.identify.pokemon.reason).toContain('2,140');
    });

    it('missing ONNX: reported per provider, grading runs on the classical pipeline', async () => {
      fake.state.readiness = 'no-onnx';
      const r = await readiness();
      const onnx = r.inference.providers.find((p: { kind: string }) => p.kind === 'onnx');
      expect(onnx).toMatchObject({ ready: false, mode: 'off' });
      expect(onnx.reason).toContain('ONNX Runtime is not installed');
      expect(r.capabilities.grade.ready).toBe(true);
    });

    it('no provider able to score: grading is not offered', async () => {
      fake.state.readiness = 'no-provider';
      const r = await readiness();
      expect(r.capabilities.grade).toMatchObject({ ready: false, code: 'no_provider' });
    });

    it('no way to read a photo: identification by photo is not offered', async () => {
      fake.state.readiness = 'no-photo-reader';
      const r = await readiness();
      expect(r.capabilities.identify.pokemon).toMatchObject({
        ready: false,
        code: 'no_photo_reader',
      });
      expect(r.capabilities.grade.ready).toBe(true);
    });

    it('image pipeline not loaded', async () => {
      fake.state.readiness = 'not-ready';
      const r = await readiness();
      expect(r.vision).toMatchObject({
        ready: false,
        code: 'not_ready',
        reason: 'OpenCV is not installed in the vision service.',
      });
      expect(r.capabilities.grade).toMatchObject({ ready: false, code: 'vision_not_ready' });
      // The service refuses a photo for identification too while its image
      // pipeline is down, so the scanner must not offer to send one.
      expect(r.referenceIndex.pokemon.cards).toBeGreaterThan(0);
      expect(r.capabilities.identify.pokemon).toMatchObject({
        ready: false,
        code: 'vision_not_ready',
        reason: 'OpenCV is not installed in the vision service.',
      });
      // A game with no index says so first: that is the thing to fix for it.
      expect(r.capabilities.identify.onepiece.code).toBe('no_reference_index');
    });

    it('an older service without /readiness is not mistaken for a ready one', async () => {
      fake.state.readiness = 'legacy';
      const r = await readiness();
      expect(r.vision).toMatchObject({ ready: false, code: 'bad_response' });
      expect(r.capabilities.grade.ready).toBe(false);
    });

    it('/health answers 200 only when grading can run', async () => {
      expect((await request(app).get('/api/grading/health')).status).toBe(200);
      fake.state.readiness = 'not-ready';
      app = build();
      expect((await request(app).get('/api/grading/health')).status).toBe(503);
    });
  });

  describe('a valid front and back pair', () => {
    it('grades, stores the estimate and returns it', async () => {
      const res = await analyze(OP(1), { image: FRONT, backImage: BACK, game: 'pokemon' });
      expect(res.status).toBe(200);
      const { grading, operationId, replayed } = res.body.data;
      expect(operationId).toBe(OP(1));
      expect(replayed).toBe(false);
      expect(grading.grade).toBe(8.5);
      expect(grading.overall).toMatchObject({ estimate: 8.5, status: 'measured', low: 7, high: 9 });
      expect(grading.overall.certification).toMatch(/not a grade from a grading company/);
      expect(grading.axes.centering).toMatchObject({ score: 9, status: 'measured' });
      expect(grading.axes.centering.uncertainty).toEqual({ low: 8, high: 10, basis: 'border-fit' });
      expect(grading.axes.centering.sides.back.score).toBe(9);
      expect(grading.imageUrl).toBe(FRONT);
      expect(grading.backImageUrl).toBe(BACK);
      expect(grading.estimatedGradedValue).toBeNull();
      expect(grading.cardConfirmed).toBe(false);
      expect(grading.claims).toHaveLength(1);

      expect(fake.work()).toHaveLength(1);
      expect(fake.work()[0]).toMatchObject({
        path: '/api/grade-card',
        operationId: OP(1),
        hasImage: true,
        hasBackImage: true,
      });
      const rows = await all<{ id: string; grade: number; operation_id: string }>(
        db,
        'SELECT * FROM grading_reports'
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: grading.id, grade: 8.5, operation_id: OP(1) });
    });

    it('strips EXIF and GPS before the photo is forwarded or stored', async () => {
      const res = await analyze(OP(2), { image: `data:image/jpeg;base64,${JPEG_EXIF_GPS_B64}` });
      expect(res.status).toBe(200);
      const [row] = await all<{ front_image: string }>(
        db,
        'SELECT front_image FROM grading_reports'
      );
      const stored = Buffer.from(row.front_image.split(',')[1], 'base64');
      expect(stored.includes('Fixture Phone 1')).toBe(false);
      expect(stored.includes('kitchen table')).toBe(false);
    });

    it('never forwards a price and never returns a made-up slab value', async () => {
      const res = await analyze(OP(3), {
        image: FRONT,
        rawPrice: 120,
        cardId: 'base1-4',
        cardName: 'Charizard',
      });
      expect(res.status).toBe(200);
      expect(res.body.data.grading.estimatedGradedValue).toBeNull();
      expect(res.body.data.grading.cardConfirmed).toBe(false);
    });
  });

  describe('withheld axes stay unknown all the way to stored history', () => {
    it('stores NULL for a withheld axis and returns null with the reason', async () => {
      fake.state.grade = 'surface-withheld';
      const token = tokenFor(7);
      const res = await analyze(OP(10), { image: FRONT, backImage: BACK }, token);
      expect(res.status).toBe(200);
      const { grading } = res.body.data;
      expect(grading.axes.surface).toMatchObject({
        score: null,
        status: 'withheld',
        reason: 'Glare covers the lower right corner.',
        uncertainty: null,
      });
      expect(grading.surface).toMatchObject({
        score: null,
        withheld: true,
        withheldReason: 'Glare covers the lower right corner.',
      });
      expect(grading.front.surface.score).toBeNull();
      expect(grading.overall.axesWithheld).toEqual([
        { axis: 'surface', reason: 'Glare covers the lower right corner.' },
      ]);
      expect(grading.overall.axesUsed).toEqual(['centering', 'corners', 'edges']);
      expect(grading.grade).toBe(8.5);

      const [row] = await all<Record<string, unknown>>(db, 'SELECT * FROM grading_reports');
      expect(row.surface_score).toBeNull();
      expect(row.corners_score).toBe(8.5);
      expect(JSON.parse(row.axes as string).surface.score).toBeNull();

      // Read back through history and the report: still unknown, never 0 or 10.
      const history = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${token}`);
      expect(history.body.data.history[0].axes.surface).toEqual({
        score: null,
        status: 'withheld',
      });
      expect(history.body.data.history[0].axes.corners).toEqual({ score: 8.5, status: 'measured' });
      const report = await request(app)
        .get(`/api/grading/reports/${grading.id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(report.body.data.grading.axes.surface.score).toBeNull();
      expect(report.body.data.grading.surface.score).toBeNull();
    });

    it('stores a withheld overall estimate as NULL, not as a grade', async () => {
      fake.state.grade = 'overall-withheld';
      const token = tokenFor(7);
      const res = await analyze(OP(11), { image: FRONT }, token);
      expect(res.status).toBe(200);
      const { grading } = res.body.data;
      expect(grading.grade).toBeNull();
      expect(grading.gradeLabel).toBeNull();
      expect(grading.totalScore).toBeNull();
      expect(grading.overall).toMatchObject({
        estimate: null,
        status: 'withheld',
        low: null,
        high: null,
        axesUsed: [],
      });
      expect(grading.overall.reason).toContain('at least two axes');
      expect(grading.axes.centering.score).toBe(9);
      expect(grading.axes.corners.score).toBeNull();

      const [row] = await all<Record<string, unknown>>(db, 'SELECT * FROM grading_reports');
      expect(row).toMatchObject({
        grade: null,
        grade_status: 'withheld',
        grade_label: null,
        corners_score: null,
        edges_score: null,
        surface_score: null,
        centering_score: 9,
      });

      const history = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${token}`);
      expect(history.body.data.history[0]).toMatchObject({ grade: null, gradeStatus: 'withheld' });

      const stats = await request(app)
        .get('/api/grading/stats')
        .set('Authorization', `Bearer ${token}`);
      expect(stats.body.data.stats).toMatchObject({
        total: 1,
        estimated: 0,
        withheld: 1,
        avgGrade: null,
      });
    });

    it('keeps the real service\u2019s answer intact: surface unknown, shadow model numbers not scores', async () => {
      // The answer the Python service gave for a drawn card on 2026-12-18. It
      // withholds surface, and its shadow models report 2, 4 and 7 for it.
      fake.state.grade = 'recorded';
      const token = tokenFor(7);
      const res = await analyze(OP(12), { image: FRONT, backImage: BACK }, token);
      expect(res.status).toBe(200);
      const { grading } = res.body.data;
      const reason = (RECORDED_GRADE_ANSWER.grading.surface as { withheldReason: string })
        .withheldReason;
      expect(reason).toMatch(/Surface wear was not scored/);
      expect(grading.axes.surface).toMatchObject({
        score: null,
        status: 'withheld',
        reason,
        uncertainty: null,
        sources: [],
      });
      expect(grading.surface).toMatchObject({
        score: null,
        withheld: true,
        withheldReason: reason,
      });
      expect(grading.front.surface.score).toBeNull();
      expect(grading.back.surface.score).toBeNull();
      expect(grading.axes.centering).toMatchObject({
        score: 10,
        status: 'measured',
        uncertainty: { low: 10, high: 10, basis: 'border-fit' },
      });
      expect(grading.axes.corners.uncertainty).toEqual({
        low: 9,
        high: 10,
        basis: 'heuristic-band',
      });
      expect(grading.overall).toMatchObject({
        estimate: 10,
        status: 'measured',
        low: 8,
        high: 10,
        axesUsed: ['centering', 'corners', 'edges'],
        axesWithheld: [{ axis: 'surface', reason }],
        sidesUsed: ['front', 'back'],
        method: 'bottleneck',
      });
      expect(grading.estimatedGradedValue).toBeNull();
      // The shadow outputs are passed on as what they are, beside the report.
      expect(grading.models).toEqual(RECORDED_GRADE_ANSWER.grading.models);
      expect(grading.cannotRuleOut).toEqual(RECORDED_GRADE_ANSWER.grading.cannotRuleOut);

      const [row] = await all<Record<string, unknown>>(db, 'SELECT * FROM grading_reports');
      expect(row).toMatchObject({
        grade: 10,
        grade_status: 'measured',
        centering_score: 10,
        corners_score: 10,
        edges_score: 10,
        surface_score: null,
        // The service names the models that scored; the active one is the engine on record.
        engine_version: 'classical-cv@cv-2.0.0',
      });
      const history = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${token}`);
      expect(history.body.data.history[0]).toMatchObject({
        grade: 10,
        gradeStatus: 'measured',
        gradeLow: 8,
        gradeHigh: 10,
      });
      expect(history.body.data.history[0].axes.surface).toEqual({
        score: null,
        status: 'withheld',
      });
    });

    it('refuses to store a withheld estimate with a number, at the database level', async () => {
      await expect(
        exec(
          db,
          `INSERT INTO grading_reports (id, game, grade, grade_status, axes, engine_output, created_at)
           VALUES ('bad', 'pokemon', 0, 'withheld', '{}', '{}', '2026-12-18T00:00:00.000Z')`
        )
      ).rejects.toThrow(/CHECK constraint/);
    });
  });

  describe('own calls and disputes sit beside the model output', () => {
    it('records an override without changing what the model said', async () => {
      const token = tokenFor(7);
      const graded = await analyze(OP(20), { image: FRONT, backImage: BACK }, token);
      const id = graded.body.data.grading.id;
      const before = await all<Record<string, unknown>>(db, 'SELECT * FROM grading_reports');

      const review = await request(app)
        .post(`/api/grading/reports/${id}/reviews`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          kind: 'override',
          axis: 'overall',
          value: 7.5,
          note: 'Dent on the back I can feel',
        });
      expect(review.status).toBe(201);
      expect(review.body.data.review.overrides.overall).toMatchObject({
        value: 7.5,
        note: 'Dent on the back I can feel',
      });
      expect(review.body.data.model.grade).toBe(8.5);

      await request(app)
        .post(`/api/grading/reports/${id}/reviews`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          kind: 'dispute',
          claimId: 'front-corners-1',
          label: 'Whitening on the top left corner',
          reason: 'glare',
        });

      expect(await all(db, 'SELECT * FROM grading_reports')).toEqual(before);
      const report = await request(app)
        .get(`/api/grading/reports/${id}`)
        .set('Authorization', `Bearer ${token}`);
      const dto = report.body.data.grading;
      expect(dto.grade).toBe(8.5);
      expect(dto.axes.corners.score).toBe(8.5);
      expect(dto.review.overrides.overall.value).toBe(7.5);
      expect(dto.review.disputes).toHaveLength(1);
      expect(dto.review.disputes[0]).toMatchObject({ claimId: 'front-corners-1', reason: 'glare' });
      expect(dto.claims).toHaveLength(1);

      const history = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${token}`);
      expect(history.body.data.history[0]).toMatchObject({ grade: 8.5, yourGrade: 7.5 });
    });

    it('keeps every earlier call and lets the latest one apply, or withdraw it', async () => {
      const token = tokenFor(7);
      const id = (await analyze(OP(21), { image: FRONT }, token)).body.data.grading.id;
      const post = (body: object) =>
        request(app)
          .post(`/api/grading/reports/${id}/reviews`)
          .set('Authorization', `Bearer ${token}`)
          .send(body);
      await post({ kind: 'override', axis: 'corners', value: 7 });
      now += 1000;
      await post({ kind: 'override', axis: 'corners', value: 8 });
      now += 1000;
      const withdrawn = await post({ kind: 'override', axis: 'corners', value: null });
      expect(withdrawn.body.data.review.overrides.corners).toBeUndefined();
      expect(withdrawn.body.data.review.entries).toHaveLength(3);
      expect((await post({ kind: 'override', axis: 'corners', value: 8.3 })).status).toBe(400);
      expect((await post({ kind: 'override', axis: 'corners', value: 0 })).status).toBe(400);
    });

    it('makes model output write-once and reviews append-only in the database', async () => {
      const id = (await analyze(OP(22), { image: FRONT }, tokenFor(7))).body.data.grading.id;
      await expect(
        exec(db, 'UPDATE grading_reports SET grade = 10 WHERE id = ?', [id])
      ).rejects.toThrow(/write-once/);
      await expect(
        exec(db, "UPDATE grading_reports SET engine_output = '{}' WHERE id = ?", [id])
      ).rejects.toThrow(/write-once/);
      await exec(
        db,
        "INSERT INTO grading_report_reviews (id, report_id, kind, created_at) VALUES ('r1', ?, 'override', 'x')",
        [id]
      );
      await expect(
        exec(db, "UPDATE grading_report_reviews SET value = 10 WHERE id = 'r1'")
      ).rejects.toThrow(/append-only/);
    });

    it('stores a confirmed identity as a review, leaving the request as sent', async () => {
      const token = tokenFor(7);
      const id = (await analyze(OP(23), { image: FRONT }, token)).body.data.grading.id;
      const res = await request(app)
        .post(`/api/grading/reports/${id}/reviews`)
        .set('Authorization', `Bearer ${token}`)
        .send({ kind: 'identity', cardId: 'base1-4', cardName: 'Charizard' });
      expect(res.body.data.review.identity).toMatchObject({
        cardId: 'base1-4',
        cardName: 'Charizard',
      });
      const report = await request(app)
        .get(`/api/grading/reports/${id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(report.body.data.grading).toMatchObject({
        cardId: 'base1-4',
        cardName: 'Charizard',
        cardConfirmed: true,
      });
      const [row] = await all<{ card_id: string | null }>(
        db,
        'SELECT card_id FROM grading_reports'
      );
      expect(row.card_id).toBeNull();
    });

    it('attaches per-finding feedback to the estimate as a dispute', async () => {
      const token = tokenFor(7);
      const id = (await analyze(OP(24), { image: FRONT }, token)).body.data.grading.id;
      const res = await request(app)
        .post('/api/grading/feedback')
        .set('Authorization', `Bearer ${token}`)
        .send({
          gradingId: id,
          predictedDefect: 'Whitening on the top left corner',
          predictedCategory: 'corners',
          verdict: 'not-damage',
          reason: 'print',
        });
      expect(res.body.data).toMatchObject({
        stored: true,
        attached: true,
        officialGradeUnchanged: true,
      });
      const report = await request(app)
        .get(`/api/grading/reports/${id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(report.body.data.grading.review.disputes[0]).toMatchObject({
        axis: 'corners',
        reason: 'print',
      });
    });
  });

  describe('who can read an estimate', () => {
    it('lists only the signed-in collector’s own estimates, and nothing for a guest', async () => {
      await analyze(OP(30), { image: FRONT }, tokenFor(1));
      await analyze(OP(31), { image: BACK }, tokenFor(2));
      await analyze(OP(32), { image: FRONT, backImage: BACK }); // guest

      const mine = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${tokenFor(1)}`);
      expect(mine.body.data).toMatchObject({ count: 1, scope: 'account' });
      const guest = await request(app).get('/api/grading/history');
      expect(guest.body.data).toEqual({ history: [], count: 0, scope: 'device' });
      const byCard = await request(app).get('/api/grading/history/base1-4');
      expect(byCard.body.data.history).toEqual([]);
    });

    it('keeps history lists free of full-size photos', async () => {
      const token = tokenFor(1);
      await analyze(
        OP(33),
        { image: FRONT, backImage: BACK, thumb: 'data:image/jpeg;base64,AAAA' },
        token
      );
      const list = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${token}`);
      expect(list.body.data.history[0]).toMatchObject({
        thumb: 'data:image/jpeg;base64,AAAA',
        hasBack: true,
      });
      expect(JSON.stringify(list.body).length).toBeLessThan(2_000);
    });

    it('hides another collector’s report, and a guest report without its operation id', async () => {
      const owned = (await analyze(OP(34), { image: FRONT }, tokenFor(1))).body.data.grading.id;
      const other = await request(app)
        .get(`/api/grading/reports/${owned}`)
        .set('Authorization', `Bearer ${tokenFor(2)}`);
      expect(other.status).toBe(404);
      expect((await request(app).get(`/api/grading/reports/${owned}`)).status).toBe(404);

      const guestReport = (await analyze(OP(35), { image: BACK })).body.data.grading.id;
      expect((await request(app).get(`/api/grading/reports/${guestReport}`)).status).toBe(404);
      const withKey = await request(app)
        .get(`/api/grading/reports/${guestReport}`)
        .set('X-Operation-Id', OP(35));
      expect(withKey.status).toBe(200);
      const review = await request(app)
        .post(`/api/grading/reports/${guestReport}/reviews`)
        .set('X-Operation-Id', OP(35))
        .send({ kind: 'override', axis: 'overall', value: 9 });
      expect(review.status).toBe(201);
    });

    it('reads rows from the older table for their owner, with a stored 0 shown as unknown', async () => {
      await exec(
        db,
        `INSERT INTO grading_results (id, user_id, card_id, card_name, game, centering_score, corners_score,
           edges_score, surface_score, total_score, grade, grade_label, defects, full_result, created_at)
         VALUES ('grade-old-1', '1', 'sv1-1', 'Sprigatito', 'pokemon', 9, 8.5, 9, 0, 850, 8.5, 'NM-MT+ 8.5', '{}', ?, '2026-10-01T00:00:00.000Z')`,
        [
          JSON.stringify({
            front: {
              centering: { score: 9 },
              corners: { score: 8.5 },
              edges: { score: 9 },
              surface: { score: null, withheld: true, withheldReason: 'Foil glare' },
            },
          }),
        ]
      );
      const token = tokenFor(1);
      const list = await request(app)
        .get('/api/grading/history')
        .set('Authorization', `Bearer ${token}`);
      expect(list.body.data.history[0]).toMatchObject({ id: 'grade-old-1', grade: 8.5 });
      expect(list.body.data.history[0].axes.surface).toEqual({ score: null, status: 'withheld' });
      const report = await request(app)
        .get('/api/grading/reports/grade-old-1')
        .set('Authorization', `Bearer ${token}`);
      expect(report.body.data.grading.surface).toMatchObject({
        score: null,
        withheld: true,
        withheldReason: 'Foil glare',
      });
      expect(
        (
          await request(app)
            .get('/api/grading/reports/grade-old-1')
            .set('Authorization', `Bearer ${tokenFor(2)}`)
        ).status
      ).toBe(404);
    });
  });

  describe('identify', () => {
    it('returns candidates and always requires the collector to confirm the print', async () => {
      const res = await identify(OP(40), { image: FRONT, game: 'pokemon' });
      expect(res.status).toBe(200);
      const { identification } = res.body.data;
      expect(identification).toMatchObject({
        status: 'matched',
        requiresConfirmation: true,
        game: 'pokemon',
      });
      expect(identification.candidates[0]).toMatchObject({
        cardId: 'base1-4',
        name: 'Charizard',
        setName: 'Base',
        number: '4',
        score: 0.97,
      });
      expect(JSON.stringify(res.body)).not.toMatch(/price/i);
    });

    it('passes several plausible prints through as ambiguous', async () => {
      fake.state.identify = 'ambiguous';
      const res = await identify(OP(41), { image: FRONT });
      expect(res.body.data.identification.status).toBe('ambiguous');
      expect(
        res.body.data.identification.candidates.map((c: { cardId: string }) => c.cardId)
      ).toEqual(['base1-4', 'base4-4']);
    });

    it('says unknown when nothing matched', async () => {
      fake.state.identify = 'unknown';
      const res = await identify(OP(42), { image: FRONT });
      expect(res.body.data.identification).toMatchObject({ status: 'unknown', candidates: [] });
    });

    it('accepts typed hints with no photo, and refuses a request with neither', async () => {
      const hints = await identify(OP(43), { hints: { number: '4', name: 'Charizard' } });
      expect(hints.status).toBe(200);
      expect(fake.work()[0].hasImage).toBe(false);
      const neither = await identify(OP(44), { game: 'pokemon' });
      expect(neither.status).toBe(400);
      expect(neither.body.code).toBe('image_missing');
    });

    it('reports a missing reference index with the manual-lookup fallback', async () => {
      fake.state.identify = 'not-ready';
      const res = await identify(OP(45), { image: FRONT });
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        code: 'not_ready',
        fallback: 'manual_lookup',
        missing: ['referenceIndex.pokemon'],
        resumable: true,
      });
    });
  });

  describe('rejected images', () => {
    it('refuses a damaged photo before calling the vision service', async () => {
      const res = await analyze(OP(50), { image: FRONT.slice(0, 3000) });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'image_undecodable',
        side: 'front',
        operationId: OP(50),
      });
      expect(fake.work()).toHaveLength(0);
    });

    it('refuses the same photo as front and back', async () => {
      const res = await analyze(OP(51), { image: FRONT, backImage: FRONT });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('duplicate_image');
      expect(fake.work()).toHaveLength(0);
    });

    it('passes on one correction with its overlay region when quality is rejected', async () => {
      fake.state.grade = 'quality-rejected';
      const res = await analyze(OP(52), { image: FRONT, backImage: BACK });
      expect(res.status).toBe(422);
      expect(res.body).toMatchObject({
        success: false,
        code: 'quality_rejected',
        retakeRecommended: true,
        resumable: false,
        correction: {
          code: 'glare',
          side: 'back',
          message: 'Glare covers the lower right corner. Tilt the light and retake the back.',
          region: { x: 0.61, y: 0.66, width: 0.3, height: 0.25 },
          regionSpace: 'original',
        },
      });
      expect(await all(db, 'SELECT id FROM grading_reports')).toEqual([]);
    });

    it('requires a UUID operation id', async () => {
      const missing = await request(app).post('/api/grading/analyze').send({ image: FRONT });
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('operation_id_required');
      const bad = await analyze('not-a-uuid', { image: FRONT });
      expect(bad.body.code).toBe('operation_id_invalid');
    });
  });

  describe('retries and ambiguous failures', () => {
    it('returns the stored estimate for a repeated operation id without grading twice', async () => {
      const first = await analyze(OP(60), { image: FRONT, backImage: BACK });
      const second = await analyze(OP(60), { image: FRONT, backImage: BACK });
      expect(second.status).toBe(200);
      expect(second.body.data.replayed).toBe(true);
      expect(second.body.data.grading.id).toBe(first.body.data.grading.id);
      expect(fake.work()).toHaveLength(1);
      expect(await all(db, 'SELECT id FROM grading_reports')).toHaveLength(1);

      // Still true after the in-memory ledger is gone (API restart).
      app = build();
      const afterRestart = await analyze(OP(60), { image: FRONT, backImage: BACK });
      expect(afterRestart.body.data).toMatchObject({ replayed: true });
      expect(afterRestart.body.data.grading.id).toBe(first.body.data.grading.id);
      expect(fake.work()).toHaveLength(1);
    });

    it('runs two simultaneous requests with the same id once', async () => {
      const [a, b] = await Promise.all([
        analyze(OP(61), { image: FRONT }),
        analyze(OP(61), { image: FRONT }),
      ]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(a.body.data.grading.id).toBe(b.body.data.grading.id);
      expect(fake.work()).toHaveLength(1);
    });

    it('refuses an operation id reused for different photos', async () => {
      await analyze(OP(62), { image: FRONT });
      const res = await analyze(OP(62), { image: BACK });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('operation_id_conflict');
      app = build();
      expect((await analyze(OP(62), { image: BACK })).body.code).toBe('operation_id_conflict');
    });

    it('vision service down: says so, keeps the photos, and resumes with no second upload', async () => {
      visionUrl = closedUrl;
      const res = await analyze(OP(63), { image: FRONT, backImage: BACK });
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({
        code: 'vision_unavailable',
        operationId: OP(63),
        resumable: true,
      });

      const check = await request(app).get(`/api/grading/operations/${OP(63)}`);
      expect(check.body.data).toMatchObject({
        state: 'interrupted',
        canResume: true,
        kind: 'grade',
      });

      visionUrl = fake.url; // the service comes back
      const resumed = await request(app).post(`/api/grading/operations/${OP(63)}/resume`);
      expect(resumed.status).toBe(200);
      expect(resumed.body.data.grading.grade).toBe(8.5);
      expect(resumed.body.data.grading.backImageUrl).toBe(BACK);
      expect(fake.work()).toHaveLength(1);
      expect(fake.work()[0]).toMatchObject({
        operationId: OP(63),
        hasImage: true,
        hasBackImage: true,
      });
    });

    it('times out as ambiguous, and the result is found later by operation id alone', async () => {
      app = build({ identifyMs: 150, gradeMs: 150, readinessMs: 150 });
      fake.state.grade = 'hang';
      const res = await analyze(OP(64), { image: FRONT });
      expect(res.status).toBe(504);
      expect(res.body).toMatchObject({
        code: 'vision_timeout',
        ambiguous: true,
        resumable: true,
        operationId: OP(64),
      });
      expect(await all(db, 'SELECT id FROM grading_reports')).toEqual([]);

      fake.state.grade = 'ok';
      const resumed = await request(app).post(`/api/grading/operations/${OP(64)}/resume`);
      expect(resumed.status).toBe(200);
      const done = await request(app).get(`/api/grading/operations/${OP(64)}`);
      expect(done.body.data).toMatchObject({ state: 'done', kind: 'grade' });
      expect(done.body.data.response.data.grading.id).toBe(resumed.body.data.grading.id);
      // Both attempts carried the same id, so the service can recognise the repeat.
      expect(fake.work().map((call) => call.operationId)).toEqual([OP(64), OP(64)]);
      expect(fake.work()[0].bodySha).toBe(fake.work()[1].bodySha);
    });

    it('does not store a server error and lets the same photos be tried again', async () => {
      fake.state.grade = 'internal-error';
      const res = await analyze(OP(65), { image: FRONT });
      expect(res.status).toBe(500);
      expect(res.body).toMatchObject({ code: 'internal_error', resumable: true });
      fake.state.grade = 'ok';
      expect((await request(app).post(`/api/grading/operations/${OP(65)}/resume`)).status).toBe(
        200
      );
    });

    it('treats an unreadable upstream answer as not done', async () => {
      fake.state.grade = 'garbage';
      const res = await analyze(OP(66), { image: FRONT });
      expect(res.status).toBe(502);
      expect(res.body).toMatchObject({ code: 'vision_bad_response', resumable: true });
    });

    it('reports an operation the server never saw as unknown, and cannot resume it', async () => {
      const check = await request(app).get(`/api/grading/operations/${OP(67)}`);
      expect(check.body.data).toEqual({ operationId: OP(67), state: 'unknown' });
      const resume = await request(app).post(`/api/grading/operations/${OP(67)}/resume`);
      expect(resume.status).toBe(404);
      expect(resume.body).toMatchObject({ code: 'operation_unknown', resumable: false });
    });

    it('forgets held photos after fifteen minutes', async () => {
      visionUrl = closedUrl;
      await analyze(OP(68), { image: FRONT });
      now += 15 * 60 * 1000;
      const check = await request(app).get(`/api/grading/operations/${OP(68)}`);
      expect(check.body.data.state).toBe('unknown');
    });

    it('replays a definite refusal instead of asking the service again', async () => {
      fake.state.grade = 'quality-rejected';
      await analyze(OP(69), { image: FRONT });
      const again = await analyze(OP(69), { image: FRONT });
      expect(again.status).toBe(422);
      expect(fake.work()).toHaveLength(1);
      const check = await request(app).get(`/api/grading/operations/${OP(69)}`);
      expect(check.body.data).toMatchObject({ state: 'failed' });
      expect(check.body.data.response.code).toBe('quality_rejected');
    });
  });
});
