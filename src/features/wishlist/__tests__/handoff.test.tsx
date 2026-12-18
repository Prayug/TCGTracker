import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

/**
 * A set checklist hands exact prints to the wishlist. Nothing is added until
 * the collector confirms; each want keeps its exact finish, its origin and
 * today's quote as the price when added (unknown stays unknown); a One Piece
 * id several printings share waits for the collector's choice, never price.
 */

vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../vault/components/AddToVaultModal', () => ({ AddToVaultModal: () => null }));
const quoteCalls: Array<Array<{ cardId: string; finish?: string | null }>> = [];
vi.mock('../../card-research/quote', () => ({
  fetchCardQuotes: vi.fn(async (items: Array<{ cardId: string; finish?: string | null }>) => {
    quoteCalls.push(items);
    return items.map((i) =>
      i.cardId === 'sv1-1' && i.finish === 'holofoil'
        ? { cardId: i.cardId, found: true, quote: { price: 4.5, observedDay: '2026-12-18' } }
        : { cardId: i.cardId, found: false, quote: null }
    );
  }),
}));
const ctx = { game: 'pokemon' as 'pokemon' | 'onepiece' };
const setGame = vi.fn();
vi.mock('../../../contexts/GameContext', () => ({
  useGame: () => ({
    game: ctx.game,
    isPokemon: ctx.game === 'pokemon',
    isOnePiece: ctx.game === 'onepiece',
    setGame,
  }),
}));
const toast = vi.fn();
vi.mock('../../../components/common/Toast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../../../services/watchlistSyncService', () => ({
  syncLocalListsToServer: vi.fn(async () => undefined),
  syncListTypeWipe: vi.fn(async () => undefined),
}));
const pokemonCards: Record<string, unknown> = {
  'sv1-1': {
    id: 'sv1-1',
    name: 'Sprigatito',
    number: '1',
    set: { id: 'sv1', name: 'Scarlet & Violet' },
  },
  'sv1-2': {
    id: 'sv1-2',
    name: 'Floragato',
    number: '2',
    set: { id: 'sv1', name: 'Scarlet & Violet' },
  },
};
vi.mock('../../../services/pokemonApi', () => ({
  pokemonApi: { getCardById: vi.fn(async (id: string) => pokemonCards[id] ?? null) },
}));
vi.mock('../../../services/onepieceApi', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../services/onepieceApi')>();
  const candidates = [
    {
      catalogId: 'OP01::OP01-001::Roronoa Zoro',
      cardImageId: 'OP01-001',
      cardSetId: 'OP01-001',
      cardName: 'Roronoa Zoro',
      setId: 'OP01',
      setName: 'Romance Dawn',
    },
    {
      catalogId: 'ST10::OP01-001::Roronoa Zoro',
      cardImageId: 'OP01-001',
      cardSetId: 'OP01-001',
      cardName: 'Roronoa Zoro',
      setId: 'ST10',
      setName: 'Ultra Deck',
    },
  ];
  return {
    ...real,
    onePieceApi: {
      extractCardPrice: real.onePieceApi.extractCardPrice.bind(real.onePieceApi),
      getCardById: vi.fn(async (id: string) => {
        if (id === 'OP01-001') throw new real.OnePieceAmbiguousIdError(id, candidates);
        const hit = candidates.find((c) => c.catalogId === id);
        return hit
          ? { id: hit.catalogId, name: hit.cardName, set: { id: hit.setId, name: hit.setName } }
          : null;
      }),
    },
  };
});

import { HANDOFF_MAX_PRINTS, parseHandoff, wantPrintsPath, withoutHandoff } from '../handoff';
import { WishlistView } from '../components/WishlistView';

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.search}</output>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <WishlistView />
      <Where />
    </MemoryRouter>
  );
}

const stored = (game: 'pokemon' | 'onepiece') =>
  JSON.parse(localStorage.getItem(`tcg_card_wishlist_${game}`) ?? '[]') as Array<{
    card: { id: string };
    finish?: string | null;
    origin?: { kind: string; id?: string; label?: string } | null;
    priceWhenAdded?: { cents: number; basis: string } | null;
  }>;

describe('parseHandoff', () => {
  it('reads the set checklist link: exact prints, game, origin; folds repeats and drops junk', () => {
    const h = parseHandoff(
      new URLSearchParams(
        'from=sets&set=sv1&game=pokemon&scope=Main+set&print=sv1-1|holofoil&print=sv1-1|holofoil&print=sv1-2&print=%3Cb%3E&print=sv1-3|bad%20finish'
      )
    );
    expect(h).toEqual({
      game: 'pokemon',
      origin: { kind: 'set', id: 'sv1', label: 'sv1' },
      scope: 'Main set',
      prints: [
        { cardId: 'sv1-1', finish: 'holofoil' },
        { cardId: 'sv1-2', finish: null },
      ],
      dropped: 0,
    });
  });

  it('keeps One Piece catalog ids whole, caps the list and says how many were left out', () => {
    const many = new URLSearchParams('game=onepiece');
    for (let i = 0; i < HANDOFF_MAX_PRINTS + 3; i++) many.append('print', `OP01::OP01-${i}::Nami`);
    const h = parseHandoff(many);
    expect(h?.game).toBe('onepiece');
    expect(h?.prints[0]).toEqual({ cardId: 'OP01::OP01-0::Nami', finish: null });
    expect(h?.prints).toHaveLength(HANDOFF_MAX_PRINTS);
    expect(h?.dropped).toBe(3);
    expect(h?.origin.kind).toBe('import');
    expect(parseHandoff(new URLSearchParams('from=sets&set=sv1'))).toBeNull();
    expect(
      withoutHandoff(new URLSearchParams('view=wall&from=sets&print=a&game=pokemon')).toString()
    ).toBe('view=wall');
  });
});

describe('wantPrintsPath', () => {
  it('builds the link other surfaces send, and it reads back exactly', () => {
    const path = wantPrintsPath({
      from: 'binder',
      game: 'onepiece',
      setId: 'OP-05',
      prints: [
        { cardId: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)' },
        { cardId: 'OP-05::OP05-001::Sabo', finish: null },
      ],
    });
    expect(path.startsWith('/wishlist?')).toBe(true);
    const h = parseHandoff(new URLSearchParams(path.slice('/wishlist?'.length)));
    expect(h?.origin).toEqual({ kind: 'binder', id: 'OP-05', label: 'OP-05' });
    expect(h?.prints).toEqual([
      { cardId: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)', finish: null },
      { cardId: 'OP-05::OP05-001::Sabo', finish: null },
    ]);
  });
});

describe('wishlist hand-off from a set checklist', () => {
  beforeEach(() => {
    localStorage.clear();
    toast.mockClear();
    setGame.mockClear();
    quoteCalls.length = 0;
    ctx.game = 'pokemon';
  });

  it('adds nothing until confirmed, then one want per exact print with its origin and price when added', async () => {
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([
        {
          id: 'w-old',
          card: pokemonCards['sv1-2'],
          addedAt: '2026-12-01T00:00:00Z',
          priority: 'high',
          game: 'pokemon',
        },
      ])
    );
    renderAt(
      '/wishlist?from=sets&set=sv1&game=pokemon&scope=Main+set&print=sv1-1|holofoil&print=sv1-2&print=sv1-404'
    );
    await screen.findByText(/1 new print, each wanted in its exact finish/);
    expect(screen.getByText(/1 already wanted stay as they are/)).toBeTruthy();
    expect(screen.getByText(/1 could not be found in the catalog/)).toBeTruthy();
    expect(stored('pokemon')).toHaveLength(1);
    // The list prices what is already wanted; the proposed print is not quoted or stored yet.
    expect(quoteCalls.flat().some((i) => i.cardId === 'sv1-1')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Add 1 print to wishlist' }));
    await waitFor(() => expect(stored('pokemon')).toHaveLength(2));
    const added = stored('pokemon').find((s) => s.card.id === 'sv1-1');
    expect(added?.finish).toBe('holofoil');
    // The stored origin names the set the prints share, not the id the link carried.
    expect(added?.origin).toEqual({ kind: 'set', id: 'sv1', label: 'Scarlet & Violet' });
    expect(added?.priceWhenAdded?.cents).toBe(450);
    expect(quoteCalls.flat()).toContainEqual({
      cardId: 'sv1-1',
      game: 'pokemon',
      finish: 'holofoil',
    });
    // The panel closes and the link's parameters are gone, so a reload proposes nothing.
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(''));
    expect(toast).toHaveBeenCalledWith('Added 1 print from Scarlet & Violet', 'success');
  });

  it('an unpriced print is added with no price on file, never $0; Not now adds nothing', async () => {
    renderAt('/wishlist?from=sets&set=sv1&game=pokemon&print=sv1-2');
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 print to wishlist' }));
    await waitFor(() => expect(stored('pokemon')).toHaveLength(1));
    expect(stored('pokemon')[0].priceWhenAdded ?? null).toBeNull();

    localStorage.clear();
    renderAt('/wishlist?from=sets&set=sv1&game=pokemon&print=sv1-1|holofoil');
    const notNow = await screen.findAllByRole('button', { name: 'Not now' });
    fireEvent.click(notNow[notNow.length - 1]);
    expect(stored('pokemon')).toHaveLength(0);
  });

  it('a One Piece id shared by several printings waits for the collector to choose one', async () => {
    renderAt('/wishlist?from=sets&set=OP01&game=onepiece&print=OP01-001');
    // The link names One Piece: the wishlist switches to that game's list.
    await waitFor(() => expect(setGame).toHaveBeenCalledWith('onepiece'));
    const pick = await screen.findByLabelText(/OP01-001 is printed in 2 sets/);
    const add = screen.getByRole('button', { name: 'Add to wishlist' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    // Nothing is preselected: the first option is the prompt, not a printing.
    expect((pick as HTMLSelectElement).value).toBe('');

    fireEvent.change(pick, { target: { value: 'ST10::OP01-001::Roronoa Zoro' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Add 1 print to wishlist' }));
    await waitFor(() => expect(stored('onepiece')).toHaveLength(1));
    expect(stored('onepiece')[0].card.id).toBe('ST10::OP01-001::Roronoa Zoro');
    expect(stored('pokemon')).toHaveLength(0);
  });
});
