import express from 'express';
import request from 'supertest';
import {
  AUTH_LIMIT,
  ISOLATED_AUTH_LIMIT,
  PASSWORD_CHANGE_LIMIT,
  authLimitFor,
  createAuthLimiter,
  createPasswordChangeLimiter,
  passwordChangeLimitFor,
} from '../rateLimiter';

function failingApp(limiter: express.RequestHandler) {
  const app = express();
  app.post('/login', limiter, (_req, res) => {
    res.status(401).json({ error: 'Invalid credentials' });
  });
  return app;
}

async function statuses(app: express.Express, count: number): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const res = await request(app).post('/login').send({});
    out.push(res.status);
  }
  return out;
}

describe('auth rate limits', () => {
  it('keeps the production budget when isolated mode is off', () => {
    expect(authLimitFor({})).toEqual({ windowMs: 15 * 60 * 1000, max: 5 });
    expect(authLimitFor({ TCG_ISOLATED: '0' })).toBe(AUTH_LIMIT);
    expect(passwordChangeLimitFor({ NODE_ENV: 'production' })).toBe(PASSWORD_CHANGE_LIMIT);
    expect(PASSWORD_CHANGE_LIMIT).toEqual({ windowMs: 60 * 60 * 1000, max: 3 });
  });

  it('relaxes only when isolated mode is on', () => {
    expect(authLimitFor({ TCG_ISOLATED: '1' })).toBe(ISOLATED_AUTH_LIMIT);
    expect(passwordChangeLimitFor({ TCG_ISOLATED: 'true' })).toBe(ISOLATED_AUTH_LIMIT);
  });

  it('answers 429 to the sixth failed sign-in in production', async () => {
    const codes = await statuses(failingApp(createAuthLimiter({})), 6);
    expect(codes.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(codes[5]).toBe(429);
  });

  it('lets repeated failing end-to-end runs through in isolated mode', async () => {
    const codes = await statuses(failingApp(createAuthLimiter({ TCG_ISOLATED: '1' })), 25);
    expect(codes.every((code) => code === 401)).toBe(true);
  });

  it('limits password changes to three an hour in production but not in isolated mode', async () => {
    const prod = await statuses(failingApp(createPasswordChangeLimiter({})), 4);
    expect(prod).toEqual([401, 401, 401, 429]);
    const isolated = await statuses(
      failingApp(createPasswordChangeLimiter({ TCG_ISOLATED: '1' })),
      10
    );
    expect(isolated.every((code) => code === 401)).toBe(true);
  });
});
