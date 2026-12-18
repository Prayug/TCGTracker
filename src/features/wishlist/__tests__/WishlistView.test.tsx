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
    onSuccess?: () => void;
    onClose: () => void;
  }) => {
    if (props.isOpen) vaultDialog({ finish: props.finish, ref: props.marketReferenceCents });
    return props.isOpen ? (
      <div role="dialog" aria-label="Add to vault">
        <button
          type="button"
          onClick={() => {
            props.onSuccess?.();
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
      acquired?: { via: string } | null;
    }>;
    expect(stored.map((s) => [s.id, s.acquired?.via ?? null])).toEqual([
      ['w-rev', 'vault'],
      ['w-norm', null],
      ['w-any', null],
    ]);
  });
});
