import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackOpeningModal } from '../components/PackOpeningModal';
import { SimulatedCollection } from '../simulatedCollection';
import { PackRequestError } from '../types';
import type { CatalogPack, PackDraw, PackGame, PackMode, ResolvedPull } from '../types';
import { catalogOf, memoryStorage, resolvedPull, starterPack } from './fixtures';
import { formatChance } from '../packPresentation';

// These render whole pages with fake timers; the time limit only guards against a
// hang, and a machine shared by many test runs can take more than 5 s to render.
vi.setConfig({ testTimeout: 20_000 });

// Reviewer's attacks on the play-money pack dialog: what a screen reader hears,
// what a refused save says, phone-sized controls on a failed rip, and a slow rip
// that is skipped and then cancelled.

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

vi.mock('../components/PackOpeningScene', () => ({
  default: () => <div data-testid="pack-scene" />,
}));

interface Pending {
  draw: PackDraw;
  signal?: AbortSignal;
  resolve: (pull: ResolvedPull) => void;
  reject: (error: PackRequestError) => void;
}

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

function renderModal(collection: SimulatedCollection) {
  const service = slowService();
  render(
    <PackOpeningModal
      pack={starterPack()}
      catalog={catalogOf()}
      isOpen
      onClose={vi.fn()}
      service={service}
      collection={collection}
    />
  );
  return service;
}

function guestCollection() {
  const storage = memoryStorage();
  return new SimulatedCollection({ storage: () => storage, account: () => null });
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const rip = () => fireEvent.click(screen.getByRole('button', { name: 'Rip it open' }));

function reduceMotion() {
  return vi.spyOn(window, 'matchMedia').mockImplementation(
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
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what a screen reader hears', () => {
  it('names the card, its value and how it compares with the pack price during the reveal', async () => {
    const service = renderModal(guestCollection());
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw, 3125));
    });
    await advance(600);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('You pulled');
    expect(status).toHaveTextContent('Glimmering Testmon');
    expect(status).toHaveTextContent('$31.25');
    expect(status).toHaveTextContent('$6.25 more than the pack price');
  });

  it('names the card at once when motion is reduced and there is no reveal', async () => {
    reduceMotion();
    const service = renderModal(guestCollection());
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw, 1900));
    });
    await advance(0);
    expect(screen.queryByTestId('pack-reveal-2d')).not.toBeInTheDocument();
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Glimmering Testmon');
    expect(status).toHaveTextContent('$19.00');
    expect(status).toHaveTextContent('$6.00 less than the pack price');
  });
});

describe('saving when the browser refuses', () => {
  it('says the pull was not kept instead of claiming it is in the collection', async () => {
    const refusing = new SimulatedCollection({
      storage: () => ({
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      }),
      account: () => null,
    });
    reduceMotion();
    const service = renderModal(refusing);
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(0);

    fireEvent.click(screen.getByRole('button', { name: 'Save to simulated collection' }));

    expect(screen.queryByText('In your simulated collection')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('not kept');
    // The save can be tried again.
    expect(screen.getByRole('button', { name: 'Save to simulated collection' })).toBeEnabled();
  });

  it('marks a pull saved only once it really is', async () => {
    reduceMotion();
    const collection = guestCollection();
    const service = renderModal(collection);
    rip();
    await act(async () => {
      service.requests[0].resolve(resolvedPull(service.requests[0].draw));
    });
    await advance(0);
    fireEvent.click(screen.getByRole('button', { name: 'Save to simulated collection' }));
    expect(screen.getByRole('button', { name: 'In your simulated collection' })).toBeDisabled();
    expect(collection.list('pokemon')).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('a failed rip on a phone', () => {
  it('gives Try again and Back to the pack 44 px targets', async () => {
    const service = renderModal(guestCollection());
    rip();
    await act(async () => {
      service.requests[0].reject(new PackRequestError('timeout', 'No answer after 10 seconds.'));
    });
    expect(screen.getByRole('button', { name: 'Try again' }).className).toContain('h-11');
    expect(screen.getByRole('button', { name: 'Back to the pack' }).className).toContain('h-11');
  });
});

describe('a slow rip that is skipped and then cancelled', () => {
  it('aborts the request, ignores the late answer and starts the next rip as a new draw', async () => {
    const service = renderModal(guestCollection());
    rip();
    await advance(3000);
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(screen.getByRole('button', { name: 'Animation skipped' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const first = service.requests[0];
    expect(first.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    await act(async () => {
      first.resolve(resolvedPull(first.draw));
    });
    await advance(2000);
    expect(screen.queryByText('Glimmering Testmon')).not.toBeInTheDocument();

    // The skip belonged to the cancelled rip: the next one plays normally.
    rip();
    expect(service.createDraw).toHaveBeenCalledTimes(2);
    expect(service.requests[1].draw.drawId).not.toBe(first.draw.drawId);
    expect(screen.getByRole('button', { name: 'Skip animation' })).toBeEnabled();
  });
});

describe('rounding a chance for display', () => {
  it('never shows a possible pull as impossible, or an uncertain one as certain', () => {
    // One card in a thousand inside a 3% bracket beats the price: 0.003%.
    expect(formatChance(0.003)).toBe('<0.01%');
    expect(formatChance(99.97)).toBe('>99.9%');
    expect(formatChance(0)).toBe('0%');
    expect(formatChance(100)).toBe('100%');
    expect(formatChance(0.04)).toBe('0.04%');
    expect(formatChance(28.75)).toBe('28.8%');
  });

  it('treats a negative chance as broken input, not as zero', () => {
    expect(formatChance(-0.5)).toBe('—');
  });
});
