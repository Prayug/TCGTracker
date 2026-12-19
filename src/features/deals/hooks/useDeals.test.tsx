/**
 * A game switch never shows the previous game's deals. The page kept the last
 * game's feed for the render after a switch, under the new game's header. All
 * listings are synthetic; fetchDeals is mocked, so nothing leaves the test.
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Deal, DealsMeta, DealsResult } from '../types';

const state = vi.hoisted(() => ({ game: 'pokemon' as 'pokemon' | 'onepiece' }));
const api = vi.hoisted(() => ({ fetchDeals: vi.fn() }));

vi.mock('../../../contexts/GameContext', () => ({ useGame: () => ({ game: state.game }) }));
vi.mock('../../../services/dealsApi', () => api);

import { useDeals } from './useDeals';

const meta = {
  ebayConfigured: true,
  cached: true,
  fetchedAt: '2026-12-18T12:00:00Z',
  cacheExpiresAt: null,
  error: null,
  candidateStrategy: 'marketplace',
  listingsScanned: 10,
  listingsFetched: 10,
  ebayTotal: null,
  scanning: false,
  state: 'fresh',
  snapshot: null,
} as unknown as DealsMeta;

const pokemonDeal = {
  listingId: 'v1|1|0',
  listingTitle: 'Umbreon VMAX 215/203 Evolving Skies',
  listingType: 'bin',
  listingPrice: 90,
  shipping: 0,
  allInCost: 90,
  cardId: 'swsh7-215',
  uniqueIdentifier: 'swsh7|215|umbreonvmax|holofoil',
  cardName: 'Umbreon VMAX',
  setId: 'swsh7',
  setName: 'Evolving Skies',
  language: 'en',
  dealCondition: 'raw',
  grader: null,
  grade: null,
  marketValue: 120,
  discountAmount: 30,
  discountPercent: 25,
  dealScore: 80,
  hoursRemaining: null,
  endDate: null,
} as unknown as Deal;

const answer = (deals: Deal[]): DealsResult =>
  ({ deals, review: [], summary: {}, meta }) as unknown as DealsResult;

const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter initialEntries={['/deals']}>{children}</MemoryRouter>
);

afterEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  state.game = 'pokemon';
});

describe('useDeals', () => {
  it("never renders the previous game's deals after a game switch", async () => {
    api.fetchDeals
      .mockImplementationOnce(async () => answer([pokemonDeal]))
      .mockImplementationOnce(() => new Promise(() => {}));
    const renders: Array<{ game: string; names: string[] }> = [];
    const { rerender } = renderHook(
      () => {
        const feed = useDeals();
        renders.push({ game: feed.game, names: feed.deals.map((d) => d.cardName) });
        return feed;
      },
      { wrapper }
    );
    await act(async () => {});
    expect(renders.at(-1)).toEqual({ game: 'pokemon', names: ['Umbreon VMAX'] });

    state.game = 'onepiece';
    rerender();
    await act(async () => {});
    const onePiece = renders.filter((r) => r.game === 'onepiece');
    expect(onePiece.length).toBeGreaterThan(0);
    expect(onePiece.every((r) => r.names.length === 0)).toBe(true);
    expect(api.fetchDeals.mock.calls.at(-1)?.[0]).toMatchObject({ game: 'onepiece' });
  });
});
