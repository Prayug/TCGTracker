import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../../config/apiClient', () => ({ axios: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../../../../services/buyThesisApi', () => ({
  fetchBuyThesis: () => new Promise(() => {}),
}));
vi.mock('../charts/ForecastFan', () => ({ ForecastFan: () => null }));
vi.mock('../../../cards/components/PokemonCard', () => ({ PokemonCard: () => null }));

import { axios } from '../../../../config/apiClient';
import { createInsightsApi } from '../../../../services/marketInsightsApi';
import { InsightsApiContext } from '../../hooks/insightsApiContext';
import type { CardPrediction } from '../../types';
import { PredictionCard } from '../PredictionCard';
import { PredictionDetailPanel } from '../PredictionDetailPanel';

const get = axios.get as unknown as ReturnType<typeof vi.fn>;

const prediction = {
  id: 1,
  cardId: 'sv3pt5-199',
  cardName: 'Charizard ex',
  setId: 'sv3pt5',
  setName: '151',
  cardNumber: '199',
  rarity: 'Special Illustration Rare',
  currentPrice: 100,
  predicted7dLow: 95,
  predicted7dMid: 100,
  predicted7dHigh: 105,
  predicted30dLow: 90,
  predicted30dMid: 102,
  predicted30dHigh: 110,
  predicted90dLow: 85,
  predicted90dMid: 104,
  predicted90dHigh: 120,
  expected7dReturn: 0.01,
  expected30dReturn: 0.02,
  expected90dReturn: 0.04,
  confidenceScore: 60,
  riskScore: 40,
  category: 'momentum',
  suggestedAction: 'Hold',
  explanation: '',
  riskFactors: '[]',
  externalSignals: '[]',
  modelVersion: 'test',
} as CardPrediction;

async function explain(backendText: string) {
  get.mockReset();
  get.mockResolvedValue({ data: { explanation: backendText, cached: false } });
  render(
    <InsightsApiContext.Provider value={createInsightsApi('/api/slab-insights')}>
      <PredictionDetailPanel
        prediction={prediction}
        card={undefined}
        window="90d"
        onClose={vi.fn()}
      />
    </InsightsApiContext.Provider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Explain forecast' }));
  await screen.findByText(/Charizard ex is in the Momentum group\./);
}

describe('PredictionDetailPanel forecast notes', () => {
  it('model-worded text shows without the raw marker, under a checked label', async () => {
    await explain('[AI checked] Charizard ex is in the Momentum group.');
    expect(screen.queryByText(/\[AI checked\]/)).toBeNull();
    expect(screen.getByText('Charizard ex is in the Momentum group.')).toBeTruthy();
    expect(screen.getByText('Checked against the evidence')).toBeTruthy();
  });

  it('deterministic text carries no checked label', async () => {
    await explain('Charizard ex is in the Momentum group.');
    expect(screen.queryByText('Checked against the evidence')).toBeNull();
  });
});

describe('PredictionCard forecast notes', () => {
  async function explainOnCard(backendText: string) {
    get.mockReset();
    get.mockResolvedValue({ data: { explanation: backendText, cached: false } });
    render(
      <InsightsApiContext.Provider value={createInsightsApi('/api/market-insights')}>
        <PredictionCard prediction={prediction} />
      </InsightsApiContext.Provider>
    );
    fireEvent.click(screen.getByTitle('More actions'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Explain forecast' }));
    await screen.findByText(/Charizard ex is in the Momentum group\./);
  }

  it('model-worded text shows without the raw marker, under a checked label', async () => {
    await explainOnCard('[AI checked] Charizard ex is in the Momentum group.');
    expect(screen.queryByText(/\[AI checked\]/)).toBeNull();
    expect(screen.getByText('Checked against the evidence')).toBeTruthy();
  });

  it('deterministic text carries no checked label', async () => {
    await explainOnCard('Charizard ex is in the Momentum group.');
    expect(screen.queryByText('Checked against the evidence')).toBeNull();
  });
});
