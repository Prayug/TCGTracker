import type express from 'express';
import request from 'supertest';
import { bootApp, closeDatabase, createActor, type Actor } from '../../security/testing/appHarness';

/**
 * The binder (draft) routes cap what a request can store: an oversized name,
 * page count, page size or note is a 400, an ordinary draft is still created
 * and renamed. The whole route tree on in-memory SQLite; invented accounts.
 */

let app: express.Express;
let owner: Actor;

beforeAll(async () => {
  app = await bootApp();
  owner = await createActor('binder-caps-owner');
}, 600_000);

afterAll(async () => {
  await closeDatabase();
});

describe('binder size caps', () => {
  it('refuses an oversized draft and still creates an ordinary one', async () => {
    const huge = await request(app)
      .post('/api/binders')
      .set(owner.auth)
      .send({ name: 'x'.repeat(200_000), pages: 100_000, slotsPerPage: 1_000 });
    expect(huge.status).toBe(400);

    for (const oversized of [
      { pages: 100_000 },
      { slotsPerPage: 1_000 },
      { themeDescription: 't'.repeat(5_000) },
      { constraintsJson: 'c'.repeat(50_000) },
      {
        slots: [{ pageNumber: 1, slotPosition: 0, cardId: 'swsh7-215', notes: 'n'.repeat(5_000) }],
      },
    ]) {
      const res = await request(app)
        .post('/api/binders')
        .set(owner.auth)
        .send({ name: 'Evolving Skies', ...oversized });
      expect(res.status).toBe(400);
    }

    const normal = await request(app)
      .post('/api/binders')
      .set(owner.auth)
      .send({
        name: 'Evolving Skies: what $50.00 buys, cheapest first',
        game: 'pokemon',
        pages: 4,
        slotsPerPage: 9,
        themeDescription: 'Master set (237 numbered cards): 12 of 237 owned',
        slots: [{ pageNumber: 1, slotPosition: 0, cardId: 'swsh7-215', cardSnapshot: '{}' }],
      });
    expect(normal.status).toBe(201);
  });

  it('caps a rename the same way', async () => {
    const created = await request(app)
      .post('/api/binders')
      .set(owner.auth)
      .send({ name: 'Fusion Strike', pages: 2, slotsPerPage: 9 })
      .expect(201);
    const id = created.body.binder.id;

    const huge = await request(app)
      .put(`/api/binders/${id}`)
      .set(owner.auth)
      .send({ name: 'x'.repeat(200_000), pages: 100_000, slots_per_page: 1_000 });
    expect(huge.status).toBe(400);

    const renamed = await request(app)
      .put(`/api/binders/${id}`)
      .set(owner.auth)
      .send({ name: 'Fusion Strike binder', pages: 3 });
    expect(renamed.status).toBe(200);
    expect(renamed.body.binder).toMatchObject({ name: 'Fusion Strike binder', pages: 3 });
  });
});
