import express from 'express';
import request from 'supertest';
import { getDb } from '../../db/database';
import {
  generateAiExplanation,
  type ExplanationContext,
} from '../../services/aiExplanationService';
import marketInsightsRouter from '../marketInsights';
import slabInsightsRouter from '../slabInsights';

// The routes' real deterministic explanation, on an in-memory AI runtime with no provider:
// the response is exactly what a reader would see, and no cache table or network is touched.
jest.mock('../../services/aiExplanationService', () => {
  const actual = jest.requireActual('../../services/aiExplanationService');
  const { createAiRuntime } = jest.requireActual('../../ai/runner');
  return {
    ...actual,
    generateAiExplanation: jest.fn(async (ctx: ExplanationContext) => {
      const runtime = createAiRuntime({ clock: () => Date.parse('2026-12-18T12:00:00Z') });
      return (await actual.explainPrediction(ctx, runtime)).text;
    }),
  };
});

const generate = generateAiExplanation as jest.MockedFunction<typeof generateAiExplanation>;

const app = express()
  .use('/api/market-insights', marketInsightsRouter)
  .use('/api/slab-insights', slabInsightsRouter);

function exec(sql: string): Promise<void> {
  return new Promise((resolve, reject) =>
    getDb().exec(sql, (err) => (err ? reject(err) : resolve()))
  );
}

const PREDICTION_COLUMNS = `id INTEGER PRIMARY KEY, run_id INTEGER, card_id TEXT, explanation TEXT,
  current_price REAL, expected_7d_return REAL, expected_30d_return REAL, expected_90d_return REAL,
  confidence_score REAL, risk_score REAL, category TEXT, external_signals_json TEXT`;

beforeAll(async () => {
  await exec(`
    CREATE TABLE prediction_runs (id INTEGER PRIMARY KEY);
    CREATE TABLE slab_prediction_runs (id INTEGER PRIMARY KEY);
    CREATE TABLE card_predictions (${PREDICTION_COLUMNS});
    CREATE TABLE slab_predictions (${PREDICTION_COLUMNS}, grader TEXT, grade TEXT);
    CREATE TABLE card_mappings (cardId TEXT, cardName TEXT, setName TEXT, setId TEXT,
      cardNumber TEXT, rarity TEXT, imageLarge TEXT, imageSmall TEXT, tcgplayerProductId TEXT,
      productId INTEGER);
    CREATE TABLE catalog_cards (cardId TEXT, rarity TEXT, setReleaseDate TEXT);
    INSERT INTO prediction_runs (id) VALUES (1);
    INSERT INTO slab_prediction_runs (id) VALUES (1);
    INSERT INTO card_mappings (cardId, cardName, setName, rarity)
      VALUES ('sv3pt5-199', 'Charizard ex', '151', 'Special Illustration Rare');
    -- Known 7 and 30 day estimates; no 90-day estimate, price, confidence or risk on file.
    INSERT INTO card_predictions (id, run_id, card_id, expected_7d_return, expected_30d_return,
      expected_90d_return, current_price, confidence_score, risk_score, category,
      external_signals_json)
      VALUES (1, 1, 'sv3pt5-199', 0.025, 0.04, NULL, NULL, NULL, NULL, 'strong_buy', '[]');
    INSERT INTO slab_predictions (id, run_id, card_id, grader, grade, expected_7d_return,
      expected_30d_return, expected_90d_return, current_price, confidence_score, risk_score,
      category, external_signals_json)
      VALUES (1, 1, 'sv3pt5-199', 'psa', '10', 0.025, 0.04, NULL, NULL, NULL, NULL, 'strong_buy', '[]');
  `);
});

afterAll(() => new Promise<void>((resolve) => getDb().close(() => resolve())));

beforeEach(() => generate.mockClear());

describe.each([
  ['market insights', '/api/market-insights/card/sv3pt5-199/explanation', undefined],
  ['slab insights', '/api/slab-insights/card/sv3pt5-199/explanation', 'PSA 10'],
])('%s explanation with unknown prediction values', (_name, path, variant) => {
  it('passes unknown values as unknown, never as 0, with the card id and priced variant', async () => {
    const response = await request(app).get(path);
    expect(response.status).toBe(200);
    const ctx = generate.mock.calls[0][0];
    expect(ctx.predictedReturns).toEqual({ d7: 0.025, d30: 0.04, d90: null });
    expect(ctx.currentPrice).toBeNull();
    expect(ctx.confidence).toBeNull();
    expect(ctx.riskScore).toBeNull();
    expect(ctx.cardId).toBe('sv3pt5-199');
    expect(ctx.variant).toBe(variant);
  });

  it('makes no 0.0% claim for the missing 90-day estimate', async () => {
    const response = await request(app).get(path);
    const text: string = response.body.explanation;
    expect(text).toContain('+2.5% over 7 days');
    expect(text).not.toMatch(/0\.0%/);
    expect(text).not.toMatch(/90 days/);
    expect(text).not.toMatch(/\$0\.00/);
  });
});
