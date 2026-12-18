import type { Database } from 'sqlite3';
import { FakeClock, systemClock } from '../clock';
import { acquireLease, getLease } from '../jobLease';
import { getRun, listRuns, requestCancel } from '../jobLedger';
import { JobSkipped, runJob, type JobDefinition, type RunnerDeps } from '../jobRunner';
import { realNotificationsAllowed } from '../notificationGuard';
import { closeDb, openOpsTestDb } from '../testSupport';

const START = '2026-06-10T07:00:00Z';

const job = (overrides: Partial<JobDefinition> & Pick<JobDefinition, 'run'>): JobDefinition => ({
  name: 'ingest',
  kind: 'ingestion',
  description: 'test job',
  schedules: [],
  catchUp: { policy: 'skip' },
  ...overrides,
});

describe('job runner', () => {
  let db: Database;
  let clock: FakeClock;
  let deps: RunnerDeps;
  beforeEach(async () => {
    db = await openOpsTestDb();
    clock = new FakeClock(START);
    deps = { db, clock, workerId: 'worker-a' };
  });
  afterEach(() => closeDb(db));

  it('records start, end, status and the row counts a job reports', async () => {
    const outcome = await runJob(
      deps,
      job({
        run: async (ctx) => {
          ctx.count({ seen: 120, changed: 100 });
          ctx.count({ seen: 30, rejected: 2 });
          await clock.advance(5000);
          ctx.setResult({ runDate: '2026-06-10' });
        },
      }),
      { trigger: 'manual' }
    );
    expect(outcome.status).toBe('succeeded');
    const run = (await getRun(db, outcome.runId))!;
    expect(run).toMatchObject({
      jobName: 'ingest',
      trigger: 'manual',
      status: 'succeeded',
      attempt: 1,
      workerId: 'worker-a',
      startedAt: '2026-06-10T07:00:00.000Z',
      endedAt: '2026-06-10T07:00:05.000Z',
      // Nothing reported for skipped: unknown, not zero.
      counters: { seen: 150, changed: 100, rejected: 2, skipped: null },
      result: { runDate: '2026-06-10' },
      error: null,
    });
    expect(await getLease(db, 'ingest')).toBeNull();
  });

  it('leaves every counter unknown when a job reports nothing', async () => {
    const outcome = await runJob(deps, job({ run: async () => undefined }), { trigger: 'manual' });
    expect((await getRun(db, outcome.runId))!.counters).toEqual({
      seen: null,
      changed: null,
      rejected: null,
      skipped: null,
    });
  });

  it('does not run a job another worker holds, and says so in the ledger', async () => {
    await acquireLease(db, {
      jobName: 'ingest',
      holder: 'worker-b/x',
      ttlMs: 60_000,
      now: clock.now(),
    });
    const run = jest.fn(async () => undefined);
    const outcome = await runJob(deps, job({ run }), { trigger: 'schedule', occurrenceKey: 'k1' });
    expect(run).not.toHaveBeenCalled();
    expect(outcome.status).toBe('skipped');
    expect(await getRun(db, outcome.runId)).toMatchObject({
      status: 'skipped',
      occurrenceKey: 'k1',
      note: expect.stringContaining('worker-b/x'),
    });
    // The other worker's lease is untouched.
    expect((await getLease(db, 'ingest'))?.holder).toBe('worker-b/x');
  });

  it('retries with doubling backoff and resumes from the step that failed', async () => {
    const calls: string[] = [];
    let failures = 2;
    const definition = job({
      retry: { maxAttempts: 4, baseDelayMs: 60_000, maxDelayMs: 600_000 },
      run: async (ctx) => {
        await ctx.step('download', async () => {
          calls.push('download');
          ctx.count({ seen: 10 });
        });
        await ctx.step('write', async () => {
          calls.push('write');
          if (failures > 0) {
            failures -= 1;
            throw new Error('provider unavailable');
          }
          ctx.count({ changed: 10 });
        });
      },
    });

    const pending = runJob(deps, definition, { trigger: 'schedule', occurrenceKey: 'k1' });
    await clock.whenSleeping();
    expect(calls).toEqual(['download', 'write']);
    await clock.advance(59_000);
    expect(calls).toEqual(['download', 'write']); // still waiting out the first delay
    await clock.advance(1_000);
    await clock.whenSleeping();
    expect(calls).toEqual(['download', 'write', 'write']);
    await clock.advance(119_000);
    expect(calls).toHaveLength(3); // the second delay is twice the first
    await clock.advance(1_000);
    const outcome = await pending;

    expect(outcome).toMatchObject({ status: 'succeeded', attempts: 3 });
    // The finished step ran once; only the failed step was repeated.
    expect(calls).toEqual(['download', 'write', 'write', 'write']);
    const runs = (await listRuns(db)).reverse();
    expect(runs.map((r) => [r.attempt, r.status, r.error])).toEqual([
      [1, 'failed', 'provider unavailable'],
      [2, 'failed', 'provider unavailable'],
      [3, 'succeeded', null],
    ]);
    expect(runs[0].note).toBe('Retrying in 60s.');
    expect(runs[1].note).toBe('Retrying in 120s.');
    expect(runs[2].checkpoint).toEqual({ completedSteps: ['download', 'write'] });
    expect(runs[2].resumesRunId).toBe(runs[1].id);
    expect(await getLease(db, 'ingest')).toBeNull();
  });

  it('stops retrying after the last attempt and keeps the error', async () => {
    const definition = job({
      retry: { maxAttempts: 2, baseDelayMs: 1000, maxDelayMs: 1000 },
      run: async () => {
        throw new Error('still down');
      },
    });
    const pending = runJob(deps, definition, { trigger: 'manual' });
    await clock.whenSleeping();
    await clock.advance(1000);
    const outcome = await pending;
    expect(outcome).toMatchObject({ status: 'failed', attempts: 2 });
    expect((await getRun(db, outcome.runId))!.error).toBe('still down');
  });

  it('cancels a running job at the next step boundary', async () => {
    const reached: string[] = [];
    let release!: () => void;
    let started!: () => void;
    const inStepOne = new Promise<void>((resolve) => {
      started = resolve;
    });
    const definition = job({
      leaseTtlMs: 30_000,
      run: async (ctx) => {
        await ctx.step('one', async () => {
          reached.push('one');
          await new Promise<void>((resolve) => {
            release = resolve;
            started();
          });
        });
        await ctx.step('two', async () => {
          reached.push('two');
        });
      },
    });
    const pending = runJob(deps, definition, { trigger: 'manual' });
    await inStepOne;
    const [running] = await listRuns(db, { status: 'running' });
    expect(await requestCancel(db, running.id)).toBe(true);
    await clock.advance(10_000); // a heartbeat sees the flag
    release();
    const outcome = await pending;

    expect(outcome.status).toBe('cancelled');
    expect(reached).toEqual(['one']);
    expect(await getRun(db, outcome.runId)).toMatchObject({
      status: 'cancelled',
      cancelRequested: true,
      checkpoint: { completedSteps: ['one'] },
    });
    // A finished run cannot be cancelled.
    expect(await requestCancel(db, outcome.runId)).toBe(false);
  });

  it('cancels a pending retry', async () => {
    const run = jest.fn(async () => {
      throw new Error('down');
    });
    const pending = runJob(
      deps,
      job({ retry: { maxAttempts: 3, baseDelayMs: 60_000, maxDelayMs: 60_000 }, run }),
      { trigger: 'manual' }
    );
    await clock.whenSleeping();
    const [failed] = await listRuns(db, { status: 'failed' });
    expect(await requestCancel(db, failed.id)).toBe(true);
    await clock.advance(60_000);
    expect(await pending).toMatchObject({ status: 'cancelled', attempts: 1 });
    expect(run).toHaveBeenCalledTimes(1);
    expect((await getRun(db, failed.id))!.note).toBe('Retry cancelled.');
  });

  it('records a job that had nothing to do as skipped, without retrying', async () => {
    const run = jest.fn(async () => {
      throw new JobSkipped('already completed');
    });
    const outcome = await runJob(
      deps,
      job({ retry: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 1 }, run }),
      { trigger: 'schedule' }
    );
    expect(outcome).toMatchObject({ status: 'skipped', attempts: 1 });
    expect((await getRun(db, outcome.runId))!.note).toBe('already completed');
  });

  describe('notifications', () => {
    it('never sends on a simulated clock, with a seed, or in the test environment', async () => {
      expect(realNotificationsAllowed(clock, { NODE_ENV: 'production' })).toEqual({
        allowed: false,
        reason: 'simulated clock',
      });
      expect(realNotificationsAllowed(systemClock, { TCG_TEST_SEED: '42' }).allowed).toBe(false);
      expect(realNotificationsAllowed(systemClock, { TCG_FAKE_NOW: START }).allowed).toBe(false);
      expect(realNotificationsAllowed(systemClock, { NODE_ENV: 'test' }).allowed).toBe(false);
      expect(realNotificationsAllowed(systemClock, { NODE_ENV: 'production' })).toEqual({
        allowed: true,
      });
    });

    it('does not call the sender from a job on a fake clock and marks the run', async () => {
      const send = jest.fn(async () => undefined);
      const outcome = await runJob(
        { ...deps, env: { NODE_ENV: 'production' } },
        job({
          run: async (ctx) => {
            expect(await ctx.notify('price alert email', send)).toBe(false);
          },
        }),
        { trigger: 'manual' }
      );
      expect(send).not.toHaveBeenCalled();
      expect(await getRun(db, outcome.runId)).toMatchObject({
        status: 'succeeded',
        notificationsSuppressed: true,
      });
    });

    it('does not call the sender on real time when a test seed is set', async () => {
      const send = jest.fn(async () => undefined);
      await runJob(
        {
          db,
          clock: systemClock,
          workerId: 'w',
          env: { NODE_ENV: 'production', TCG_TEST_SEED: '7' },
        },
        job({ run: async (ctx) => void (await ctx.notify('email', send)) }),
        { trigger: 'manual' }
      );
      expect(send).not.toHaveBeenCalled();
    });

    it('calls the sender on real time with no seed', async () => {
      const send = jest.fn(async () => undefined);
      const outcome = await runJob(
        { db, clock: systemClock, workerId: 'w', env: { NODE_ENV: 'production' } },
        job({ run: async (ctx) => void (await ctx.notify('email', send)) }),
        { trigger: 'manual' }
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect((await getRun(db, outcome.runId))!.notificationsSuppressed).toBe(false);
    });
  });
});
