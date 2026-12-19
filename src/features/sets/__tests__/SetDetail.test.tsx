import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetDetail } from '../components/SetDetail';
import { GameProvider, useGame } from '../../../contexts/GameContext';
import { setTrackerService, type SetTrackerCard } from '../../../services/setTrackerService';
import { onePieceApi } from '../../../services/onepieceApi';
import { vaultService } from '../../../services/vaultService';
import type { OnePieceCard } from '../../../types/onepiece';
import type { PokemonSet, VaultCard } from '../../../types/pokemon';

// Art, charts and dialogs have their own tests; here they only need to say which card they show.
vi.mock('../../../components/collectible/HolographicCard', () => ({
  HolographicCard: ({ label }: { label?: string }) => <div data-testid="held-card">{label}</div>,
}));
vi.mock('../../../components/exchange/CardArt', () => ({
  CardArt: ({ card }: { card: { name: string } }) => <span>{card.name}</span>,
}));
vi.mock('../../../components/exchange/StepPriceChart', () => ({
  StepPriceChart: ({ title }: { title: string }) => <div data-testid="chart">{title}</div>,
}));
const { addToVaultProps } = vi.hoisted(() => ({
  addToVaultProps: [] as Array<{
    isOpen: boolean;
    finish?: string | null;
    marketReferenceCents?: number | null;
  }>,
}));
vi.mock('../../vault/components/AddToVaultModal', () => ({
  AddToVaultModal: (props: (typeof addToVaultProps)[number]) => {
    addToVaultProps.push(props);
    return null;
  },
}));
vi.mock('../../../components/common/Toast', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ user: null, openAuthModal: vi.fn() }),
}));

const SET: PokemonSet = {
  id: 'tst',
  name: 'Test Harbor',
  series: 'Fixtures',
  printedTotal: 4,
  total: 4,
  releaseDate: '2026/01/01',
  images: { symbol: '', logo: '' },
} as unknown as PokemonSet;

const finish = (
  cardId: string,
  role: 'primary' | 'reverse',
  key: string,
  price: number | null
): NonNullable<SetTrackerCard['finishes']>[number] => ({
  slotId: `${cardId}::${role}`,
  role,
  finish: key.toLowerCase(),
  catalogKey: key,
  label: role === 'reverse' ? 'Reverse holo' : null,
  price,
  priceDate: price == null ? null : '2026-12-18',
  priceSource: price == null ? null : 'market_sync',
});

const pokemonCard = (
  n: number,
  name: string,
  rarity: string,
  finishes: NonNullable<SetTrackerCard['finishes']>
): SetTrackerCard => ({
  id: `tst-${n}`,
  name,
  number: String(n),
  rarity,
  images: { small: '', large: '' },
  set: { id: SET.id, name: SET.name, releaseDate: SET.releaseDate, total: 4 },
  marketPrice: finishes[0].price ?? 0,
  finishes,
});

/** Two commons with reverse holos (one reverse unpriced), one ultra, one card with no price at all. */
const pokemonCards = (): SetTrackerCard[] => [
  pokemonCard(1, 'Gull', 'Common', [
    finish('tst-1', 'primary', 'normal', 0.1),
    finish('tst-1', 'reverse', 'reverseHolofoil', 0.25),
  ]),
  pokemonCard(2, 'Buoy', 'Common', [
    finish('tst-2', 'primary', 'normal', 0.2),
    finish('tst-2', 'reverse', 'reverseHolofoil', null),
  ]),
  pokemonCard(3, 'Captain', 'Rare Ultra', [finish('tst-3', 'primary', 'holofoil', 40)]),
  pokemonCard(4, 'Fogbank', 'Rare Holo', [finish('tst-4', 'primary', 'holofoil', null)]),
];

const onePieceCard = (id: string, number: string, name: string, price: number): OnePieceCard =>
  ({
    id,
    name,
    number,
    cardImageId: id.includes('_p1') ? `${number}_p1` : number,
    rarity: 'SR',
    marketPrice: price,
    images: { small: '', large: '' },
    set: { id: 'OP-99', name: 'Fixture Seas', releaseDate: '', total: 2 },
  }) as unknown as OnePieceCard;

const onePieceCards = (): OnePieceCard[] => [
  onePieceCard('OP-99::OP99-001::Deckhand', 'OP99-001', 'Deckhand', 1.5),
  onePieceCard('OP-99::OP99-002::Navigator', 'OP99-002', 'Navigator', 2),
  onePieceCard('OP-99::OP99-002_p1::Navigator (Parallel)', 'OP99-002', 'Navigator (Parallel)', 30),
];

const emptyHistory = () => ({
  range: '90d' as const,
  requiredCount: 0,
  value: {
    points: [],
    basketCount: 0,
    stableCount: 0,
    observedCount: 0,
    excludedNoHistory: 0,
    excludedLateStart: 0,
    slotCoveragePct: 0,
    valueCoveragePct: null,
    meetsCoverageRule: false,
    startDate: null,
  },
  completion: null,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function GameButtons() {
  const { setGame } = useGame();
  return (
    <>
      <button type="button" onClick={() => setGame('onepiece')}>
        to one piece
      </button>
      <button type="button" onClick={() => setGame('pokemon')}>
        to pokemon
      </button>
    </>
  );
}

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

function renderPage(path: string, game: 'pokemon' | 'onepiece' = 'pokemon') {
  localStorage.setItem('tcgtracker_game', game);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <GameProvider>
        <GameButtons />
        <Where />
        <Routes>
          <Route path="/sets/:setId" element={<Page />} />
        </Routes>
      </GameProvider>
    </MemoryRouter>
  );
}

function Page() {
  const setId = useLocation().pathname.split('/').pop() as string;
  return <SetDetail setId={decodeURIComponent(setId)} onBack={() => {}} />;
}

const reconcile = () => screen.getByTestId('scope-reconcile').textContent ?? '';
const scopeLine = () => screen.getByTestId('scope-line').textContent ?? '';

let vault: VaultCard[] = [];

beforeEach(() => {
  localStorage.clear();
  vault = [];
  vi.spyOn(vaultService, 'getVaultCards').mockImplementation(() => vault);
  vi.spyOn(setTrackerService, 'getScopeHistory').mockResolvedValue(emptyHistory());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('set page: one scope on every panel', () => {
  beforeEach(() => {
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({
      set: SET,
      cards: pokemonCards(),
    });
  });

  it('opens on the numbered checklist; with nothing owned the cost to complete is the value', async () => {
    renderPage('/sets/tst');
    await screen.findByTestId('scope-reconcile');

    expect(scopeLine()).toContain('4 slots: 4 numbered cards');
    // 0.10 + 0.20 + 40.00; the unpriced card is counted and left out of every sum.
    expect(reconcile()).toContain('your part $0.00 + cost to complete $40.30 = set value $40.30.');
    expect(reconcile()).toContain('1 of 4 slots has no price and is in none of these sums.');

    const figures = screen.getByRole('region', { name: 'Numbered checklist summary' });
    expect(within(figures).getByText('3 of 4 slots priced', { exact: false })).toBeInTheDocument();
    expect(within(figures).getByText('at least')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Numbered checklist: 4 missing · at least $40.30 to complete · 3 of 4 priced'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Numbered checklist: 0 of 4 owned')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Numbered checklist: 0 of 4 owned, 0 percent' })
    ).toBeInTheDocument();
  });

  it('reads the scope from the URL and carries it to every panel', async () => {
    renderPage('/sets/tst?scope=master');
    await screen.findByTestId('scope-reconcile');

    expect(scopeLine()).toContain('6 slots: 4 numbered cards + 2 reverse holos');
    // The priced reverse holo joins both sides of the sum; the unpriced one joins neither.
    expect(reconcile()).toContain('your part $0.00 + cost to complete $40.55 = set value $40.55.');
    expect(reconcile()).toContain('2 of 6 slots have no price and are in none of these sums.');
    expect(
      screen.getByText('Master set: 6 missing · at least $40.55 to complete · 4 of 6 priced')
    ).toBeInTheDocument();
    expect(screen.getByText('Master set: 0 of 6 owned')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Master set/ })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await waitFor(() =>
      expect(setTrackerService.getScopeHistory).toHaveBeenLastCalledWith(
        'tst',
        '90d',
        expect.objectContaining({ kind: 'master' }),
        null,
        'pokemon'
      )
    );
  });

  it('the scope control writes the URL, and the figures follow it', async () => {
    renderPage('/sets/tst');
    await screen.findByTestId('scope-reconcile');

    fireEvent.click(screen.getByRole('radio', { name: /Master set/ }));
    expect(screen.getByTestId('where').textContent).toBe('/sets/tst?scope=master');
    expect(reconcile()).toContain('set value $40.55');

    fireEvent.click(screen.getByRole('radio', { name: /Custom/ }));
    expect(screen.getByTestId('where').textContent).toContain('scope=custom');
    fireEvent.click(screen.getByRole('checkbox', { name: /Numbered cards/ }));
    // Reverse holos only: one priced (0.25), one not.
    expect(scopeLine()).toContain('2 slots: 2 reverse holos');
    expect(reconcile()).toContain('cost to complete $0.25 = set value $0.25');

    fireEvent.click(screen.getByRole('radio', { name: /Numbered checklist/ }));
    expect(screen.getByTestId('where').textContent).toBe('/sets/tst');
    expect(reconcile()).toContain('set value $40.30');
  });

  it('a reverse-only owner fills one pocket under each scope, never two', async () => {
    vault = [
      {
        card: { ...pokemonCards()[0], preferredVariant: 'reverseHolofoil' },
        quantity: 1,
      } as unknown as VaultCard,
    ];
    renderPage('/sets/tst');
    await screen.findByTestId('scope-reconcile');
    expect(screen.getByText('Numbered checklist: 1 of 4 owned')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Master set/ }));
    expect(screen.getByText('Master set: 1 of 6 owned')).toBeInTheDocument();
    // The reverse copy is the owned part; the standard print is still to buy.
    expect(reconcile()).toContain('your part $0.25 + cost to complete $40.30 = set value $40.55.');
  });
});

describe('set page: a scope with no price at all', () => {
  it('says there is nothing to add up instead of printing three zeros', async () => {
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({
      set: SET,
      cards: [pokemonCards()[3]],
    });
    renderPage('/sets/tst');
    await screen.findByTestId('scope-reconcile');

    expect(reconcile()).not.toContain('$0.00');
    expect(reconcile()).toContain('The 1 slot has no price yet');
    const figures = screen.getByRole('region', { name: 'Numbered checklist summary' });
    expect(within(figures).getByText('Unknown')).toBeInTheDocument();
  });
});

describe('set page: switching game or set while a request is out', () => {
  it('drops a Pokémon response that lands after the switch to One Piece', async () => {
    const slowPokemon = deferred<{ set: PokemonSet; cards: SetTrackerCard[] }>();
    vi.spyOn(setTrackerService, 'getSetCards').mockReturnValue(slowPokemon.promise);
    const onePiece = deferred<OnePieceCard[]>();
    vi.spyOn(onePieceApi, 'getSetCards').mockReturnValue(onePiece.promise);

    renderPage('/sets/tst');
    fireEvent.click(screen.getByRole('button', { name: 'to one piece' }));
    await act(async () => {
      onePiece.resolve([]);
    });
    await act(async () => {
      slowPokemon.resolve({ set: SET, cards: pokemonCards() });
    });

    expect(screen.queryByText(/Gull/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Captain/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Test Harbor/)).not.toBeInTheDocument();
  });

  it('never shows the old game’s cards while the new game’s set is loading', async () => {
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({
      set: SET,
      cards: pokemonCards(),
    });
    const onePiece = deferred<OnePieceCard[]>();
    vi.spyOn(onePieceApi, 'getSetCards').mockReturnValue(onePiece.promise);

    renderPage('/sets/tst');
    await screen.findByTestId('scope-reconcile');
    expect(screen.getAllByText(/Gull/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'to one piece' }));
    // The One Piece request is still out: Pokémon cards must not be read as One Piece prints.
    expect(screen.queryByText(/Gull/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('scope-reconcile')).not.toBeInTheDocument();

    await act(async () => {
      onePiece.resolve(onePieceCards());
    });
    expect(scopeLine()).toContain('2 slots: 2 numbered cards');
    expect(reconcile()).toContain('cost to complete $3.50 = set value $3.50');
    expect(screen.queryByText(/Gull/)).not.toBeInTheDocument();
  });

  it('One Piece: parallels are their own slots in the master set, and the wording says print', async () => {
    vi.spyOn(onePieceApi, 'getSetCards').mockResolvedValue(onePieceCards());
    renderPage('/sets/OP-99?scope=master', 'onepiece');
    await screen.findByTestId('scope-reconcile');

    expect(scopeLine()).toContain('3 slots: 2 numbered cards + 1 parallel');
    expect(scopeLine()).toContain('Each copy fills only the slot of its own print.');
    expect(reconcile()).toContain('your part $0.00 + cost to complete $33.50 = set value $33.50.');
    expect(reconcile()).toContain('All 3 slots are priced.');
    await waitFor(() =>
      expect(setTrackerService.getScopeHistory).toHaveBeenLastCalledWith(
        'OP-99',
        '90d',
        expect.objectContaining({ kind: 'master' }),
        null,
        'onepiece'
      )
    );
  });
});

describe('set page: checklist rows, gaps and hand-offs', () => {
  beforeEach(() => {
    addToVaultProps.length = 0;
    // jsdom has no layout; the hand-offs scroll the checklist into view.
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({
      set: SET,
      cards: pokemonCards(),
    });
  });

  it('draws the list as kit card rows: one per slot, its own finish and price, unknown as unknown', async () => {
    renderPage('/sets/tst?view=list&scope=master');
    const list = await screen.findByRole('list', { name: /Test Harbor checklist/ });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(6);
    const buoyReverse = rows.find((r) => r.getAttribute('data-card-id') === 'tst-2::reverse')!;
    expect(buoyReverse.textContent).toContain('Reverse holo');
    expect(buoyReverse.textContent).toContain('No price');
    const gullReverse = rows.find((r) => r.getAttribute('data-card-id') === 'tst-1::reverse')!;
    expect(gullReverse.textContent).toContain('$0.25');
    expect(gullReverse.textContent).toContain('Not owned');
    // The name opens card research on the same finish, where the same quote is the headline.
    expect(within(gullReverse).getByRole('link', { name: 'Gull' }).getAttribute('href')).toBe(
      '/card/tst-1?finish=reverseHolofoil'
    );
  });

  it('adds a copy in the row’s own finish, with that finish’s market reference in cents', async () => {
    renderPage('/sets/tst?view=list&scope=master');
    const list = await screen.findByRole('list', { name: /Test Harbor checklist/ });
    const gullReverse = within(list)
      .getAllByRole('listitem')
      .find((r) => r.getAttribute('data-card-id') === 'tst-1::reverse')!;
    fireEvent.click(within(gullReverse).getByRole('button', { name: 'Add to vault' }));
    const open = addToVaultProps.filter((p) => p.isOpen).pop()!;
    expect(open.finish).toBe('reverseHolofoil');
    expect(open.marketReferenceCents).toBe(25);
  });

  it('a budget plan buys the cheapest priced gaps and opens the checklist on exactly those prints', async () => {
    renderPage('/sets/tst?view=list');
    await screen.findByTestId('scope-reconcile');
    fireEvent.change(screen.getByLabelText('Budget'), { target: { value: '0.35' } });
    expect(screen.getByText(/of the numbered checklist\./).textContent).toContain(
      '2 prints for $0.30'
    );
    expect(screen.getByText(/\$0\.05 left over/).textContent).toContain(
      '1 with no price, not planned'
    );

    const wishlist = screen.getByRole('link', { name: 'Wishlist targets' }).getAttribute('href')!;
    const query = new URLSearchParams(wishlist.split('?')[1]);
    expect(query.getAll('print')).toEqual(['tst-1|normal', 'tst-2|normal']);
    expect(query.get('set')).toBe('tst');
    expect(query.get('scope')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show the 2' }));
    const list = await screen.findByRole('list', { name: /Test Harbor checklist/ });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((r) => r.getAttribute('data-card-id'))
    ).toEqual(['tst-1::primary', 'tst-2::primary']);
    expect(screen.getByTestId('where').textContent).toContain('pick=tst-1%3A%3Aprimary');

    fireEvent.click(screen.getByRole('button', { name: 'Back to the whole checklist' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: /Test Harbor checklist/ })).getAllByRole('listitem')
      ).toHaveLength(4)
    );
  });

  it('names the rarest gaps and opens the checklist on that group alone', async () => {
    renderPage('/sets/tst?view=list');
    await screen.findByTestId('scope-reconcile');
    const heading = screen.getByRole('heading', { name: 'Rarest gaps' });
    const panel = heading.parentElement!;
    const groups = within(panel)
      .getAllByRole('listitem')
      .map((li) => li.querySelector('p')?.textContent);
    expect(groups).toEqual(['Rare Holo', 'Rare Ultra', 'Common']);
    fireEvent.click(within(panel).getAllByRole('button', { name: 'Show it' })[0]);
    const list = await screen.findByRole('list', { name: /Test Harbor checklist/ });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((r) => r.getAttribute('data-card-id'))
    ).toEqual(['tst-4::primary']);
  });
});

describe('set page: a set id this game’s catalog does not have', () => {
  it('says so instead of calling an empty set complete', async () => {
    vi.spyOn(onePieceApi, 'getSetCards').mockResolvedValue([]);
    // A Pokémon set page after switching the game to One Piece.
    renderPage('/sets/swsh7', 'onepiece');
    expect(await screen.findByText(/no cards for SWSH7/i)).toBeInTheDocument();
    expect(screen.queryByTestId('scope-reconcile')).not.toBeInTheDocument();
    expect(screen.queryByText('Complete')).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing left to buy')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /One Piece sets/ })).toBeInTheDocument();
  });

  it('a custom scope that asks for nothing is not called complete', async () => {
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({
      set: SET,
      cards: pokemonCards(),
    });
    renderPage('/sets/tst?scope=custom&parts=primary&rarity=Promo');
    await screen.findByTestId('scope-line');
    expect(screen.queryByText('Complete')).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing left to buy')).not.toBeInTheDocument();
    expect(screen.getAllByText(/asks for nothing/).length).toBeGreaterThan(0);
  });
});

describe('set page: keyboard focus follows a hand-off to the checklist', () => {
  it('lands on the checklist heading, and again after going back to the whole checklist', async () => {
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({
      set: SET,
      cards: pokemonCards(),
    });
    renderPage('/sets/tst?view=list');
    await screen.findByTestId('scope-reconcile');
    const panel = screen.getByRole('heading', { name: 'Rarest gaps' }).parentElement!;
    fireEvent.click(within(panel).getAllByRole('button', { name: 'Show it' })[0]);
    const heading = screen.getByRole('heading', { name: 'Checklist' });
    expect(document.activeElement).toBe(heading);

    fireEvent.click(await screen.findByRole('button', { name: 'Back to the whole checklist' }));
    expect(document.activeElement).toBe(heading);
  });
});

describe('set page: a copy recorded under another spelling of its print', () => {
  // Base Set style card: the catalog lists "unlimited" and "1stEdition"; an import
  // records the copy as "1st Edition Normal". It is the 1st Edition print.
  const lantern = (): SetTrackerCard =>
    pokemonCard(5, 'Lantern', 'Common', [
      finish('tst-5', 'primary', 'unlimited', 0.3),
      {
        ...finish('tst-5', 'primary', '1stEdition', 5),
        slotId: 'tst-5::1stedition',
        role: 'finish',
      },
    ]);

  it('fills that print, not the card’s standard one', async () => {
    vi.spyOn(setTrackerService, 'getSetCards').mockResolvedValue({ set: SET, cards: [lantern()] });
    vault = [
      {
        card: { ...lantern(), preferredVariant: '1stEditionNormal' },
        quantity: 1,
      } as unknown as VaultCard,
    ];
    renderPage('/sets/tst?scope=master');
    await screen.findByTestId('scope-reconcile');
    expect(screen.getByText('Master set: 1 of 2 owned')).toBeInTheDocument();
    expect(reconcile()).toContain('your part $5.00 + cost to complete $0.30 = set value $5.30.');
  });
});
