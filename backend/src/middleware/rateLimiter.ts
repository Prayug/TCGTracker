import rateLimit from 'express-rate-limit';
import { Request } from 'express';
import { env } from '../config/env';
import { isIsolatedEnv } from '../isolated/isolation';

function isCaptureSessionsPath(req: Request): boolean {
  const url = req.originalUrl || req.url || '';
  return url.includes('/api/capture-sessions');
}

function isEbayNotificationPath(req: Request): boolean {
  const url = req.originalUrl || req.url || '';
  return url.includes('/api/ebay/marketplace-account-deletion');
}

function isDealsReadPath(req: Request): boolean {
  if (req.method !== 'GET') return false;
  const url = req.originalUrl || req.url || '';
  return url.includes('/api/deals');
}

function isInsightsRunStatusPath(req: Request): boolean {
  if (req.method !== 'GET') return false;
  const url = req.originalUrl || req.url || '';
  return url.includes('/run-status');
}

// General API rate limiter
export const apiLimiter = rateLimit({
  windowMs: env.rateLimit.windowMs,
  max: env.rateLimit.maxRequests,
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  // Phone QR capture polls every couple seconds from desktop + phone; don't
  // burn the global budget on that relay traffic. Deal reads poll while a
  // marketplace crawl is running and must not share the 100/15min bucket.
  skip: (req) =>
    isCaptureSessionsPath(req) ||
    isEbayNotificationPath(req) ||
    isDealsReadPath(req) ||
    isInsightsRunStatusPath(req),
});

/** Generous limiter for phone↔desktop capture relay (poll + image upload). */
export const captureSessionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 240,
  message: 'Too many capture-session requests, please wait a moment.',
  standardHeaders: true,
  legacyHeaders: false,
});

export interface LimiterBudget {
  windowMs: number;
  max: number;
}

/** Production budgets. These are the limits real users get. */
export const AUTH_LIMIT: LimiterBudget = { windowMs: 15 * 60 * 1000, max: 5 };
export const PASSWORD_CHANGE_LIMIT: LimiterBudget = { windowMs: 60 * 60 * 1000, max: 3 };

/**
 * Isolated dev/test mode only (TCG_ISOLATED=1, loopback, disposable users):
 * end-to-end suites fail sign-ins on purpose against one long-lived local API,
 * and the production budget turned those runs into 429s.
 */
export const ISOLATED_AUTH_LIMIT: LimiterBudget = { windowMs: 60 * 1000, max: 1000 };

export function authLimitFor(envVars: NodeJS.ProcessEnv = process.env): LimiterBudget {
  return isIsolatedEnv(envVars) ? ISOLATED_AUTH_LIMIT : AUTH_LIMIT;
}

export function passwordChangeLimitFor(envVars: NodeJS.ProcessEnv = process.env): LimiterBudget {
  return isIsolatedEnv(envVars) ? ISOLATED_AUTH_LIMIT : PASSWORD_CHANGE_LIMIT;
}

/** Strict limiter for sign-in, registration and verification; failed attempts count. */
export function createAuthLimiter(envVars: NodeJS.ProcessEnv = process.env) {
  return rateLimit({
    ...authLimitFor(envVars),
    message: 'Too many authentication attempts, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
  });
}

/** Very strict limiter for password change; every attempt counts. */
export function createPasswordChangeLimiter(envVars: NodeJS.ProcessEnv = process.env) {
  return rateLimit({
    ...passwordChangeLimitFor(envVars),
    message: 'Too many password change attempts, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
  });
}

export const authLimiter = createAuthLimiter();
export const passwordChangeLimiter = createPasswordChangeLimiter();
