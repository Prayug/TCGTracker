import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenPacksPage } from '../OpenPacksPage';
import { GameProvider } from '../../../../contexts/GameContext';
import { ALL_SET_CONFIGS } from '../../data/setConfigs';
import type { OpeningKind, OpeningResult, SetOpening } from '../../services/onePiecePackService';
import type { OpenedPack, PullCard } from '../../types';

// These render whole pages with fake timers; the time limit only guards against a
// hang, and a machine shared by many test runs can take more than 5 s to render.
vi.setConfig({ testTimeout: 20_000 });

// Reviewer's attack: a pack saved from its dialog and then again with the
// page's "Save all" must not land in the simulated collection twice, and
// pressing "Save all" twice must not double the session either.

vi.mock('../PackRevealModal', () => ({
  PackRevealModal: ({
    isOpen,
    pack,
    onSave,
    onClose,
  }: {
    isOpen: boolean;
    pack: OpenedPack | null;
    onSave: (cards: PullCard[], code: string, setName: string) => boolean;
    onClose: () => void;
  }) =>
    isOpen && pack ? (
      <div role="dialog">
        <button type="button" onClick={() => onSave(pack.cards, pack.code, pack.setName)}>
          dialog: save
        </button>
        <button type="button" onClick={onClose}>
          dialog: close
        </button>
      </div>
    ) : null,
}));
vi.mock('../BoxSessionModal', () => ({ BoxSessionModal: () => null }));
vi.mock('../BulkOpenModal', () => ({ BulkOpenModal: () => null }));
vi.mock('../PullsCollection', () => ({ PullsCollection: () => null }));

const op05 = ALL_SET_CONFIGS.find((cfg) => cfg.code === 'OP-05')!;

const card = (id: string): PullCard => ({
  id,
  name: `Card ${id}`,
  number: id,
  rarity: 'C',
  marketPrice: 0.25,
  isChase: false,
});

function simulator() {
  let seeds = 0;
  return {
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
      async (opening: SetOpening): Promise<OpeningResult> => ({
        kind: 'pack',
        pack: {
          id: `pack-${opening.seed}`,
          code: 'OP-05',
          setName: op05.name,
          cards: [card(`${opening.seed}-a`), card(`${opening.seed}-b`)],
          openedAt: '2026-12-01T10:00:00.000Z',
          mode: 'pack',
        },
      })
    ),
    savePulls: vi.fn((_cards: PullCard[], _code: string, _setName: string) => true),
  };
}

const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem('tcgtracker_game', 'onepiece');
});

afterEach(() => {
  vi.useRealTimers();
});

function renderPage() {
  const service = simulator();
  render(
    <MemoryRouter initialEntries={['/open']}>
      <GameProvider>
        <OpenPacksPage service={service} />
      </GameProvider>
    </MemoryRouter>
  );
  return service;
}

const savedIds = (service: ReturnType<typeof simulator>) =>
  service.savePulls.mock.calls.flatMap(([cards]) => cards.map((c) => c.id));

describe('saving One Piece session pulls', () => {
  it('saves a pack once, whether from its dialog or from Save all', async () => {
    const service = renderPage();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: save' }));
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));

    // A second pack, not saved from its dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save all to simulated collection' }));
    expect(savedIds(service)).toEqual(['seed-1-a', 'seed-1-b', 'seed-2-a', 'seed-2-b']);
    expect(screen.getByRole('button', { name: 'All session pulls saved' })).toBeDisabled();
  });

  it('does not save the session twice when Save all is pressed twice', async () => {
    const service = renderPage();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));

    const saveAll = screen.getByRole('button', { name: 'Save all to simulated collection' });
    fireEvent.click(saveAll);
    fireEvent.click(saveAll);
    expect(service.savePulls).toHaveBeenCalledTimes(1);

    // A new pack makes Save all useful again, for that pack only.
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save all to simulated collection' }));
    expect(savedIds(service)).toEqual(['seed-1-a', 'seed-1-b', 'seed-2-a', 'seed-2-b']);
  });

  it('keeps unsaved packs unsaved when the browser refuses the write', async () => {
    const service = renderPage();
    service.savePulls.mockReturnValueOnce(false);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save all to simulated collection' }));
    expect(screen.getByRole('alert')).toHaveTextContent('refused the save');
    // Trying again still offers the same pulls.
    fireEvent.click(screen.getByRole('button', { name: 'Save all to simulated collection' }));
    expect(savedIds(service)).toEqual(['seed-1-a', 'seed-1-b', 'seed-1-a', 'seed-1-b']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('the session total', () => {
  it('stays unknown, never $0.00, when no pulled card has a price', async () => {
    const service = renderPage();
    service.resolveOpening.mockImplementationOnce(
      async (opening: SetOpening): Promise<OpeningResult> => ({
        kind: 'pack',
        pack: {
          id: `pack-${opening.seed}`,
          code: 'OP-05',
          setName: op05.name,
          cards: [
            { ...card('unpriced-a'), marketPrice: undefined },
            { ...card('unpriced-b'), marketPrice: undefined },
          ],
          openedAt: '2026-12-01T10:00:00.000Z',
          mode: 'pack',
        },
      })
    );
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));

    const totals = screen.getByText('2 cards').parentElement as HTMLElement;
    expect(totals).not.toHaveTextContent('$0.00');
    expect(totals).toHaveTextContent('No market price yet · 2 unpriced');
  });

  it('adds priced cards in whole cents', async () => {
    renderPage();
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open a pack' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'dialog: close' }));
    const totals = screen.getByText('2 cards').parentElement as HTMLElement;
    expect(totals).toHaveTextContent('$0.50 market');
  });
});
