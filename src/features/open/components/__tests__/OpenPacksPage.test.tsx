import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenPacksPage } from '../OpenPacksPage';
import { GameProvider } from '../../../../contexts/GameContext';
import { ALL_SET_CONFIGS } from '../../data/setConfigs';
import {
  OpeningKind,
  OpeningResult,
  SetOpening,
  SetSimError,
} from '../../services/onePiecePackService';
import type { OpenedPack } from '../../types';

// The dialogs have their own tests; here they only show that a result arrived.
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
  reject: (error: unknown) => void;
}

/** A set simulator whose rips the test answers by hand. */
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
        new Promise<OpeningResult>((resolve, reject) => {
          pending.push({ opening, signal: options.signal, resolve, reject });
        })
    ),
    savePulls: vi.fn(() => true),
  };
}

function packResult(id: string): OpeningResult {
  return {
    kind: 'pack',
    pack: {
      id,
      code: 'OP-05',
      setName: op05.name,
      cards: [],
      openedAt: '2026-12-01T10:00:00.000Z',
      mode: 'pack',
    },
  };
}

function renderPage(game: 'pokemon' | 'onepiece') {
  localStorage.setItem('tcgtracker_game', game);
  const service = slowSimulator();
  const view = render(
    <MemoryRouter initialEntries={['/open']}>
      <GameProvider>
        <OpenPacksPage service={service} />
      </GameProvider>
    </MemoryRouter>
  );
  return { service, ...view };
}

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

describe('the One Piece set simulator with Pokémon selected', () => {
  it('stays closed, says why, and loads nothing from the One Piece catalog', async () => {
    const { service } = renderPage('pokemon');
    await flush();

    expect(screen.getByRole('heading', { name: 'One Piece set simulator' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'You have Pokémon selected' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open a pack' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Set')).not.toBeInTheDocument();
    expect(service.getOpenableSets).not.toHaveBeenCalled();
    expect(service.getOdds).not.toHaveBeenCalled();
    // The way out names the Pokémon simulator for what it is.
    expect(screen.getByRole('link', { name: 'Pokémon play-money packs' })).toHaveAttribute(
      'href',
      '/packs'
    );
  });

  it('opens once the game is switched, and remembers the switch', async () => {
    const { service } = renderPage('pokemon');
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Switch to One Piece' }));
    await flush();

    expect(localStorage.getItem('tcgtracker_game')).toBe('onepiece');
    expect(service.getOpenableSets).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Open a pack' })).toBeEnabled();
    expect(screen.queryByText('You have Pokémon selected')).not.toBeInTheDocument();
  });

  it('names both simulators in its navigation under either game', async () => {
    renderPage('pokemon');
    await flush();
    const nav = screen.getByRole('navigation', { name: 'Pack simulators' });
    expect(nav).toHaveTextContent('Pokémon play-money packs');
    expect(nav).toHaveTextContent('One Piece set simulator');
  });
});

describe('a slow One Piece rip', () => {
  it('says what it is opening, then that it is slow, with a cancel', async () => {
    const { service } = renderPage('onepiece');
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();

    expect(screen.getByRole('status')).toHaveTextContent('Opening a OP-05 pack…');
    expect(screen.getByRole('status')).not.toHaveTextContent('longer than usual');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    // One rip at a time: the buttons wait for this one.
    expect(screen.getByRole('button', { name: 'Open a pack' })).toBeDisabled();
    expect(service.resolveOpening).toHaveBeenCalledTimes(1);

    await flush(2500);
    expect(screen.getByRole('status')).toHaveTextContent('taking longer than usual');
  });

  it('can be cancelled: the request is aborted and a late answer opens nothing', async () => {
    const { service } = renderPage('onepiece');
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await flush();

    expect(service.pending[0].signal?.aborted).toBe(true);
    expect(screen.queryByText(/Opening a OP-05 pack/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open a pack' })).toBeEnabled();

    service.pending[0].resolve(packResult('late-pack'));
    await flush(5000);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('Your pulled cards')).not.toBeInTheDocument();
  });

  it('is aborted when the page goes away', async () => {
    const { service, unmount } = renderPage('onepiece');
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    expect(service.pending[0].signal?.aborted).toBe(false);

    unmount();

    expect(service.pending[0].signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a One Piece rip that fails', () => {
  it('is retried as the same opening, so nothing is rolled a second time', async () => {
    const { service } = renderPage('onepiece');
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();

    service.pending[0].reject(
      new SetSimError('timeout', 'The OP-05 card list did not load within 12 seconds.')
    );
    await flush();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t open a OP-05 pack');
    expect(alert).toHaveTextContent('did not load within 12 seconds');
    expect(alert).toHaveTextContent('Trying again opens the same packs');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();

    expect(service.createOpening).toHaveBeenCalledTimes(1);
    expect(service.resolveOpening).toHaveBeenCalledTimes(2);
    expect(service.pending[1].opening).toBe(service.pending[0].opening);
    expect(service.pending[1].opening.seed).toBe('seed-1');

    service.pending[1].resolve(packResult('pack-1'));
    await flush();
    expect(screen.getByRole('dialog')).toHaveTextContent('opened pack-1');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('offers no retry when asking again cannot help', async () => {
    const { service } = renderPage('onepiece');
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();

    service.pending[0].reject(
      new SetSimError(
        'empty',
        'The catalog has no cards for OP-05 yet, so there is nothing to open.'
      )
    );
    await flush();

    expect(screen.getByRole('alert')).toHaveTextContent('nothing to open');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opening again after a result is a new opening', async () => {
    const { service } = renderPage('onepiece');
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    service.pending[0].resolve(packResult('pack-1'));
    await flush();

    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();

    expect(service.createOpening).toHaveBeenCalledTimes(2);
    expect(service.pending[1].opening.seed).toBe('seed-2');
  });
});
