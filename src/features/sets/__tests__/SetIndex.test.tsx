import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SetIndex } from '../components/SetIndex';
import { GameProvider, useGame } from '../../../contexts/GameContext';
import { setTrackerService, type SetListEntry } from '../../../services/setTrackerService';
import { onePieceApi } from '../../../services/onepieceApi';
import { vaultService } from '../../../services/vaultService';
import type { OnePieceSet } from '../../../types/onepiece';

const POKEMON: SetListEntry[] = [
  {
    id: 'tst1',
    name: 'Harbor Lights',
    series: 'Fixtures',
    printedTotal: 10,
    total: 10,
    releaseDate: '2021/08/27',
    era: 'swsh',
    eraLabel: 'Sword & Shield',
    images: { symbol: '', logo: '' },
    language: 'en',
  } as unknown as SetListEntry,
];

const ONE_PIECE: OnePieceSet[] = [
  { id: 'OP-09', name: 'Tide of Fixtures', total: 12 } as unknown as OnePieceSet,
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

function renderIndex(game: 'pokemon' | 'onepiece' = 'pokemon') {
  localStorage.setItem('tcgtracker_game', game);
  return render(
    <MemoryRouter initialEntries={['/sets']}>
      <GameProvider>
        <GameButtons />
        <SetIndex onSelectSet={() => {}} />
      </GameProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(vaultService, 'getVaultCards').mockReturnValue([]);
  vi.spyOn(vaultService, 'getActivity').mockReturnValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('set archive: switching game while the set list is out', () => {
  it('drops a Pokémon set list that lands after the switch to One Piece', async () => {
    const slowPokemon = deferred<SetListEntry[]>();
    vi.spyOn(setTrackerService, 'getSets').mockReturnValue(slowPokemon.promise);
    vi.spyOn(onePieceApi, 'getSets').mockResolvedValue(ONE_PIECE);

    renderIndex('pokemon');
    fireEvent.click(screen.getByRole('button', { name: 'to one piece' }));
    expect(await screen.findByText('Tide of Fixtures')).toBeInTheDocument();

    await act(async () => {
      slowPokemon.resolve(POKEMON);
    });

    expect(screen.getByText('Tide of Fixtures')).toBeInTheDocument();
    expect(screen.queryByText('Harbor Lights')).not.toBeInTheDocument();
  });

  it('never files the old game’s sets under the new game while its list loads', async () => {
    vi.spyOn(setTrackerService, 'getSets').mockResolvedValue(POKEMON);
    const onePiece = deferred<OnePieceSet[]>();
    vi.spyOn(onePieceApi, 'getSets').mockReturnValue(onePiece.promise);

    renderIndex('pokemon');
    expect(await screen.findByText('Harbor Lights')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'to one piece' }));
    await waitFor(() => expect(screen.queryByText('Harbor Lights')).not.toBeInTheDocument());
    expect(screen.getByText('One Piece set archive')).toBeInTheDocument();

    await act(async () => {
      onePiece.resolve(ONE_PIECE);
    });
    expect(screen.getByText('Tide of Fixtures')).toBeInTheDocument();
  });
});

describe('set archive: pins', () => {
  it('a pinned set moves to Your sets at once and stays pinned after a reload', async () => {
    vi.spyOn(setTrackerService, 'getSets').mockResolvedValue(POKEMON);
    const first = renderIndex('pokemon');
    await screen.findByText('Harbor Lights');
    expect(screen.queryByRole('heading', { name: 'Your sets' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Pin Harbor Lights' }));
    expect(screen.getByRole('heading', { name: 'Your sets' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Unpin Harbor Lights' })).toHaveLength(2);

    first.unmount();
    renderIndex('pokemon');
    await screen.findByRole('heading', { name: 'Your sets' });
  });
});
