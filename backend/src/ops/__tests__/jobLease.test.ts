import type { Database } from 'sqlite3';
import { acquireLease, getLease, releaseLease, renewLease } from '../jobLease';
import { closeDb, openOpsTestDb } from '../testSupport';

describe('job leases', () => {
  let db: Database;
  beforeEach(async () => {
    db = await openOpsTestDb();
  });
  afterEach(() => closeDb(db));

  const request = (holder: string, now: number) => ({
    jobName: 'ingest',
    holder,
    ttlMs: 1000,
    now,
  });

  it('gives a job to exactly one of two workers', async () => {
    const results = await Promise.all([
      acquireLease(db, request('worker-a', 100)),
      acquireLease(db, request('worker-b', 100)),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const winner = results[0] ? 'worker-a' : 'worker-b';
    expect((await getLease(db, 'ingest'))?.holder).toBe(winner);
  });

  it('does not hand over a live lease, and hands over an expired one', async () => {
    expect(await acquireLease(db, request('worker-a', 0))).toBe(true);
    expect(await acquireLease(db, request('worker-b', 999))).toBe(false);
    // Not renewed past its expiry: the crashed worker no longer blocks the job.
    expect(await acquireLease(db, request('worker-b', 1000))).toBe(true);
    expect(await renewLease(db, request('worker-a', 1001))).toBe(false);
  });

  it('keeps a renewed lease and frees a released one', async () => {
    expect(await acquireLease(db, request('worker-a', 0))).toBe(true);
    expect(await renewLease(db, request('worker-a', 900))).toBe(true);
    expect(await acquireLease(db, request('worker-b', 1500))).toBe(false);
    // Releasing someone else's lease does nothing.
    await releaseLease(db, 'ingest', 'worker-b');
    expect((await getLease(db, 'ingest'))?.holder).toBe('worker-a');
    await releaseLease(db, 'ingest', 'worker-a');
    expect(await acquireLease(db, request('worker-b', 1501))).toBe(true);
  });

  it('leases different jobs independently', async () => {
    expect(await acquireLease(db, request('worker-a', 0))).toBe(true);
    expect(
      await acquireLease(db, { jobName: 'scoring', holder: 'worker-b', ttlMs: 1000, now: 0 })
    ).toBe(true);
  });
});
