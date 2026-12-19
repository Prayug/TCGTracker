import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackOpeningModal } from '../components/PackOpeningModal';
import { SimulatedCollection } from '../simulatedCollection';
import { vaultService } from '../../../services/vaultService';
import { PackRequestError } from '../types';
import type { CatalogPack, PackDraw, PackGame, PackMode, ResolvedPull } from '../types';
import { catalogOf, memoryStorage, resolvedPull, starterPack, warmingPool } from './fixtures';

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

const scene = vi.hoisted(() => ({ mounted: 0, unmounted: 0 }));
vi.mock('../components/PackOpeningScene', async () => {
  const react = await import('react');
  return {
    default: ({ onComplete }: { onComplete?: () => void }) => {
      react.useEffect(() => {
        scene.mounted += 1;
        return () => {
          scene.unmounted += 1;
        };
      }, []);
      return (
        <button type="button" data-testid="pack-scene" onClick={onComplete}>
          3D scene
        </button>
      );
    },
  };
});

interface Pending {
  draw: PackDraw;
  signal?: AbortSignal;
  resolve: (pull: ResolvedPull) => void;
  reject: (error: PackRequestError) => void;
}

/** A pack service whose answers the test releases by hand. */
function slowService() {
  const requests: Pending[] = [];
  let ids = 0;
  return {
    requests,
    createDraw: vi.fn(
      (packId: string, mode: PackMode, game: PackGame): PackDraw => ({
        drawId: `draw-${++ids}`,
        packId,
        mode,
        game,
        createdAt: '2026-12-01T10:00:00.000Z',
      })
    ),
    resolveDraw: vi.fn(
      (draw: PackDraw, _pack: CatalogPack, options: { signal?: AbortSignal } = {}) =>
        new Promise<ResolvedPull>((resolve, reject) => {
          requests.push({ draw, signal: options.signal, resolve, reject });
          options.signal?.addEventListener('abort', () =>
            reject(new PackRequestError('cancelled', 'Cancelled'))
          );
        })
    ),
  };
}

function localCollection() {
  const storage = memoryStorage();
  return {
    storage,
    collection: new SimulatedCollection({ storage: () => storage, account: () => null }),
  };
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function renderModal(overrides: Partial<React.ComponentProps<typeof PackOpeningModal>> = {}) {
  const service = slowService();
  const { collection, storage } = localCollection();
  const onClose = vi.fn();
  const props = {
    pack: starterPack(),
    catalog: catalogOf(),
    isOpen: true,
    onClose,
    service,
    collection,
    ...overrides,
  };
  const view = render(<PackOpeningModal {...props} />);
  return { service, collection, storage, onClose, props, ...view };
}

const rip = () => fireEvent.click(screen.getByRole('button', { name: 'Rip it open' }));

beforeEach(() => {
  vi.useFakeTimers();
  scene.mounted = 0;
  scene.unmounted = 0;
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a slow starter rip', () => {
  it('shows what it is doing, with skip and cancel, instead of sitting silent', async () => {
    const { service } = renderModal();
    rip();

    expect(service.resolveDraw).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Opening pack…');
    expect(screen.getByRole('button', { name: 'Skip animation' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();

    await advance(2600);
    expect(screen.getByRole('status')).toHaveTextContent('taking longer than usual');
    // Still waiting, and still in control.
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('can be skipped: the result shows the moment it arrives, with no reveal to sit through', async () => {
    const { service } = renderModal();
    rip();
    await advance(5000);

    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(screen.getByRole('status')).toHaveTextContent('Animation skipped');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();

    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    // No timer needs to run for the result to appear.
    expect(screen.getByRole('button', { name: 'Save to simulated collection' })).toBeEnabled();
    expect(screen.getAllByText('Glimmering Testmon').length).toBeGreaterThan(0);
    expect(screen.queryByText('Opening pack…')).not.toBeInTheDocument();
  });

  it('can be cancelled: the request is aborted and a late answer is ignored', async () => {
    const { service } = renderModal();
    rip();
    await advance(3000);
    const request = service.requests[0];

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(request.signal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Rip it open' })).toBeEnabled();

    await act(async () => {
      request.resolve(resolvedPull(request.draw));
    });
    await advance(5000);
    expect(screen.getByRole('button', { name: 'Rip it open' })).toBeEnabled();
    expect(screen.queryByText('Glimmering Testmon')).not.toBeInTheDocument();
  });

  it('plays the 2D reveal without WebGL and still lets it be skipped', async () => {
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(1200);

    expect(screen.getByRole('status')).toHaveTextContent('You pulled');
    expect(screen.queryByTestId('pack-scene')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByRole('button', { name: 'Save to simulated collection' })).toBeEnabled();
    expect(scene.mounted).toBe(0);
  });

  it('finishes the 2D reveal by itself', async () => {
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(1200);
    expect(screen.getByRole('status')).toHaveTextContent('You pulled');
    await advance(1500);
    expect(screen.getByRole('button', { name: 'Save to simulated collection' })).toBeEnabled();
  });
});

describe('retrying a rip', () => {
  it('asks for the same draw again and never rolls a new one', async () => {
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].reject(new PackRequestError('timeout', 'No answer after 10 seconds.'));
    });

    expect(screen.getByRole('alert')).toHaveTextContent('did not answer in time');
    expect(screen.getByRole('alert')).toHaveTextContent('same draw');

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(service.createDraw).toHaveBeenCalledTimes(1);
    expect(service.resolveDraw).toHaveBeenCalledTimes(2);
    expect(service.requests[1].draw).toBe(service.requests[0].draw);
    expect(service.requests[1].draw.drawId).toBe('draw-1');

    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    await act(async () => {
      service.requests[1].resolve(resolvedPull(service.requests[1].draw));
    });
    expect(screen.getAllByText('Glimmering Testmon').length).toBeGreaterThan(0);
  });

  it('keeps the draw while the pool warms and asks again by itself', async () => {
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].reject(
        new PackRequestError('warming', 'The card pool is being prepared.', {
          retryAfterMs: 1500,
          pool: warmingPool,
        })
      );
    });
    expect(screen.getByRole('status')).toHaveTextContent('Getting the card pool ready (25%)');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();

    await advance(1500);
    expect(service.resolveDraw).toHaveBeenCalledTimes(2);
    expect(service.createDraw).toHaveBeenCalledTimes(1);
    expect(service.requests[1].draw.drawId).toBe('draw-1');
  });

  it('does not offer a retry when no card fits the pack', async () => {
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].reject(new PackRequestError('empty', 'No card fits.'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('never taken from outside');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the pack' }));
    expect(screen.getByRole('button', { name: 'Rip it open' })).toBeInTheDocument();
  });

  it('opening another pack is a new draw', async () => {
    const { service } = renderModal();
    rip();
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open another' }));
    expect(service.createDraw).toHaveBeenCalledTimes(2);
    expect(service.requests[1].draw.drawId).toBe('draw-2');
  });
});

describe('closing and unmounting', () => {
  it('aborts the request and clears every timer on unmount', async () => {
    const { service, unmount } = renderModal();
    rip();
    const request = service.requests[0];
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(request.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts the request when the modal is closed', async () => {
    const { service, rerender, props } = renderModal();
    rip();
    const request = service.requests[0];

    rerender(<PackOpeningModal {...props} isOpen={false} />);
    expect(request.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    rerender(<PackOpeningModal {...props} isOpen />);
    expect(screen.getByRole('button', { name: 'Rip it open' })).toBeInTheDocument();
  });

  it('mounts the 3D scene only for the reveal and removes it when the modal closes', async () => {
    vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {});
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({} as unknown as RenderingContext);

    const { service, rerender, props } = renderModal();
    expect(scene.mounted).toBe(0);
    rip();
    expect(scene.mounted).toBe(0);
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(1200);
    await advance(0);
    expect(screen.getByTestId('pack-scene')).toBeInTheDocument();
    expect(scene.mounted).toBe(1);

    rerender(<PackOpeningModal {...props} isOpen={false} />);
    expect(screen.queryByTestId('pack-scene')).not.toBeInTheDocument();
    expect(scene.unmounted).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    getContext.mockRestore();
  });

  it('removes the 3D scene once the reveal is done', async () => {
    vi.stubGlobal('WebGLRenderingContext', function WebGLRenderingContext() {});
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({} as unknown as RenderingContext);

    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(1200);
    await advance(0);
    fireEvent.click(screen.getByTestId('pack-scene'));
    expect(screen.queryByTestId('pack-scene')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to simulated collection' })).toBeEnabled();
    getContext.mockRestore();
  });
});

describe('what the pack promises before the rip', () => {
  it('shows exact figures from the pool and where they come from', () => {
    renderModal();
    expect(screen.getByText('Average pull').nextElementSibling).toHaveTextContent('$24.88');
    expect(screen.getByText('Beats the price').nextElementSibling).toHaveTextContent('28.7%');
    expect(screen.getByText('Typical result').nextElementSibling).toHaveTextContent('-$5.20');
    expect(
      screen.getByText(/Bracket chances are set by this simulator, not taken from a real product/)
    ).toHaveTextContent('across 1,200 cards priced up to Dec 1, 2026');
    expect(screen.getByRole('table', { name: 'Starter Pack pull rates' })).toBeInTheDocument();
  });

  it('shows unknown figures as unknown, never as zero, while the pool loads', () => {
    renderModal({ pack: starterPack(false), catalog: catalogOf(warmingPool) });
    expect(screen.getByText('Average pull').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Beats the price').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('Typical result').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText(/they are unknown, not zero/)).toBeInTheDocument();
    expect(screen.queryByText('$0.00')).not.toBeInTheDocument();
  });

  it('keeps boosted odds a separate, labelled table', () => {
    renderModal();
    fireEvent.click(screen.getByRole('switch', { name: /Boosted odds/ }));
    expect(
      screen.getByRole('table', { name: 'Starter Pack pull rates, boosted' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rip it open, boosted' })).toBeEnabled();
  });
});

describe('saving a simulated pull', () => {
  it('goes to the simulated collection and leaves the vault exactly as it was', async () => {
    vaultService.addToVault(
      {
        id: 'owned-001',
        name: 'Owned Testmon',
        number: '001',
        images: { small: '', large: '' },
        set: { id: 'test-set', name: 'Test Expansion', releaseDate: '2026-01-01', total: 100 },
        marketPrice: 40,
      },
      18,
      2,
      'raw',
      undefined,
      'pokemon'
    );
    const vaultBefore = JSON.stringify(vaultService.getVaultCards('pokemon'));
    const statsBefore = vaultService.getVaultStats('pokemon');
    expect(statsBefore).toMatchObject({
      totalCards: 2,
      totalValue: 36,
      currentValue: 80,
      profit: 44,
    });
    const browserBefore = { ...localStorage };

    const { service, collection, storage } = renderModal();
    rip();
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw, 3125));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save to simulated collection' }));

    expect(screen.getByRole('button', { name: 'In your simulated collection' })).toBeDisabled();
    const saved = collection.list('pokemon');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      cardId: 'test-set-042',
      valueCents: 3125,
      packPriceCents: 2500,
      simulator: 'bracket',
      drawId: 'draw-1',
    });
    expect(storage.length).toBe(1);
    expect(storage.key(0)).toBe('tcg_simulated_collection_v1');

    // The vault, its totals and everything else the browser stores are untouched.
    expect(JSON.stringify(vaultService.getVaultCards('pokemon'))).toBe(vaultBefore);
    expect(vaultService.getVaultStats('pokemon')).toEqual(statsBefore);
    expect({ ...localStorage }).toEqual(browserBefore);
    expect(screen.getByRole('status')).toHaveTextContent('Simulated pulls stay out of your vault');
  });
});

describe('the reveal', () => {
  it('gives reduced motion the result the moment the draw arrives, with no reveal', async () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('prefers-reduced-motion'),
          media: query,
          onchange: null,
          addListener: () => undefined,
          removeListener: () => undefined,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList
    );
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(0);
    expect(screen.getByRole('button', { name: 'Open another' })).toBeInTheDocument();
    expect(screen.queryByTestId('pack-reveal-2d')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pack-scene')).not.toBeInTheDocument();
    media.mockRestore();
  });

  it('shows the card whole without WebGL, its price beneath the art, and announces it', async () => {
    const { service } = renderModal();
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw, 3125));
    });
    await advance(1200);
    const figure = screen.getByTestId('pack-reveal-2d');
    const art = figure.querySelector('.card-art');
    expect(art).not.toBeNull();
    expect(art?.textContent ?? '').not.toContain('$31.25');
    expect(figure.querySelector('figcaption')?.textContent).toContain('$31.25');
    expect(figure.querySelector('figcaption')?.textContent).toContain('▲ +$6.25');
    expect(screen.getByRole('status').textContent).toBe(
      'You pulled: Glimmering Testmon, worth $31.25, $6.25 more than the pack price.'
    );
    const skip = screen.getByRole('button', { name: 'Skip' });
    expect(skip.className).toContain('h-11');
    fireEvent.click(skip);
    expect(screen.getByRole('button', { name: 'Open another' })).toBeInTheDocument();
  });

  it('waits on a still, sealed pack: nothing loops while the draw is pending', () => {
    renderModal();
    rip();
    const sealed = screen.getByTestId('sealed-pack');
    expect(sealed.className).not.toMatch(/animate-|gradient/);
    expect(screen.getByRole('button', { name: 'Skip animation' }).className).toContain('h-11');
    expect(screen.getByRole('button', { name: 'Cancel' }).className).toContain('h-11');
  });
});
