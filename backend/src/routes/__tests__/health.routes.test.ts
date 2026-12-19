import type express from 'express';
import request from 'supertest';

/**
 * /api/health on the real route tree: when the price-store check throws, the
 * probe answers a fixed message and the raw error (SQL, file paths) stays in
 * the log. The freshness read is mocked; nothing reaches a network.
 */

const mockFreshness = jest.fn();

jest.mock('../../services/dataFetcher', () => ({
  ...jest.requireActual('../../services/dataFetcher'),
  getPriceFreshness: (...args: unknown[]) => mockFreshness(...args),
  maybeRecoverStalePrices: jest.fn(),
}));

import { bootApp, closeDatabase } from '../../security/testing/appHarness';
import { logger } from '../../utils/logger';

let app: express.Express;

beforeAll(async () => {
  app = await bootApp();
}, 600_000);

afterAll(async () => {
  await closeDatabase();
});

describe('GET /api/health', () => {
  it('answers a failed price-store check with a fixed message and logs the detail', async () => {
    const logged = jest.spyOn(logger, 'error').mockImplementation(() => logger);
    mockFreshness.mockRejectedValueOnce(
      new Error('SQLITE_ERROR: no such table: price_history at /srv/data/tcg.db')
    );
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.prices).toEqual({ error: 'Price store check failed' });
    expect(JSON.stringify(res.body)).not.toMatch(/SQLITE|price_history|\/srv/);
    expect(logged).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ error: expect.stringContaining('SQLITE_ERROR') })
    );
    logged.mockRestore();
  });
});
