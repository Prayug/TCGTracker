/**
 * A tighter budget for the one unauthenticated endpoint that computes on
 * request: POST /api/portfolio/history/device replays up to 2,000 lots over up
 * to 365 days for a guest. It is bounded and cached, but the general /api
 * limiter alone would let one address keep a core busy, so it gets its own
 * per-address budget on top of that limiter.
 */
import rateLimit from 'express-rate-limit';
import { isIsolatedEnv } from '../isolated/isolation';
import type { LimiterBudget } from '../middleware/rateLimiter';

/** Production budget: a guest moving between ranges stays well inside it. */
export const DEVICE_HISTORY_LIMIT: LimiterBudget = { windowMs: 60 * 1000, max: 30 };

/** Isolated dev/test mode only: end-to-end suites replay history many times a minute. */
export const ISOLATED_DEVICE_HISTORY_LIMIT: LimiterBudget = { windowMs: 60 * 1000, max: 1000 };

export function deviceHistoryLimitFor(envVars: NodeJS.ProcessEnv = process.env): LimiterBudget {
  return isIsolatedEnv(envVars) ? ISOLATED_DEVICE_HISTORY_LIMIT : DEVICE_HISTORY_LIMIT;
}

export function createDeviceHistoryLimiter(envVars: NodeJS.ProcessEnv = process.env) {
  return rateLimit({
    ...deviceHistoryLimitFor(envVars),
    message: { error: 'Too many history requests from this address, please wait a minute.' },
    standardHeaders: true,
    legacyHeaders: false,
    // Only the computing POST counts; nothing else lives under this path.
    skip: (req) => req.method !== 'POST',
  });
}
