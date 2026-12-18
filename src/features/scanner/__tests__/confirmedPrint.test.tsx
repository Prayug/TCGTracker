import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { IdentifyCandidate } from '../../../services/cardScannerApi';
import type { PokemonCard } from '../../../types/pokemon';

const getOnePiece = vi.fn();
const getPokemon = vi.fn();
const vaultProps: Array<Record<string, unknown>> = [];

vi.mock('../../../services/onepieceApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/onepieceApi')>();
  return {
    ...actual,
    // Keep the real instance's methods (price reading) and replace only the lookup.
    onePieceApi: Object.assign(
      Object.create(Object.getPrototypeOf(actual.onePieceApi) as object) as object,
      actual.onePieceApi,
      { getCardById: (id: string) => getOnePiece(id) }
    ),
  };
});
vi.mock('../../../services/pokemonApi', () => ({
  pokemonApi: { getCardById: (id: string) => getPokemon(id) },
}));
vi.mock('../../../components/common/OnboardingChecklist', () => ({
  markOnboardingStep: vi.fn(),
}));
vi.mock('../components/ScanVisuals', () => ({
  MatchCompare: () => <div data-testid="match" />,
}));
vi.mock('../../vault/components/AddToVaultModal', () => ({
  AddToVaultModal: (props: Record<string, unknown>) => {
    vaultProps.push(props);
    return props.isOpen ? (
      <button type="button" onClick={() => (props.onSuccess as () => void)()}>
        Save lot
      </button>
    ) : null;
  },
}));

import { OnePieceAmbiguousIdError } from '../../../services/onepieceApi';
import { ConfirmedPrint } from '../components/ScanResultActions';

const luffy: IdentifyCandidate = {
  cardId: 'OP05-119_p1',
  game: 'onepiece',
  name: 'Monkey.D.Luffy',
  setCode: 'OP-05',
  setName: 'Awakening of the New Era',
  number: 'OP05-119',
  denominator: null,
  language: 'en',
  rarity: 'SEC',
  score: 0.91,
  evidence: [],
};

const printings = [1, 2].map((i) => ({
  catalogId: `OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel ${i})`,
  cardImageId: 'OP05-119_p1',
  cardSetId: 'OP05-119',
  cardName: `Monkey.D.Luffy (Parallel ${i})`,
  setId: 'OP-05',
  setName: 'Awakening of the New Era',
}));

const pikachu: IdentifyCandidate = {
  ...luffy,
  cardId: 'swsh4-44',
  game: 'pokemon',
  name: 'Pikachu',
  setCode: 'swsh4',
  setName: 'Vivid Voltage',
  number: '44',
};

const pikachuCard = {
  id: 'swsh4-44',
  name: 'Pikachu',
  number: '44',
  set: { id: 'swsh4', name: 'Vivid Voltage', series: 'Sword & Shield' },
  images: { small: '', large: '' },
  tcgplayer: {
    prices: {
      normal: { low: 0.1, mid: 0.25, high: 1, market: 0.2 },
      reverseHolofoil: { low: 0.5, mid: 1, high: 3, market: 1.15 },
    },
  },
} as unknown as PokemonCard;

function renderPrint(candidate: IdentifyCandidate, onResolve = vi.fn()) {
  // The saved state lives on the capture draft in the app; a small holder stands in here.
  function Holder() {
    const [saved, setSaved] = useState(false);
    const [finish, setFinish] = useState<string | null>(null);
    return (
      <ConfirmedPrint
        candidate={candidate}
        photo="data:image/jpeg;base64,AAAA"
        onChange={vi.fn()}
        onResolve={onResolve}
        onEstimate={vi.fn()}
        onScanAnother={vi.fn()}
        savedToVault={saved}
        onSaved={() => setSaved(true)}
        finish={finish}
        onFinish={setFinish}
      />
    );
  }
  render(
    <MemoryRouter>
      <Holder />
    </MemoryRouter>
  );
  return onResolve;
}

beforeEach(() => {
  getOnePiece.mockReset();
  getPokemon.mockReset();
  vaultProps.length = 0;
});

describe('a confirmed print with several One Piece printings behind its id', () => {
  it('asks which printing, shows no price, and resolves by catalog id', async () => {
    getOnePiece.mockRejectedValue(new OnePieceAmbiguousIdError('OP05-119_p1', printings));
    const onResolve = renderPrint(luffy);

    expect(
      await screen.findByText('2 printings carry OP05-119_p1. Which one is yours?')
    ).toBeTruthy();
    expect(screen.queryByText('Market price, ungraded')).toBeNull();
    expect(screen.queryByText(/did not answer/)).toBeNull();
    expect(
      (screen.getByRole('button', { name: /Add to vault/ }) as HTMLButtonElement).disabled
    ).toBe(true);

    fireEvent.click(screen.getByText('Monkey.D.Luffy (Parallel 2)'));
    expect(onResolve).toHaveBeenCalledWith(
      expect.objectContaining({
        cardId: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel 2)',
        name: 'Monkey.D.Luffy (Parallel 2)',
        game: 'onepiece',
      })
    );
  });

  it('prices a resolved printing and names no finish for the vault', async () => {
    getOnePiece.mockResolvedValue({
      id: printings[1].catalogId,
      name: 'Monkey.D.Luffy (Parallel 2)',
      images: { small: '', large: '' },
      set: { id: 'OP-05', name: 'Awakening of the New Era' },
      number: 'OP05-119',
      marketPrice: 412.5,
    });
    renderPrint({ ...luffy, cardId: printings[1].catalogId, name: 'Monkey.D.Luffy (Parallel 2)' });
    expect(await screen.findByText('Market price, ungraded')).toBeTruthy();
    expect(screen.queryByText('Which finish is your copy?')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Add to vault/ }));
    const open = vaultProps.filter((p) => p.isOpen).at(-1);
    expect(open).toMatchObject({ finish: null, marketReferenceCents: 41250, game: 'onepiece' });
  });

  it('still says the catalog did not answer for any other failure', async () => {
    getOnePiece.mockRejectedValue(new Error('API 500'));
    renderPrint(luffy);
    expect(await screen.findByText(/did not answer/)).toBeTruthy();
  });
});

describe('a confirmed Pokémon print with more than one finish', () => {
  it('prices the finish the collector picks and hands exactly that finish to the vault', async () => {
    getPokemon.mockResolvedValue(pikachuCard);
    renderPrint(pikachu);

    const label = await screen.findByText('Market price, ungraded · Normal');
    const shown = () => label.parentElement?.querySelector('.font-mono')?.textContent;
    expect(shown()).toBe('$0.20');

    fireEvent.click(screen.getByLabelText('Reverse Holofoil'));
    expect(label.textContent).toBe('Market price, ungraded · Reverse Holofoil');
    expect(shown()).toBe('$1.15');

    fireEvent.click(screen.getByRole('button', { name: /Add to vault/ }));
    const open = vaultProps.filter((p) => p.isOpen).at(-1);
    expect(open).toMatchObject({ finish: 'reverseHolofoil', marketReferenceCents: 115 });
  });

  it('saves the photographed copy once: the action becomes a done state', async () => {
    getPokemon.mockResolvedValue(pikachuCard);
    renderPrint(pikachu);
    await screen.findByText('Market price, ungraded · Normal');

    fireEvent.click(screen.getByRole('button', { name: /Add to vault/ }));
    act(() => {
      fireEvent.click(screen.getByText('Save lot'));
    });

    await waitFor(() => expect(screen.getByRole('button', { name: /In your vault/ })).toBeTruthy());
    const done = screen.getByRole('button', { name: /In your vault/ }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    fireEvent.click(done);
    expect(screen.queryByText('Save lot')).toBeNull();
    expect((screen.getByLabelText('Reverse Holofoil') as HTMLInputElement).disabled).toBe(true);
  });

  it('reads as saved when the draft says these photos are already a vault lot', async () => {
    getPokemon.mockResolvedValue(pikachuCard);
    render(
      <MemoryRouter>
        <ConfirmedPrint
          candidate={pikachu}
          photo="data:image/jpeg;base64,AAAA"
          onChange={vi.fn()}
          onResolve={vi.fn()}
          onEstimate={vi.fn()}
          onScanAnother={vi.fn()}
          savedToVault
          onSaved={vi.fn()}
          finish={null}
          onFinish={vi.fn()}
        />
      </MemoryRouter>
    );
    await screen.findByText('Market price, ungraded · Normal');
    expect(
      (screen.getByRole('button', { name: /In your vault/ }) as HTMLButtonElement).disabled
    ).toBe(true);
  });
});
