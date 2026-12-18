import type { Database } from 'sqlite3';
import { FakeClock } from '../clock';
import { acquireLease } from '../jobLease';
import { beginRun, listRuns, saveProgress } from '../jobLedger';
import type { JobDefinition } from '../jobRunner';
import { createScheduler } from '../scheduler';
import type { Schedule } from '../schedule';
import { closeDb, openOpsTestDb } from '../testSupport';

const NY = 'America/New_York';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

jest.setTimeout(30_000);

const nightly = (time: string): Schedule => ({ kind: 'wallClock', timeZone: NY, times: [time] });

describe('job scheduler', () => {
  let db: Database;
  let clock: FakeClock;
  let ran: string[];

  const job = (
    name: string,
    schedules: Schedule[],
    overrides: Partial<JobDefinition> = {}
  ): JobDefinition => ({
    name,
    kind: 'ingestion',
    description: name,
    schedules,
    catchUp: { policy: 'skip' },
    run: async () => {
      ran.push(`${name}@${new Date(clock.now()).toISOString()}`);
    },
    ...overrides,
  });

  const scheduler = (jobs: JobDefinition[], workerId = 'worker-a') =>
    createScheduler({ db, clock, workerId, jobs });

  /** Tick through fake time until `until` (every half minute unless told otherwise), letting jobs finish. */
  const runUntil = async (s: ReturnType<typeof scheduler>, until: string, stepMs = 30_000) => {
    const end = Date.parse(until);
    while (clock.now() < end) {
      await clock.advance(Math.min(stepMs, end - clock.now()));
      await s.tick();
      await s.idle();
    }
  };

  const ledger = async () =>
    (await listRuns(db, { limit: 500 }))
      .reverse()
      .map((r) => `${r.jobName} ${r.occurrenceKey} ${r.trigger} ${r.status}`);

  beforeEach(async () => {
    db = await openOpsTestDb();
    ran = [];
  });
  afterEach(() => closeDb(db));

  it('runs a job at its local time, once, and never on first sight of an old occurrence', async () => {
    clock = new FakeClock('2026-06-10T05:00:00Z'); // 01:00 in New York
    const s = scheduler([job('price-update', [nightly('02:00')])]);
    await s.tick();
    await s.idle();
    expect(ran).toEqual([]); // yesterday's 02:00 is not replayed on a first boot

    await runUntil(s, '2026-06-10T07:00:00Z');
    expect(ran).toEqual(['price-update@2026-06-10T06:00:00.000Z']);
    expect(await ledger()).toEqual(['price-update 2026-06-10T02:00 schedule succeeded']);

    await runUntil(s, '2026-06-11T07:00:00Z', 5 * MINUTE);
    expect(ran).toHaveLength(2);
    expect(ran[1]).toBe('price-update@2026-06-11T06:00:00.000Z');
  });

  it('lets only one of two schedulers run an occurrence', async () => {
    clock = new FakeClock('2026-06-10T05:59:30Z');
    const jobs = [job('price-update', [nightly('02:00')])];
    const a = scheduler(jobs, 'worker-a');
    const b = scheduler(jobs, 'worker-b');
    await Promise.all([a.tick(), b.tick()]); // both learn the schedule
    await clock.advance(30_000);
    await Promise.all([a.tick(), b.tick()]);
    await Promise.all([a.idle(), b.idle()]);
    expect(ran).toHaveLength(1);
    expect(await ledger()).toEqual(['price-update 2026-06-10T02:00 schedule succeeded']);
  });

  it('skips with a ledger note when the job is still running elsewhere', async () => {
    clock = new FakeClock('2026-06-10T05:59:30Z');
    const s = scheduler([job('price-update', [nightly('02:00')])]);
    await s.tick();
    await acquireLease(db, {
      jobName: 'price-update',
      holder: 'other-process/1',
      ttlMs: HOUR,
      now: clock.now(),
    });
    await runUntil(s, '2026-06-10T06:01:00Z');
    expect(ran).toEqual([]);
    expect(await ledger()).toEqual(['price-update 2026-06-10T02:00 schedule skipped']);
  });

  describe('missed schedules', () => {
    const boot = async (jobs: JobDefinition[], from: string, downUntil: string) => {
      clock = new FakeClock(from);
      const before = scheduler(jobs);
      await before.tick(); // the schedule is known before the outage
      await before.idle();
      clock.set(downUntil); // nothing ticks while the process is down
      const after = scheduler(jobs, 'worker-restarted');
      await after.tick();
      await after.idle();
      return after;
    };

    it('catches up once, late, inside the window', async () => {
      // Down from 01:00 to 09:00 New York time: 02:00 was missed by 7 hours.
      const s = await boot(
        [
          job('predictions', [nightly('02:00')], {
            catchUp: { policy: 'once', maxLatenessMs: 12 * HOUR },
          }),
        ],
        '2026-06-10T05:00:00Z',
        '2026-06-10T13:00:00Z'
      );
      expect(ran).toEqual(['predictions@2026-06-10T13:00:00.000Z']);
      expect(await ledger()).toEqual(['predictions 2026-06-10T02:00 catch_up succeeded']);
      // Later ticks do not run it again.
      await runUntil(s, '2026-06-10T14:00:00Z');
      expect(ran).toHaveLength(1);
    });

    it('runs one catch-up after several missed days, for the newest occurrence only', async () => {
      await boot(
        [
          job('predictions', [nightly('02:00')], {
            catchUp: { policy: 'once', maxLatenessMs: 12 * HOUR },
          }),
        ],
        '2026-06-10T05:00:00Z',
        '2026-06-13T08:00:00Z' // three nights missed; the last by two hours
      );
      expect(await ledger()).toEqual(['predictions 2026-06-13T02:00 catch_up succeeded']);
    });

    it('records a miss instead of running late when the window has passed', async () => {
      await boot(
        [
          job('predictions', [nightly('02:00')], {
            catchUp: { policy: 'once', maxLatenessMs: 2 * HOUR },
          }),
        ],
        '2026-06-10T05:00:00Z',
        '2026-06-10T13:00:00Z'
      );
      expect(ran).toEqual([]);
      expect(await ledger()).toEqual(['predictions 2026-06-10T02:00 schedule missed']);
    });

    it('records a miss for a job that is never run late', async () => {
      await boot(
        [job('long-scrape', [nightly('02:30')])],
        '2026-06-10T05:00:00Z',
        '2026-06-10T13:00:00Z'
      );
      expect(ran).toEqual([]);
      const [missed] = await listRuns(db);
      expect(missed).toMatchObject({ status: 'missed', occurrenceKey: '2026-06-10T02:30' });
      expect(missed.note).toContain('not run late');
    });

    it('replays a missed night in schedule order, one job at a time', async () => {
      const order: string[] = [];
      let active = 0;
      let overlapped = false;
      const tracked = (name: string, time: string) =>
        job(name, [nightly(time)], {
          catchUp: { policy: 'once', maxLatenessMs: 12 * HOUR },
          run: async () => {
            active += 1;
            overlapped = overlapped || active > 1;
            await new Promise((resolve) => setImmediate(resolve));
            order.push(name);
            active -= 1;
          },
        });
      // Declared out of order on purpose.
      await boot(
        [
          tracked('predictions', '03:00'),
          tracked('catalog-sync', '01:30'),
          tracked('price-update', '02:00'),
        ],
        '2026-06-10T05:00:00Z',
        '2026-06-10T13:00:00Z'
      );
      expect(order).toEqual(['catalog-sync', 'price-update', 'predictions']);
      expect(overlapped).toBe(false);
    });
  });

  describe('daylight saving', () => {
    it('runs the 02:00 job once on the night that hour is skipped', async () => {
      clock = new FakeClock('2026-03-08T05:00:00Z'); // midnight, before the jump
      const s = scheduler([job('price-update', [nightly('02:00')])]);
      await s.tick();
      await runUntil(s, '2026-03-08T12:00:00Z', 5 * MINUTE);
      // 02:00 does not exist; the job runs when the clocks jump to 03:00 EDT.
      expect(ran).toEqual(['price-update@2026-03-08T07:00:00.000Z']);
      await runUntil(s, '2026-03-09T12:00:00Z', 5 * MINUTE);
      expect(ran).toEqual([
        'price-update@2026-03-08T07:00:00.000Z',
        'price-update@2026-03-09T06:00:00.000Z',
      ]);
    });

    it('runs the 01:30 job once on the night that hour repeats', async () => {
      clock = new FakeClock('2026-11-01T04:00:00Z'); // midnight EDT
      const s = scheduler([job('catalog-sync', [nightly('01:30')])]);
      await s.tick();
      await runUntil(s, '2026-11-01T12:00:00Z', 5 * MINUTE);
      expect(ran).toEqual(['catalog-sync@2026-11-01T05:30:00.000Z']);
      await runUntil(s, '2026-11-02T12:00:00Z', 5 * MINUTE);
      // The next night is back on standard time: 01:30 EST is 06:30 UTC.
      expect(ran[1]).toBe('catalog-sync@2026-11-02T06:30:00.000Z');
      expect(ran).toHaveLength(2);
    });
  });

  describe('interval schedules', () => {
    const every10: Schedule = { kind: 'interval', everyMs: 10 * MINUTE, initialDelayMs: MINUTE };

    it('waits out the start-up delay, then repeats on the interval', async () => {
      clock = new FakeClock('2026-06-10T12:00:00Z');
      const s = scheduler([job('catch-up', [every10])]);
      await s.tick();
      await s.idle();
      expect(ran).toEqual([]);
      await runUntil(s, '2026-06-10T12:21:30Z');
      expect(ran).toEqual([
        'catch-up@2026-06-10T12:01:00.000Z',
        'catch-up@2026-06-10T12:11:00.000Z',
        'catch-up@2026-06-10T12:21:00.000Z',
      ]);
    });

    it('does not run again right after a restart when the last run was recent', async () => {
      clock = new FakeClock('2026-06-10T12:00:00Z');
      const first = scheduler([job('catch-up', [every10])]);
      await runUntil(first, '2026-06-10T12:02:00Z');
      expect(ran).toHaveLength(1);
      const restarted = scheduler([job('catch-up', [every10])], 'worker-restarted');
      await runUntil(restarted, '2026-06-10T12:10:30Z');
      expect(ran).toHaveLength(1);
      await runUntil(restarted, '2026-06-10T12:11:30Z');
      expect(ran).toHaveLength(2);
    });
  });

  describe('a worker that stopped mid-run', () => {
    const steps: string[] = [];
    const stepped = (catchUp: JobDefinition['catchUp']) =>
      job('price-update', [nightly('02:00')], {
        catchUp,
        run: async (ctx) => {
          for (const name of ['ingest', 'canonical', 'alerts']) {
            await ctx.step(name, async () => {
              steps.push(name);
            });
          }
        },
      });

    /** A run left 'running' by a process that died after finishing its first step. */
    const leaveHalfDone = async () => {
      const startedAt = clock.now();
      await acquireLease(db, {
        jobName: 'price-update',
        holder: 'dead/1',
        ttlMs: 30 * MINUTE,
        now: startedAt,
      });
      const runId = await beginRun(db, {
        jobName: 'price-update',
        occurrenceKey: '2026-06-10T02:00',
        trigger: 'schedule',
        workerId: 'dead',
        now: startedAt,
      });
      await saveProgress(db, runId, {
        counters: { seen: 500, changed: null, rejected: null, skipped: null },
        checkpoint: { completedSteps: ['ingest'] },
      });
      return runId;
    };

    beforeEach(() => {
      steps.length = 0;
      clock = new FakeClock('2026-06-10T06:00:00Z');
    });

    it('is marked abandoned once its lease expires and resumed from its checkpoint', async () => {
      const deadRunId = await leaveHalfDone();
      const s = scheduler(
        [stepped({ policy: 'once', maxLatenessMs: 12 * HOUR })],
        'worker-restarted'
      );

      await clock.advance(10 * MINUTE); // the dead worker's lease is still live
      await s.tick();
      await s.idle();
      expect(steps).toEqual([]);

      await clock.advance(30 * MINUTE);
      await s.tick();
      await s.idle();
      expect(steps).toEqual(['canonical', 'alerts']); // 'ingest' is not repeated

      const runs = (await listRuns(db)).reverse();
      expect(runs[0]).toMatchObject({
        id: deadRunId,
        status: 'abandoned',
        counters: { seen: 500 },
      });
      const resumed = runs.find((r) => r.trigger === 'resume')!;
      expect(resumed).toMatchObject({
        status: 'succeeded',
        resumesRunId: deadRunId,
        occurrenceKey: '2026-06-10T02:00',
        checkpoint: { completedSteps: ['ingest', 'canonical', 'alerts'] },
      });
      expect(runs[0].resumedByRunId).toBe(resumed.id);

      // It is resumed once, not on every tick.
      await clock.advance(MINUTE);
      await s.tick();
      await s.idle();
      expect(steps).toHaveLength(2);
    });

    it('is closed, not resumed, when the job is never run late', async () => {
      const deadRunId = await leaveHalfDone();
      const s = scheduler([stepped({ policy: 'skip' })], 'worker-restarted');
      await clock.advance(40 * MINUTE);
      await s.tick();
      await s.idle();
      expect(steps).toEqual([]);
      const [dead] = (await listRuns(db)).filter((r) => r.id === deadRunId);
      expect(dead).toMatchObject({
        status: 'abandoned',
        note: expect.stringContaining('Not resumed'),
      });
    });
  });

  it('rejects two jobs with the same name and malformed schedules', () => {
    clock = new FakeClock('2026-06-10T00:00:00Z');
    expect(() => scheduler([job('a', []), job('a', [])])).toThrow(/Duplicate job name/);
    expect(() => scheduler([job('a', [nightly('25:00')])])).toThrow(/Invalid schedule time/);
  });
});
