import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackShop } from '../components/PackShop';
import { PackOpeningModal } from '../components/PackOpeningModal';
import { SimulatedCollection } from '../simulatedCollection';
import { TieredPackService } from '../../../services/tieredPackService';
import { GameProvider, useGame } from '../../../contexts/GameContext';
import type { PackCatalog, PackDraw, PackGame, PackMode } from '../types';
import { catalogOf, drawResponse, memoryStorage, resolvedPull } from './fixtures';

// These render whole pages with fake timers; the time limit only guards against a
// hang, and a machine shared by many test runs can take more than 5 s to render.
vi.setConfig({ testTimeout: 20_000 });

// The shared modal shell brings a focus trap and a 3D backdrop; neither is what
// these tests are about.
vi.mock('../../../components/common/Modal', () => ({
  Modal: ({
    isOpen,
    children,
    footer,
    ariaLabel,
  }: {
    isOpen: boolean;
    children: React.ReactNode;
    footer?: React.ReactNode;
    ariaLabel?: string;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label={ariaLabel}>
        {children}
        <div>{footer}</div>
      </div>
    ) : null,
}));
vi.mock('../components/PackOpeningScene', () => ({ default: () => null }));

const onePieceCatalog = (): PackCatalog => ({ ...catalogOf(), game: 'onepiece', slabs: false });

interface DrawCall {
  body: { drawId: string; game: PackGame; packId: string; mode: PackMode };
  signal: AbortSignal | null | undefined;
  answer: (status: number, body: unknown) => void;
}

/** A real pack client over a fake network: catalogs answer at once, draws wait for the test. */
function networkService() {
  const catalogRequests: string[] = [];
  const draws: DrawCall[] = [];
  const service = new TieredPackService({
    fetch: ((input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes('/api/packs/tiered?game=')) {
        catalogRequests.push(url);
        const catalog = url.endsWith('game=onepiece') ? onePieceCatalog() : catalogOf();
        return Promise.resolve({
          status: 200,
          ok: true,
          json: async () => catalog,
        } as Response);
      }
      return new Promise<Response>((resolve, reject) => {
        // Like a real fetch, an aborted request rejects.
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError'))
        );
        draws.push({
          body: JSON.parse(String(init.body)),
          signal: init.signal,
          answer: (status, body) =>
            resolve({ status, ok: status < 400, json: async () => body } as Response),
        });
      });
    }) as typeof fetch,
    apiUrl: () => 'http://api.test',
    now: () => new Date('2026-12-01T10:00:00.000Z'),
    randomId: () => `draw-switch-${draws.length + 1}`,
    storage: () => memoryStorage(),
  });
  return { service, catalogRequests, draws };
}

/** Stands in for the header's game switch. */
function GameButtons() {
  const { setGame } = useGame();
  return (
    <div>
      <button type="button" onClick={() => setGame('pokemon')}>
        Use Pokémon
      </button>
      <button type="button" onClick={() => setGame('onepiece')}>
        Use One Piece
      </button>
    </div>
  );
}

const flush = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

async function renderShopWithBothCatalogs() {
  localStorage.setItem('tcgtracker_game', 'pokemon');
  const network = networkService();
  const storage = memoryStorage();
  const collection = new SimulatedCollection({ storage: () => storage, account: () => null });
  render(
    <MemoryRouter initialEntries={['/packs']}>
      <GameProvider>
        <GameButtons />
        <PackShop service={network.service} collection={collection} />
      </GameProvider>
    </MemoryRouter>
  );
  await flush();
  // Visit One Piece once so both catalogs are cached, the case where a pack id
  // from one game also exists in the other.
  fireEvent.click(screen.getByRole('button', { name: 'Use One Piece' }));
  await flush();
  fireEvent.click(screen.getByRole('button', { name: 'Use Pokémon' }));
  await flush();
  expect(network.catalogRequests).toEqual([
    'http://api.test/api/packs/tiered?game=pokemon',
    'http://api.test/api/packs/tiered?game=onepiece',
  ]);
  return { ...network, collection };
}

function openStarterPack() {
  const card = screen.getByRole('heading', { name: 'Starter Pack' }).closest('li') as HTMLElement;
  fireEvent.click(within(card).getByRole('button', { name: 'Open pack' }));
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('switching games while a play-money rip is in flight', () => {
  it('drops the rip: the request is aborted and no Pokémon pull shows under One Piece', async () => {
    const { service, draws } = await renderShopWithBothCatalogs();
    openStarterPack();
    fireEvent.click(screen.getByRole('button', { name: 'Rip it open' }));
    await flush();
    expect(draws).toHaveLength(1);
    expect(draws[0].body.game).toBe('pokemon');

    fireEvent.click(screen.getByRole('button', { name: 'Use One Piece' }));
    await flush();

    expect(draws[0].signal?.aborted).toBe(true);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'One Piece play-money packs'
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await flush(10_000);
    expect(screen.queryByText('Glimmering Testmon')).not.toBeInTheDocument();
    expect(service.getHistory('onepiece').packsOpened).toBe(0);
    expect(service.getHistory('pokemon').packsOpened).toBe(0);
  });

  it('closes a pack dialog left open, and it does not reopen when switching back', async () => {
    await renderShopWithBothCatalogs();
    openStarterPack();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Use One Piece' }));
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Use Pokémon' }));
    await flush();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the other game’s pack as a draw for that game', async () => {
    const { draws } = await renderShopWithBothCatalogs();
    fireEvent.click(screen.getByRole('button', { name: 'Use One Piece' }));
    await flush();
    openStarterPack();
    fireEvent.click(screen.getByRole('button', { name: 'Rip it open' }));
    await flush();
    expect(draws).toHaveLength(1);
    expect(draws[0].body.game).toBe('onepiece');
  });
});

describe('the pack dialog', () => {
  it('draws for the game whose odds it shows, whatever the context says', () => {
    const createDraw = vi.fn(
      (packId: string, mode: PackMode, game: PackGame): PackDraw => ({
        drawId: 'draw-op-1',
        packId,
        mode,
        game,
        createdAt: '2026-12-01T10:00:00.000Z',
      })
    );
    const resolveDraw = vi.fn(() => new Promise<ReturnType<typeof resolvedPull>>(() => {}));
    const catalog = onePieceCatalog();
    render(
      <PackOpeningModal
        pack={catalog.packs[0]}
        catalog={catalog}
        isOpen
        onClose={() => {}}
        service={{ createDraw, resolveDraw }}
        collection={{ add: () => 0, has: () => false }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rip it open' }));
    expect(createDraw).toHaveBeenCalledWith('starter-25', 'normal', 'onepiece');
  });

  it('a late answer for an abandoned draw is never recorded as this game’s opening', async () => {
    const { service, draws } = await renderShopWithBothCatalogs();
    openStarterPack();
    fireEvent.click(screen.getByRole('button', { name: 'Rip it open' }));
    await flush();
    const late = draws[0];

    fireEvent.click(screen.getByRole('button', { name: 'Use One Piece' }));
    await flush();
    // The answer arrives anyway (the abort lost the race on the wire).
    late.answer(200, drawResponse(late.body as unknown as PackDraw));
    await flush();

    expect(screen.queryByText('Glimmering Testmon')).not.toBeInTheDocument();
    expect(service.getHistory('onepiece').packsOpened).toBe(0);
  });
});
