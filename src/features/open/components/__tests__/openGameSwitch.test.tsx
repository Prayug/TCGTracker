import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenPacksPage } from '../OpenPacksPage';
import { GameProvider, useGame } from '../../../../contexts/GameContext';
import { ALL_SET_CONFIGS } from '../../data/setConfigs';
import type { OpeningKind, OpeningResult, SetOpening } from '../../services/onePiecePackService';
import type { OpenedPack } from '../../types';

// These render whole pages with fake timers; the time limit only guards against a
// hang, and a machine shared by many test runs can take more than 5 s to render.
vi.setConfig({ testTimeout: 20_000 });

// Reviewer's attack: the game changes while a One Piece rip is still out. The
// simulator must drop the rip, never show its result under the Pokémon header,
// and not pop it open when One Piece comes back.

vi.mock('../PackRevealModal', () => ({
  PackRevealModal: ({ isOpen, pack }: { isOpen: boolean; pack: OpenedPack | null }) =>
    isOpen ? <div role="dialog">opened {pack?.id}</div> : null,
}));
vi.mock('../BoxSessionModal', () => ({ BoxSessionModal: () => null }));
vi.mock('../BulkOpenModal', () => ({ BulkOpenModal: () => null }));
vi.mock('../PullsCollection', () => ({ PullsCollection: () => null }));

const op05 = ALL_SET_CONFIGS.find((cfg) => cfg.code === 'OP-05')!;

interface Pending {
  opening: SetOpening;
  signal?: AbortSignal;
  resolve: (result: OpeningResult) => void;
}

function slowSimulator() {
  const pending: Pending[] = [];
  let seeds = 0;
  return {
    pending,
    getOpenableSets: vi.fn(async () => [op05]),
    getOdds: vi.fn(async () => ({ rows: [], meta: { count: 0 }, chase: [] })),
    createOpening: vi.fn(
      (kind: OpeningKind, code: string, boxCount = 1): SetOpening => ({
        seed: `seed-${++seeds}`,
        kind,
        code,
        boxCount,
        createdAt: '2026-12-01T10:00:00.000Z',
      })
    ),
    resolveOpening: vi.fn(
      (opening: SetOpening, options: { signal?: AbortSignal } = {}) =>
        new Promise<OpeningResult>((resolve) => {
          pending.push({ opening, signal: options.signal, resolve });
        })
    ),
    savePulls: vi.fn(() => true),
  };
}

const packResult = (id: string): OpeningResult => ({
  kind: 'pack',
  pack: {
    id,
    code: 'OP-05',
    setName: op05.name,
    cards: [],
    openedAt: '2026-12-01T10:00:00.000Z',
    mode: 'pack',
  },
});

/** A stand-in for the header's game switch. */
const GameSwitch: React.FC = () => {
  const { setGame } = useGame();
  return (
    <>
      <button type="button" onClick={() => setGame('pokemon')}>
        test: Pokémon
      </button>
      <button type="button" onClick={() => setGame('onepiece')}>
        test: One Piece
      </button>
    </>
  );
};

const flush = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('switching games while a One Piece rip is out', () => {
  it('drops the rip and never shows its pack, under either game', async () => {
    localStorage.setItem('tcgtracker_game', 'onepiece');
    const service = slowSimulator();
    render(
      <MemoryRouter initialEntries={['/open']}>
        <GameProvider>
          <GameSwitch />
          <OpenPacksPage service={service} />
        </GameProvider>
      </MemoryRouter>
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    const rip = service.pending[0];
    expect(rip.signal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'test: Pokémon' }));
    expect(rip.signal?.aborted).toBe(true);
    expect(screen.getByRole('heading', { name: 'You have Pokémon selected' })).toBeInTheDocument();
    await flush();
    // The slow-rip timer went with the rip.
    expect(vi.getTimerCount()).toBe(0);

    // The late answer lands while Pokémon is selected: nothing opens.
    await act(async () => {
      rip.resolve(packResult('late-pack'));
    });
    await flush(3000);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Back to One Piece: a fresh simulator, with no trace of the dropped rip.
    fireEvent.click(screen.getByRole('button', { name: 'test: One Piece' }));
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Your pulled cards')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open a pack' })).toBeEnabled();
  });
});
