/**
 * Rate budgets and a circuit breaker for model calls. Both are in-process and
 * take an injected clock. Running out of budget is not an error: the caller
 * falls back to deterministic copy.
 */
import type { Clock } from './types';

export interface BudgetRule {
  limit: number;
  windowMs: number;
}

export type BudgetDecision =
  | { ok: true }
  | { ok: false; exhausted: 'scope' | 'global'; retryAfterMs: number };

export interface RateBudgetOptions {
  /** Calls allowed for one scope (one account, or the shared public scope). */
  perScope: BudgetRule;
  /** Calls allowed across every scope. */
  global: BudgetRule;
  clock?: Clock;
}

export class RateBudget {
  private readonly perScope: BudgetRule;
  private readonly global: BudgetRule;
  private readonly clock: Clock;
  private readonly scopeCalls = new Map<string, number[]>();
  private globalCalls: number[] = [];

  constructor(options: RateBudgetOptions) {
    this.perScope = options.perScope;
    this.global = options.global;
    this.clock = options.clock ?? Date.now;
  }

  private static live(calls: number[], now: number, windowMs: number): number[] {
    return calls.filter((at) => now - at < windowMs);
  }

  /** Spends one call if both the scope and the global window have room. */
  tryConsume(scope: string): BudgetDecision {
    const now = this.clock();
    this.globalCalls = RateBudget.live(this.globalCalls, now, this.global.windowMs);
    const scoped = RateBudget.live(this.scopeCalls.get(scope) ?? [], now, this.perScope.windowMs);

    if (scoped.length >= this.perScope.limit) {
      this.scopeCalls.set(scope, scoped);
      return {
        ok: false,
        exhausted: 'scope',
        retryAfterMs:
          this.perScope.limit > 0
            ? scoped[0] + this.perScope.windowMs - now
            : this.perScope.windowMs,
      };
    }
    if (this.globalCalls.length >= this.global.limit) {
      return {
        ok: false,
        exhausted: 'global',
        retryAfterMs:
          this.global.limit > 0
            ? this.globalCalls[0] + this.global.windowMs - now
            : this.global.windowMs,
      };
    }

    scoped.push(now);
    this.scopeCalls.set(scope, scoped);
    this.globalCalls.push(now);
    // Forget scopes that have gone quiet so the map cannot grow without bound.
    if (this.scopeCalls.size > 5_000) {
      for (const [key, calls] of this.scopeCalls) {
        if (RateBudget.live(calls, now, this.perScope.windowMs).length === 0) {
          this.scopeCalls.delete(key);
        }
      }
    }
    return { ok: true };
  }
}

/** Stops calling a provider that keeps failing, then lets one probe through. */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;

  constructor(
    private readonly threshold = 3,
    private readonly cooldownMs = 60_000,
    private readonly clock: Clock = Date.now
  ) {}

  isOpen(): boolean {
    if (this.openedAt === null) return false;
    if (this.clock() - this.openedAt >= this.cooldownMs) {
      // Half-open: allow a probe; one more failure reopens immediately.
      this.openedAt = null;
      this.failures = this.threshold - 1;
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.failures >= this.threshold) this.openedAt = this.clock();
  }
}
