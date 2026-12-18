import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { env } from '../../config/env';
import { getDb } from '../../db/database';
import { pricingMigrations } from '../../db/migrationModules/pricing';
import { quarantineMapping } from '../../pricing/mappingQuarantine';
import { createQuotesRouter } from '../quotes';

/**
 * The quarantine review queue names provider products and the evidence held
 * against them. Reading it is for admins, like changing it. Ids are invented.
 */

const run = (sql: string): Promise<void> =>
  new Promise((resolve, reject) => getDb().run(sql, (err) => (err ? reject(err) : resolve())));

const token = (username: string): string =>
  jwt.sign({ id: 7, email: `${username}@example.test`, username }, env.jwt.secret);

const app = express();
app.use(express.json());
app.use('/api/quotes', createQuotesRouter({ now: () => new Date('2026-12-18T20:00:00Z') }));

beforeAll(async () => {
  await run('DROP TABLE IF EXISTS pricing_mapping_quarantine');
  for (const migration of pricingMigrations) await migration.up(getDb());
  await quarantineMapping({
    uniqueIdentifier: 'tst1|215|emberfoxvmax|reverseholofoil',
    reason: 'shares a provider product with the holofoil',
    evidence: { sharedWith: 'tst1|215|emberfoxvmax|holofoil' },
    actor: 'test',
    at: '2026-12-18T20:00:00.000Z',
  });
});

afterAll(async () => {
  await run('DROP TABLE IF EXISTS pricing_mapping_quarantine');
  await new Promise<void>((resolve) => getDb().close(() => resolve()));
});

describe('GET /api/quotes/quarantine', () => {
  it('refuses a caller with no session', async () => {
    const res = await request(app).get('/api/quotes/quarantine');
    expect(res.status).toBe(401);
    expect(res.body.data).toBeUndefined();
  });

  it('refuses a signed-in collector who is not the admin', async () => {
    const res = await request(app)
      .get('/api/quotes/quarantine')
      .set('Authorization', `Bearer ${token(`${env.admin.username}-not`)}`);
    expect(res.status).toBe(403);
    expect(res.body.data).toBeUndefined();
  });

  it('refuses a token signed with another secret, even with the admin name', async () => {
    const forged = jwt.sign(
      { id: 1, email: 'x@example.test', username: env.admin.username },
      'not-the-server-secret-but-long-enough'
    );
    const res = await request(app)
      .get('/api/quotes/quarantine')
      .set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(401);
  });

  it('lists the queue for the admin', async () => {
    const res = await request(app)
      .get('/api/quotes/quarantine')
      .query({ status: 'quarantined' })
      .set('Authorization', `Bearer ${token(env.admin.username)}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      uniqueIdentifier: 'tst1|215|emberfoxvmax|reverseholofoil',
      status: 'quarantined',
    });
  });
});
