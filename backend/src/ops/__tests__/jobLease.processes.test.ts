/**
 * The lease as two processes see it: separate connections to one database
 * file (the API and the worker), racing for the same job at the same instant.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import sqlite3 from 'sqlite3';
import { opsMigrations } from '../../db/migrationModules/ops';
import { acquireLease, getLease, releaseLease } from '../jobLease';
import { closeDb } from '../testSupport';

const NOW = Date.parse('2026-12-18T07:00:00Z');

const openFile = (file: string): Promise<sqlite3.Database> =>
  new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, (err) => {
      if (err) return reject(err);
      db.configure('busyTimeout', 5000);
      db.exec('PRAGMA journal_mode = WAL', (e) => (e ? reject(e) : resolve(db)));
    });
  });

describe('job leases across connections', () => {
  let dir: string;
  let api: sqlite3.Database;
  let worker: sqlite3.Database;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcg-lease-'));
    const file = path.join(dir, 'ops.db');
    api = await openFile(file);
    for (const migration of opsMigrations) await migration.up(api);
    worker = await openFile(file);
  });
  afterEach(async () => {
    await closeDb(api);
    await closeDb(worker);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('gives a job to exactly one holder when many race at the same instant', async () => {
    const attempts = Array.from({ length: 24 }, (_, i) => ({
      db: i % 2 === 0 ? api : worker,
      holder: `${i % 2 === 0 ? 'api' : 'worker'}/${i}`,
    }));
    const results = await Promise.all(
      attempts.map(({ db, holder }) =>
        acquireLease(db, { jobName: 'daily-price-update', holder, ttlMs: 60_000, now: NOW })
      )
    );
    const winners = attempts.filter((_, i) => results[i]);
    expect(winners).toHaveLength(1);
    // Both processes agree on who holds it.
    const seenByApi = await getLease(api, 'daily-price-update');
    const seenByWorker = await getLease(worker, 'daily-price-update');
    expect(seenByApi?.holder).toBe(winners[0].holder);
    expect(seenByWorker?.holder).toBe(winners[0].holder);
  });

  it('hands the job to the other process only after release or expiry', async () => {
    const lease = { jobName: 'predictions', ttlMs: 60_000 };
    expect(await acquireLease(api, { ...lease, holder: 'api/1', now: NOW })).toBe(true);
    expect(await acquireLease(worker, { ...lease, holder: 'worker/1', now: NOW + 59_999 })).toBe(
      false
    );
    expect(await acquireLease(worker, { ...lease, holder: 'worker/1', now: NOW + 60_000 })).toBe(
      true
    );
    await releaseLease(worker, 'predictions', 'worker/1');
    expect(await acquireLease(api, { ...lease, holder: 'api/2', now: NOW + 60_001 })).toBe(true);
  });
});
