import fs from 'fs';
import os from 'os';
import path from 'path';
import express from 'express';
import request from 'supertest';
import type sqlite3 from 'sqlite3';
import { allDbRows, runDb } from '../../utils/dbAsync';
import { readIsolation } from '../../isolated/isolation';
import { FakeClock } from '../clock';
import { createOpsRouter, type OpsRouterOptions } from '../router';
import { readJobsRole } from '../runtime';
import { closeDb, openOpsTestDb } from '../testSupport';

const START = Date.parse('2026-12-18T12:00:00Z');

const appWith = (options: OpsRouterOptions): express.Express => {
  const app = express();
  app.use('/api/ops', createOpsRouter(options));
  return app;
};

const countRows = async (db: sqlite3.Database, table: string): Promise<number> =>
  (await allDbRows<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`))[0].n;

describe('ops probes', () => {
  let db: sqlite3.Database;

  beforeEach(async () => {
    db = await openOpsTestDb();
    await runDb(db, `CREATE TABLE migrations (id INTEGER PRIMARY KEY, name TEXT)`);
    await runDb(db, `INSERT INTO migrations (id, name) VALUES (1, 'a'), (2, 'b'), (440, 'ops')`);
  });
  afterEach(async () => {
    await closeDb(db);
  });

  it('answers liveness without touching the database', async () => {
    const clock = new FakeClock(START);
    const getDb = jest.fn(() => {
      throw new Error('liveness must not open the database');
    });
    const app = appWith({ getDb, expectedMigrationIds: () => [1], clock });
    await clock.advance(42_000);

    const res = await request(app).get('/api/ops/livez');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'alive', uptimeSeconds: 42 });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('is ready when the database answers and every expected migration is applied', async () => {
    const app = appWith({
      getDb: () => db,
      expectedMigrationIds: () => [1, 2, 440],
      clock: new FakeClock(START),
      jobsRole: 'serve',
    });
    const res = await request(app).get('/api/ops/readyz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    expect(res.body.jobsRole).toBe('serve');
    expect(res.body.checkedAt).toBe('2026-12-18T12:00:00.000Z');
    expect(res.body.checks.map((c: { name: string; ok: boolean }) => [c.name, c.ok])).toEqual([
      ['database', true],
      ['migrations', true],
    ]);
  });

  it('is not ready while a migration is still missing', async () => {
    const app = appWith({
      getDb: () => db,
      expectedMigrationIds: () => [1, 2, 440, 441],
      clock: new FakeClock(START),
    });
    const res = await request(app).get('/api/ops/readyz');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('not_ready');
    expect(res.body.checks[1]).toMatchObject({
      name: 'migrations',
      ok: false,
      detail: '1 not applied yet',
    });
  });

  it('is not ready, and does not crash, when the database cannot be opened', async () => {
    const app = appWith({
      getDb: () => {
        throw new Error('SQLITE_CANTOPEN');
      },
      expectedMigrationIds: () => [1],
      clock: new FakeClock(START),
    });
    const res = await request(app).get('/api/ops/readyz');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('not_ready');
    // The reason stays out of a public response.
    expect(JSON.stringify(res.body)).not.toContain('SQLITE_CANTOPEN');
  });

  it('starts no work: probes write nothing and never ask the scheduler anything', async () => {
    const describeJobs = jest.fn(() => ({ next: [] }));
    const app = appWith({
      getDb: () => db,
      expectedMigrationIds: () => [1, 2, 440],
      clock: new FakeClock(START),
      describeJobs,
    });
    const before = (await allDbRows<{ c: number }>(db, 'SELECT total_changes() AS c'))[0].c;
    for (let i = 0; i < 5; i += 1) {
      await request(app).get('/api/ops/livez');
      await request(app).get('/api/ops/readyz');
    }
    const after = (await allDbRows<{ c: number }>(db, 'SELECT total_changes() AS c'))[0].c;
    expect(after).toBe(before);
    expect(await countRows(db, 'job_runs')).toBe(0);
    expect(await countRows(db, 'job_leases')).toBe(0);
    expect(await countRows(db, 'job_schedule_state')).toBe(0);
    expect(describeJobs).not.toHaveBeenCalled();
  });

  it('keeps the job ledger and cancel behind a sign-in', async () => {
    const app = appWith({
      getDb: () => db,
      expectedMigrationIds: () => [1],
      clock: new FakeClock(START),
    });
    expect((await request(app).get('/api/ops/jobs')).status).toBe(401);
    expect((await request(app).post('/api/ops/jobs/runs/1/cancel')).status).toBe(401);
    expect(await countRows(db, 'job_runs')).toBe(0);
  });
});

describe('snapshot files over the API', () => {
  let dir: string;
  const options = (snapshotDir?: string): OpsRouterOptions => ({
    getDb: () => {
      throw new Error('snapshot files must not open the database');
    },
    expectedMigrationIds: () => [],
    snapshotDir,
    clock: new FakeClock(START),
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lkg-route-'));
    fs.mkdirSync(path.join(dir, 'served'));
    fs.writeFileSync(path.join(dir, 'served', 'manifest.json'), '{"format":"x"}');
    fs.writeFileSync(path.join(dir, 'served', 'home.0123456789abcdef.json'), '{"ok":true}');
    fs.writeFileSync(path.join(dir, 'private.0123456789abcdef.json'), '{"leak":true}');
    fs.writeFileSync(path.join(dir, 'served', 'notes.txt'), 'not a snapshot file');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('serves the manifest for revalidation and hashed files as immutable', async () => {
    const app = appWith(options(path.join(dir, 'served')));
    const manifest = await request(app).get('/api/ops/snapshot/manifest.json');
    expect(manifest.status).toBe(200);
    expect(manifest.body).toEqual({ format: 'x' });
    expect(manifest.headers['cache-control']).toBe('public, max-age=60, must-revalidate');

    const scope = await request(app).get('/api/ops/snapshot/home.0123456789abcdef.json');
    expect(scope.status).toBe(200);
    expect(scope.body).toEqual({ ok: true });
    expect(scope.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('refuses any name it did not generate, including a way out of the directory', async () => {
    const app = appWith(options(path.join(dir, 'served')));
    for (const name of [
      'notes.txt',
      '..%2Fprivate.0123456789abcdef.json',
      '%2E%2E%2Fprivate.0123456789abcdef.json',
      'HOME.0123456789abcdef.json',
      'home.0123456789abcdef.json.bak',
      'missing.0123456789abcdef.json',
    ]) {
      const res = await request(app).get(`/api/ops/snapshot/${name}`);
      expect([name, res.status]).toEqual([name, 404]);
      expect(JSON.stringify(res.body)).not.toContain('leak');
    }
  });

  it('answers 404 when no snapshot directory is configured', async () => {
    const app = appWith(options(undefined));
    expect((await request(app).get('/api/ops/snapshot/manifest.json')).status).toBe(404);
  });
});

describe('process roles', () => {
  it('reads the job role and rejects a typo instead of guessing', () => {
    expect(readJobsRole({})).toBe('all');
    expect(readJobsRole({ TCG_JOBS_ROLE: ' Serve ' })).toBe('serve');
    expect(readJobsRole({ TCG_JOBS_ROLE: 'worker' })).toBe('worker');
    expect(() => readJobsRole({ TCG_JOBS_ROLE: 'workers' })).toThrow('TCG_JOBS_ROLE');
  });

  it('keeps jobs and start-up work off in isolated mode unless asked for', () => {
    const base = { TCG_ISOLATED: '1', TCG_ISOLATED_STORAGE: os.tmpdir() };
    expect(readIsolation(base as NodeJS.ProcessEnv).jobsEnabled).toBe(false);
    expect(readIsolation(base as NodeJS.ProcessEnv).startupTasksEnabled).toBe(false);
    // A worker role does not switch them back on.
    expect(
      readIsolation({ ...base, TCG_JOBS_ROLE: 'worker' } as NodeJS.ProcessEnv).jobsEnabled
    ).toBe(false);
  });
});
