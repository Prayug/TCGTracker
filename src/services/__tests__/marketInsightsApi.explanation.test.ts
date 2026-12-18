import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../config/apiClient', () => ({ axios: { get: vi.fn(), post: vi.fn() } }));

import { axios } from '../../config/apiClient';
import { createInsightsApi } from '../marketInsightsApi';

const get = axios.get as unknown as ReturnType<typeof vi.fn>;
const api = createInsightsApi('/api/slab-insights');

describe('getAiExplanation', () => {
  beforeEach(() => get.mockReset());

  it('strips the backend’s “[AI checked] ” marker and reports it as checked', async () => {
    get.mockResolvedValue({
      data: { explanation: '[AI checked] Charizard ex is rated Strong Buy.', cached: true },
    });
    const result = await api.getAiExplanation('sv3pt5-199');
    expect(get).toHaveBeenCalledWith('/api/slab-insights/card/sv3pt5-199/explanation');
    expect(result).toEqual({
      explanation: 'Charizard ex is rated Strong Buy.',
      checked: true,
      cached: true,
    });
  });

  it('deterministic text carries no marker and is not reported as checked', async () => {
    get.mockResolvedValue({
      data: { explanation: 'Charizard ex is rated Strong Buy.', cached: false },
    });
    const result = await api.getAiExplanation('sv3pt5-199');
    expect(result).toEqual({
      explanation: 'Charizard ex is rated Strong Buy.',
      checked: false,
      cached: false,
    });
  });
});
