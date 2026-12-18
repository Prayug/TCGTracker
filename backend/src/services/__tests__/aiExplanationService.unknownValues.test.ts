import { createAiRuntime } from '../../ai/runner';
import { PREDICTION_EXPLANATION_SCHEMA } from '../../ai/tasks/predictionExplanation';
import { createFakeProvider } from '../../ai/testing/fakeProvider';
import { explainPrediction, type ExplanationContext } from '../aiExplanationService';

const NOW = Date.parse('2026-12-18T12:00:00Z');

/** A prediction row with no 90-day estimate, price, confidence or risk on file. */
const unknowns: ExplanationContext = {
  cardId: 'sv3pt5-199',
  cardName: 'Charizard ex',
  setName: '151',
  variant: 'PSA 10',
  currentPrice: null,
  category: 'strong_buy',
  predictedReturns: { d7: 0.025, d30: 0.04, d90: null },
  confidence: null,
  riskScore: null,
  externalSignals: '[]',
  setAgeDays: null,
};

describe('explainPrediction with unknown prediction values', () => {
  it('the deterministic copy leaves the unknown 90-day estimate out instead of saying 0.0%', async () => {
    const result = await explainPrediction(unknowns, createAiRuntime({ clock: () => NOW }));
    expect(result.mode).toBe('deterministic');
    expect(result.text).toContain('+2.5% over 7 days');
    expect(result.text).toContain('+4.0% over 30 days');
    expect(result.text).not.toMatch(/0\.0%/);
    expect(result.text).not.toMatch(/90 days/);
    expect(result.text).not.toMatch(/0 out of 100/);
    expect(result.text).not.toMatch(/\$0\.00/);
  });

  it('a model sentence claiming 0.0% over 90 days is withheld: there is no such fact', async () => {
    const provider = createFakeProvider([
      {
        kind: 'json',
        value: {
          schema: PREDICTION_EXPLANATION_SCHEMA,
          subject: 'sv3pt5-199',
          claims: [
            {
              role: 'summary',
              text: 'The central estimate is 0.0% over 90 days.',
              evidence: ['calc.forecast'],
            },
          ],
        },
      },
    ]);
    const result = await explainPrediction(
      unknowns,
      createAiRuntime({ provider, clock: () => NOW, timeoutMs: 40 })
    );
    expect(result.text).not.toMatch(/0\.0%/);
    expect(result.text).not.toMatch(/90 days/);
  });
});
