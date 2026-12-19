import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * The acquired flow on the wishlist screen: "Bought it" opens the vault
 * dialog for that exact finish with today's quote as the market reference;
 * only after the purchase is confirmed are the matching wants offered, and
 * only the wants left ticked are resolved.
 */

// focus-trap needs a layout engine to find tabbable nodes, which jsdom lacks.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));

const vaultDialog = vi.fn();
vi.mock('../../vault/components/AddToVaultModal', () => ({
  AddToVaultModal: (props: {
    isOpen: boolean;
    finish?: string | null;
    marketReferenceCents?: number | null;
    onSuccess?: (entry: { id: string }) => void;
    onClose: () => void;
  }) => {
    if (props.isOpen) vaultDialog({ finish: props.finish, ref: props.marketReferenceCents });
    return props.isOpen ? (
      <div role="dialog" aria-label="Add to vault">
        <button
          type="button"
          onClick={() => {
            props.onSuccess?.({ id: 'vault-lot-7' });
            props.onClose();
          }}
        >
          Confirm purchase
        </button>
      </div>
    ) : null;
  },
}));
vi.mock('../../card-research/quote', () => ({
  fetchCardQuotes: vi.fn(async (items: Array<{ cardId: string; finish?: string | null }>) =>
    items.map((i) => ({
      cardId: i.cardId,
      found: true,
      quote: {
        price: i.finish === 'reverseHolofoil' ? 0.28 : null,
        finish: i.finish ?? 'normal',
        finishDefaulted: !i.finish,
        kind: null,
        feed: null,
        freshness: null,
        observedDay: i.finish === 'reverseHolofoil' ? '2026-12-18' : null,
        line: { finish: 'Reverse Holofoil', date: 'Dec 18, 2026' },
        traceRef: 't',
      },
    }))
  ),
}));
vi.mock('../../../contexts/GameContext', () => ({
  useGame: () => ({ game: 'pokemon', isPokemon: true }),
}));
const toast = vi.fn();
vi.mock('../../../components/common/Toast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../../../services/watchlistSyncService', () => ({
  syncLocalListsToServer: vi.fn(async () => undefined),
  syncListTypeWipe: vi.fn(async () => undefined),
}));

vi.mock('../../../services/priceHistoryApi', () => ({
  PriceHistoryApi: { getPokemonCardPriceHistory: vi.fn(async () => []) },
}));
const createCardAlert = vi.fn();
vi.mock('../../alerts', () => ({
  createCardAlert: (...args: unknown[]) => createCardAlert(...args),
}));
const signedIn = { user: null as null | { id: string } };
vi.mock('../../../services/authService', () => ({
  authService: { getUser: () => signedIn.user, getToken: () => null },
}));

import { AxiosError, AxiosHeaders } from 'axios';
import { WishlistView } from '../components/WishlistView';

const card = {
  id: 'sv1-1',
  name: 'Sprigatito',
  number: '1',
  set: { id: 'sv1', name: 'Scarlet & Violet' },
};
const want = (id: string, extra: Record<string, unknown>) => ({
  id,
  card,
  addedAt: '2026-12-01T00:00:00Z',
  priority: 'medium',
  game: 'pokemon',
  ...extra,
});

describe('WishlistView acquired flow', () => {
  beforeEach(() => {
    localStorage.clear();
    vaultDialog.mockClear();
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([
        want('w-rev', { finish: 'reverseHolofoil', targetCents: 100, targetCurrency: 'USD' }),
        want('w-norm', { finish: 'normal' }),
        want('w-any', {}),
      ])
    );
  });

  it('offers only the wants this exact print satisfies and resolves only the ticked ones', async () => {
    render(
      <MemoryRouter>
        <WishlistView />
      </MemoryRouter>
    );
    // Today's price for the reverse holo comes from the quote contract; the others stay unknown.
    const rev = await waitFor(() => {
      const row = document.querySelector('[data-want-id="w-rev"]') as HTMLElement;
      expect(within(row).getByText(/At target/)).toBeTruthy();
      return row;
    });
    const unknown = document.querySelector('[data-want-id="w-norm"]') as HTMLElement;
    expect(within(unknown).queryByText(/At target/)).toBeNull();

    fireEvent.click(within(rev).getByRole('button', { name: 'Bought it' }));
    expect(vaultDialog).toHaveBeenLastCalledWith({ finish: 'reverseHolofoil', ref: 28 });
    // Nothing is resolved until the purchase is confirmed.
    expect(
      JSON.parse(localStorage.getItem('tcg_card_wishlist_pokemon') ?? '[]')[0].acquired
    ).toBeUndefined();

    fireEvent.click(screen.getByRole('button', { name: 'Confirm purchase' }));
    const offer = await screen.findByText('Saved to your vault');
    const dialog = offer.closest('[role="dialog"]') as HTMLElement;
    const boxes = within(dialog).getAllByRole('checkbox');
    // The reverse holo and the finish-less want; never the normal finish.
    expect(boxes).toHaveLength(2);
    expect(within(dialog).getByText(/Reverse Holofoil · target \$1\.00/)).toBeTruthy();
    expect(within(dialog).getByText(/Any finish/)).toBeTruthy();

    // Keep the finish-less want: untick it, then confirm.
    fireEvent.click(boxes[1]);
    fireEvent.click(within(dialog).getByRole('button', { name: /Mark want acquired/ }));

    const stored = JSON.parse(localStorage.getItem('tcg_card_wishlist_pokemon') ?? '[]') as Array<{
      id: string;
      acquired?: { via: string; lotId?: string | null } | null;
    }>;
    expect(stored.map((s) => [s.id, s.acquired?.via ?? null])).toEqual([
      ['w-rev', 'vault'],
      ['w-norm', null],
      ['w-any', null],
    ]);
    // The want names the vault copy that fulfilled it.
    expect(stored[0].acquired?.lotId).toBe('vault-lot-7');
  });
});

describe('WishlistView alert from a target', () => {
  beforeEach(() => {
    localStorage.clear();
    toast.mockClear();
    createCardAlert.mockReset();
    signedIn.user = { id: 'u1' };
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([
        want('w-rev', { finish: 'reverseHolofoil', targetCents: 100, targetCurrency: 'USD' }),
      ])
    );
  });

  const openAlert = async () => {
    render(
      <MemoryRouter>
        <WishlistView />
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open details for Sprigatito' }));
    fireEvent.click(screen.getByRole('button', { name: 'Alert me at $1.00' }));
  };
  const storedAlert = () =>
    (
      JSON.parse(localStorage.getItem('tcg_card_wishlist_pokemon') ?? '[]')[0] as {
        alert?: { id: string; thresholdCents: number } | null;
      }
    ).alert ?? null;

  it('a refused alert shows the server reason and links nothing to the want', async () => {
    createCardAlert.mockRejectedValue(
      new AxiosError('Bad Request', '400', undefined, undefined, {
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: { error: 'That alert kind is not available yet.' },
      })
    );
    await openAlert();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('That alert kind is not available yet.', 'error')
    );
    expect(createCardAlert).toHaveBeenCalledWith(
      { id: 'sv1-1', name: 'Sprigatito', game: 'pokemon', finish: 'reverseHolofoil' },
      { kind: 'below', thresholdCents: 100 }
    );
    expect(storedAlert()).toBeNull();
    expect(toast).not.toHaveBeenCalledWith(expect.anything(), 'success');
  });

  it('an unreachable alert service is an error too, never a silent success', async () => {
    createCardAlert.mockRejectedValue(new Error('Network Error'));
    await openAlert();
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('The alert was not saved. Try again in a moment.', 'error')
    );
    expect(storedAlert()).toBeNull();
  });

  it('a saved alert is linked to the want for its exact target', async () => {
    createCardAlert.mockResolvedValue({ alert: { id: 7 } });
    await openAlert();
    await waitFor(() => expect(storedAlert()).toMatchObject({ id: '7', thresholdCents: 100 }));
    expect(toast).toHaveBeenCalledWith(
      'You will be told when Sprigatito is at $1.00 or less',
      'success'
    );
  });
});

describe('WishlistView with a long list', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify(
        Array.from({ length: 8 }, (_, i) =>
          want(`w-${i}`, { card: { ...card, id: `sv1-${i + 1}`, name: `Card ${i + 1}` } })
        )
      )
    );
  });

  it('renders one page of rows and grows on request instead of mounting thousands at once', async () => {
    // The route renders 120 rows a page; a page of 5 keeps this test quick.
    render(
      <MemoryRouter>
        <WishlistView pageSize={5} />
      </MemoryRouter>
    );
    await waitFor(() => expect(document.querySelectorAll('[data-want-id]')).toHaveLength(5));
    expect(screen.getByText('Showing 5 of 8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }));
    expect(document.querySelectorAll('[data-want-id]')).toHaveLength(8);
    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
  });
});
