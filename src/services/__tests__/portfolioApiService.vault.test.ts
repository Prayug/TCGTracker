import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VaultMutationBatchRequest } from '@tcgtracker/shared';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));

vi.mock('axios', () => ({ default: { get, post } }));
vi.mock('../../config/apiClient', () => ({}));
vi.mock('../../config/env', () => ({ buildApiUrl: (path: string) => `https://api.test${path}` }));
vi.mock('../authService', () => ({ authService: { getUser: () => ({ id: 1 }) } }));

import {
  fetchVaultExport,
  fetchVaultLots,
  fetchVaultRecovery,
  fetchVaultState,
  fetchVaultStats,
  sendVaultMutations,
} from '../portfolioApiService';

const envelope = <T>(data: T) => ({ data: { success: true, data } });

describe('vault sync endpoints', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
  });

  it('asks for lots by game and since a version, and returns the page as sent', async () => {
    const page = {
      contractVersion: 1,
      epoch: 'e1',
      version: 7,
      game: 'onepiece',
      since: 4,
      resyncRequired: false,
      lots: [],
      nextCursor: '7:12:7',
    };
    get.mockResolvedValue(envelope(page));

    await expect(fetchVaultLots({ game: 'onepiece', since: 4, limit: 200 })).resolves.toEqual(page);
    expect(get).toHaveBeenCalledWith('https://api.test/api/portfolio/vault/lots', {
      params: { game: 'onepiece', since: 4, limit: 200 },
    });
  });

  it('posts a mutation batch unchanged and returns one result per mutation', async () => {
    const request: VaultMutationBatchRequest = {
      epoch: 'e1',
      mutations: [
        {
          mutationId: 'm1',
          deviceId: 'phone',
          seq: 1,
          baseVersion: 7,
          kind: 'sale',
          ops: [
            {
              type: 'lot.sell',
              lotId: 'lot-1',
              sale: { saleId: 's1', quantity: 1, unitPriceCents: 6000, soldAt: '2026-12-18' },
            },
          ],
        },
      ],
    };
    const response = {
      contractVersion: 1,
      epoch: 'e1',
      version: 8,
      dryRun: false,
      results: [{ mutationId: 'm1', status: 'applied', replayed: false, version: 8, lots: [] }],
    };
    post.mockResolvedValue(envelope(response));

    await expect(sendVaultMutations(request)).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith('https://api.test/api/portfolio/vault/mutations', request);
  });

  it('reads state, stats, recovery and export from their own paths', async () => {
    get.mockImplementation((url: string) => Promise.resolve(envelope({ url })));

    await expect(fetchVaultState()).resolves.toEqual({
      url: 'https://api.test/api/portfolio/vault/state',
    });
    await expect(fetchVaultRecovery()).resolves.toEqual({
      url: 'https://api.test/api/portfolio/vault/recovery',
    });
    await expect(fetchVaultExport()).resolves.toEqual({
      url: 'https://api.test/api/portfolio/vault/export',
    });
    await fetchVaultStats('pokemon');
    expect(get).toHaveBeenLastCalledWith('https://api.test/api/portfolio/vault/stats', {
      params: { game: 'pokemon' },
    });
    await fetchVaultStats();
    expect(get).toHaveBeenLastCalledWith('https://api.test/api/portfolio/vault/stats', {
      params: {},
    });
  });

  it('lets a failed request reject so the outbox can keep the mutation and retry', async () => {
    post.mockRejectedValue(new Error('Network Error'));
    await expect(sendVaultMutations({ mutations: [] })).rejects.toThrow('Network Error');
  });
});
