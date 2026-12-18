/**
 * The only source of time for the job system. Scheduling, leases, backoff and
 * the ledger all read this, so a test can drive years of schedule in
 * milliseconds and so anything that must not happen on simulated time (real
 * notifications) can ask whether the clock is real.
 */
export interface Clock {
  /** Milliseconds since the Unix epoch. */
  now(): number;
  /** False for any simulated clock. */
  readonly isReal: boolean;
  sleep(ms: number): Promise<void>;
  /** Repeats until the returned function is called. */
  every(ms: number, fn: () => void | Promise<void>): () => void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  isReal: true,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  every: (ms, fn) => {
    const timer = setInterval(() => void fn(), ms);
    return () => clearInterval(timer);
  },
};

interface FakeTimer {
  id: number;
  at: number;
  everyMs: number | null;
  fire: () => void | Promise<void>;
}

/**
 * A clock that only moves when told to. `advance` fires every timer that
 * falls due, in time order, and waits for each callback before moving on, so
 * a test reads like a timeline. Work a callback starts without returning it
 * is not waited for: wait on the work itself (or `whenSleeping`).
 */
export class FakeClock implements Clock {
  readonly isReal = false;
  private current: number;
  private timers: FakeTimer[] = [];
  private nextId = 1;
  private sleepWaiters: Array<() => void> = [];

  constructor(start: number | string) {
    this.current = typeof start === 'string' ? Date.parse(start) : start;
    if (!Number.isFinite(this.current)) throw new Error(`Invalid fake clock start: ${start}`);
  }

  now(): number {
    return this.current;
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.timers.push({
        id: this.nextId++,
        at: this.current + Math.max(0, ms),
        everyMs: null,
        fire: resolve,
      });
      this.sleepWaiters.splice(0).forEach((wake) => wake());
    });
  }

  /**
   * Resolves once some code is waiting in `sleep` (at once if it already is).
   * Lets a test wait for "the job is now backing off" instead of guessing how
   * long the database work before it takes.
   */
  whenSleeping(): Promise<void> {
    if (this.timers.some((timer) => timer.everyMs == null)) return Promise.resolve();
    return new Promise((resolve) => this.sleepWaiters.push(resolve));
  }

  every(ms: number, fn: () => void | Promise<void>): () => void {
    if (!(ms > 0)) throw new Error('interval must be positive');
    const id = this.nextId++;
    this.timers.push({ id, at: this.current + ms, everyMs: ms, fire: fn });
    return () => {
      this.timers = this.timers.filter((timer) => timer.id !== id);
    };
  }

  set(time: number | string): void {
    const target = typeof time === 'string' ? Date.parse(time) : time;
    if (target < this.current) throw new Error('a fake clock cannot go backwards');
    this.current = target;
  }

  /** Let promise chains started by the last callback run to completion. */
  private static async settle(): Promise<void> {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  }

  async advance(ms: number): Promise<void> {
    const target = this.current + ms;
    for (;;) {
      const due = this.timers
        .filter((timer) => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.current = Math.max(this.current, due.at);
      if (due.everyMs == null) this.timers = this.timers.filter((timer) => timer.id !== due.id);
      else due.at += due.everyMs;
      await due.fire();
      await FakeClock.settle();
    }
    this.current = target;
    await FakeClock.settle();
  }
}
