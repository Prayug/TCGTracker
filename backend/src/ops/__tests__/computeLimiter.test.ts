import express from 'express';
import request from 'supertest';
import {
  createDeviceHistoryLimiter,
  DEVICE_HISTORY_LIMIT,
  deviceHistoryLimitFor,
  ISOLATED_DEVICE_HISTORY_LIMIT,
} from '../computeLimiter';

/** Mounted the way routes.ts mounts it: in front of the portfolio router. */
const appWith = (envVars: NodeJS.ProcessEnv) => {
  const app = express();
  const computed = jest.fn();
  app.use('/api/portfolio/history/device', createDeviceHistoryLimiter(envVars));
  const portfolio = express.Router();
  portfolio.post('/history/device', (_req, res) => {
    computed();
    res.json({ ok: true });
  });
  portfolio.get('/history', (_req, res) => res.json({ ok: true }));
  app.use('/api/portfolio', portfolio);
  return { app, computed };
};

describe('device history limiter', () => {
  it('uses the production budget unless the process is isolated', () => {
    expect(deviceHistoryLimitFor({})).toBe(DEVICE_HISTORY_LIMIT);
    expect(deviceHistoryLimitFor({ TCG_ISOLATED: '1' })).toBe(ISOLATED_DEVICE_HISTORY_LIMIT);
    expect(DEVICE_HISTORY_LIMIT.max).toBeLessThan(ISOLATED_DEVICE_HISTORY_LIMIT.max);
  });

  it('refuses the request after the budget, before any work is done', async () => {
    const { app, computed } = appWith({});
    for (let i = 0; i < DEVICE_HISTORY_LIMIT.max; i += 1) {
      await request(app).post('/api/portfolio/history/device').send({}).expect(200);
    }
    const refused = await request(app).post('/api/portfolio/history/device').send({});
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatch(/too many history requests/i);
    expect(refused.headers['ratelimit-limit']).toBe(String(DEVICE_HISTORY_LIMIT.max));
    expect(computed).toHaveBeenCalledTimes(DEVICE_HISTORY_LIMIT.max);
  });

  it('leaves the signed-in history and other portfolio routes alone', async () => {
    const { app } = appWith({});
    for (let i = 0; i < DEVICE_HISTORY_LIMIT.max; i += 1) {
      await request(app).post('/api/portfolio/history/device').send({});
    }
    await request(app).post('/api/portfolio/history/device').send({}).expect(429);
    await request(app).get('/api/portfolio/history').expect(200);
  });
});
