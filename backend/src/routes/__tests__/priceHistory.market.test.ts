import express from 'express';
import request from 'supertest';
import {
  createMoverSchema,
  makeBook,
  writeGenuineDays,
  writeOnePieceDay,
  writeRawDay,
  type PriceBook,
} from '../../test/moverFixtures';
import { ensureMarketWarm, resetMarketWarmForTests } from '../../services/moneyFlowService';
import { marketJobsIdle, resetMoverSummariesForTests } from '../../services/moverSummaryService';
import priceHistoryRouter from '../priceHistory';

jest.setTimeout(120_000);

const END = '2026-03-20';
const app = express().use('/api/prices', priceHistoryRouter);
const get = (path: string) => request(app).get(`/api/prices${path}`);

async function settle() {
  await ensureMarketWarm();
  await marketJobsIdle();
}

/** Ask until the summary is built, as the client does. */
async function poll(path: string) {
  for (let i = 0; i < 50; i += 1) {
    const response = await get(path);
    if (response.status !== 202) return response;
    await marketJobsIdle();
  }
  throw new Error(`still computing: ${path}`);
}

beforeAll(async () => {
  resetMoverSummariesForTests();
  resetMarketWarmForTests();
  await createMoverSchema();
  await writeGenuineDays(
    (date: string, book: PriceBook) => writeRawDay('tcgdex', date, book),
    makeBook('test1', 60, 7),
    END,
    20,
    100
  );
  await writeGenuineDays(writeOnePieceDay, makeBook('OP-01::OP01', 40, 21), END, 20, 300);
});

afterAll(settle);

describe('market endpoints', () => {
  it('answers movers per game, each with its own dated market state', async () => {
    const pokemon = await poll('/top-movers?days=7&limit=50&game=pokemon');
    const onePiece = await poll('/top-movers?days=7&limit=50&game=onepiece');
    expect(pokemon.status).toBe(200);
    expect(onePiece.status).toBe(200);
    expect(pokemon.body.game).toBe('pokemon');
    expect(onePiece.body.game).toBe('onepiece');
    expect(pokemon.body.market.freshness.asOfDate).toBe(END);
    expect(onePiece.body.market.freshness.asOfDate).toBe(END);
    expect(pokemon.body.market.dataVersion).not.toBe(onePiece.body.market.dataVersion);
    expect(pokemon.body.market.counts.denominator).toBeGreaterThan(0);
    expect(pokemon.headers['cache-control']).toContain('must-revalidate');
    const names = (body: { gainers: Array<{ productId: string }> }) =>
      body.gainers.map((g) => g.productId).join();
    expect(names(pokemon.body)).not.toBe(names(onePiece.body));
  });

  it('builds the other windows behind the first request, so they answer at once', async () => {
    await poll('/top-movers?days=7&game=pokemon');
    await settle();
    for (const days of [1, 30, 90]) {
      const response = await get(`/top-movers?days=${days}&game=pokemon`);
      expect(response.status).toBe(200);
      expect(response.body.days).toBe(days);
      expect(response.body.market.status).not.toBe('computing');
    }
    const overview = await get('/money-flow?days=30&game=pokemon');
    expect(overview.status).toBe(200);
    expect(overview.body.market.status).not.toBe('computing');
  });

  it('answers an unknown game as unsupported, not as an empty market', async () => {
    for (const path of ['/top-movers?game=digimon', '/top-slab-movers?game=digimon']) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.body.market.status).toBe('unsupported');
      expect(response.body.gainers).toEqual([]);
    }
    const overview = await get('/money-flow?days=7&game=onepiece');
    expect(overview.status).toBe(200);
    expect(overview.body.market.status).toBe('unsupported');
    expect(overview.body.headline).toBeUndefined();
  });

  it('never reads a malformed game as Pokémon', async () => {
    // A repeated parameter arrives as a list: it names no game this service knows.
    for (const path of [
      '/top-movers?game=pokemon&game=onepiece',
      '/top-slab-movers?game=pokemon&game=onepiece',
      '/money-flow?days=7&game=pokemon&game=onepiece',
      '/money-flow?days=7&game=POKEMON',
    ]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.body.market.status).toBe('unsupported');
      expect(response.body.headline).toBeUndefined();
    }
    // Only a missing game defaults.
    const defaulted = await poll('/top-movers?days=7');
    expect(defaulted.body.game).toBe('pokemon');
  });

  it('snaps an off-menu window to a stored one and says which', async () => {
    const response = await poll('/top-movers?days=14&limit=9999&game=pokemon');
    expect(response.status).toBe(200);
    expect([7, 30]).toContain(response.body.days);
    expect(response.body.market.window.requestedDays).toBe(response.body.days);
    expect(response.body.gainers.length).toBeLessThanOrEqual(50);
    const junk = await poll('/top-movers?days=abc&limit=-3&minPrice=nope&game=pokemon');
    expect(junk.status).toBe(200);
    expect(junk.body.days).toBe(7);
    expect(junk.body.market.floor.requestedMinPrice).toBeNull();
  });

  it('serves the Pokémon overview with the state of both price bases', async () => {
    const response = await poll('/money-flow?days=7&game=pokemon');
    expect(response.status).toBe(200);
    expect(response.body.game).toBe('pokemon');
    expect(response.body.headline).toBeDefined();
    expect(response.body.market.bases.raw.freshness.asOfDate).toBe(END);
    expect(response.body.market.dataVersion).toEqual(expect.any(String));
  });
});
