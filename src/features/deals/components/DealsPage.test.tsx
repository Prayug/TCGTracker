/**
 * The Deals page mounted end to end, with the API mocked: a feed renders its
 * status and lead deal, a save that fails says so on the page, and the tax box
 * only ever shows the rate the totals use. Synthetic listings; no request
 * leaves the test and no eBay call is possible.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deal, DealsMeta, DealsResult } from '../types';

const api = vi.hoisted(() => ({
  fetchDeals: vi.fn(),
  fetchSavedDeals: vi.fn(),
  saveDeal: vi.fn(),
  unsaveDeal: vi.fn(),
  dismissDeal: vi.fn(),
  sendMatchFeedback: vi.fn(),
  fetchMatchPrecision: vi.fn(),
}));

vi.mock('../../../services/dealsApi', () => api);
const current = vi.hoisted(() => ({ game: 'pokemon' as 'pokemon' | 'onepiece' }));
vi.mock('../../../contexts/GameContext', () => ({ useGame: () => ({ game: current.game }) }));
vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ isAuthenticated: true, openAuthModal: vi.fn() }),
}));
vi.mock('../../../contexts/CardModalContext', () => ({
  useCardModal: () => ({ openCard: vi.fn() }),
}));

import { DealsPage } from './DealsPage';

const NOW = Date.now();

const meta = {
  ebayConfigured: true,
  cached: true,
  fetchedAt: new Date(NOW).toISOString(),
  cacheExpiresAt: null,
  error: null,
  candidateStrategy: 'marketplace',
  listingsScanned: 1200,
  listingsFetched: 1200,
  ebayTotal: null,
  scanning: false,
  state: 'fresh',
  stateDetail: { retryAt: null, stalledForMs: null, staleReason: null },
  snapshot: { completedAt: new Date(NOW - 25 * 60_000).toISOString(), servedDeals: 0 },
} as unknown as DealsMeta;

const umbreon = {
  listingId: 'v1|1001|0',
  listingUrl: 'https://www.ebay.com/itm/1001',
  listingTitle: 'Umbreon VMAX 215/203 Evolving Skies Alternate Art NM',
  listingImage: null,
  listingType: 'bin',
  condition: 'Ungraded',
  listingPrice: 1105,
  shipping: 5.25,
  shippingKnown: true,
  allInCost: 1110.25,
  currency: 'USD',
  endDate: null,
  hoursRemaining: null,
  cardId: 'swsh7-215',
  uniqueIdentifier: 'swsh7|215|umbreonvmax|holofoil',
  cardName: 'Umbreon VMAX',
  setId: 'swsh7',
  setName: 'Evolving Skies',
  cardNumber: '215',
  rarity: null,
  language: 'en',
  variantKey: 'holofoil',
  cardImage: null,
  dealCondition: 'raw',
  gradeLabel: 'Raw, near mint',
  grader: null,
  grade: null,
  marketValue: 1482,
  marketSource: 'TCGplayer market',
  marketUpdatedAt: new Date(NOW - 20 * 3_600_000).toISOString(),
  marketStale: false,
  discountAmount: 371.75,
  discountPercent: 25.1,
  dealScore: 80,
  matchConfidence: 0.94,
  matchConfidenceTier: 'high',
  matchEvidence: ['exact_card_number', 'set_match', 'name_match'],
  riskFlags: [],
  liquidityScore: null,
  liquidityLabel: null,
  maxBid: null,
  desiredAuctionMargin: null,
  feed: 'deal',
  money: null,
} as unknown as Deal;

const feed = (deals: Deal[]): DealsResult =>
  ({ deals, review: [], summary: {}, meta }) as unknown as DealsResult;

const page = () => (
  <MemoryRouter initialEntries={['/deals']}>
    <DealsPage />
  </MemoryRouter>
);
const mount = () => render(page());

beforeEach(() => {
  api.fetchDeals.mockResolvedValue(feed([umbreon]));
  api.fetchSavedDeals.mockResolvedValue([]);
});

afterEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  current.game = 'pokemon';
});

describe('DealsPage', () => {
  it('shows the scan status and the lead deal, and never asks for a crawl on open', async () => {
    mount();
    expect(await screen.findByText(/^Scan finished 2[5-7] min ago$/)).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Umbreon VMAX, deal' })).toBeInTheDocument();
    expect(api.fetchDeals).toHaveBeenCalledTimes(1);
    expect(api.fetchDeals.mock.calls[0][0]).toMatchObject({ game: 'pokemon', refresh: false });
  });

  it('closes an open detail when the game changes, so no verdict goes out under the other game', async () => {
    api.fetchDeals.mockImplementation(async ({ game }: { game: string }) =>
      feed(game === 'onepiece' ? [] : [umbreon])
    );
    const view = mount();
    await screen.findByRole('article', { name: 'Umbreon VMAX, deal' });
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const dialog = await screen.findByRole('dialog', { name: 'Umbreon VMAX' });
    // Drawn on the body, so the page column's spacing cannot leave the header usable behind it.
    expect(dialog.parentElement).toBe(document.body);

    current.game = 'onepiece';
    view.rerender(page());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/One Piece on eBay/)).toBeInTheDocument();

    current.game = 'pokemon';
    view.rerender(page());
    await screen.findByRole('article', { name: 'Umbreon VMAX, deal' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.sendMatchFeedback).not.toHaveBeenCalled();
  });

  it('says on the page when a save did not go through', async () => {
    api.saveDeal.mockRejectedValue(new Error('Request failed with status code 500'));
    mount();
    await screen.findByRole('article', { name: 'Umbreon VMAX, deal' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Could not save Umbreon VMAX. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Saved' })).toBeInTheDocument();
  });

  it('waits out a Retry-After from TCGTracker, a pressed Refresh included', async () => {
    api.fetchDeals.mockRejectedValue({
      response: { status: 429, headers: { 'retry-after': '120' } },
    });
    mount();
    expect(await screen.findByText('TCGTracker asked us to wait')).toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: /^Refresh in [12] min$/ });
    expect(refresh).toBeDisabled();
    fireEvent.click(refresh);
    expect(api.fetchDeals).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Full rescan' })).toBeNull();
  });

  it('keeps only a usable tax rate and reloads the feed with it', async () => {
    mount();
    await screen.findByRole('article', { name: 'Umbreon VMAX, deal' });
    const box = screen.getByPlaceholderText('Not included') as HTMLInputElement;

    fireEvent.change(box, { target: { value: '30' } });
    fireEvent.blur(box);
    expect(box.value).toBe('');
    expect(api.fetchDeals).toHaveBeenCalledTimes(1);

    fireEvent.change(box, { target: { value: '8.25' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter' });
      fireEvent.blur(box);
    });
    await waitFor(() => expect(api.fetchDeals).toHaveBeenCalledTimes(2));
    expect(api.fetchDeals.mock.calls[1][0]).toMatchObject({ taxRate: 8.25, refresh: false });
    expect(box.value).toBe('8.25');
    expect(window.localStorage.getItem('tcg.deals.taxRate.v1')).toBe('8.25');
  });
});
