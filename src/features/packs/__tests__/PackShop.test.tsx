import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackShop } from '../components/PackShop';
import { SimulatedCollection, fromResolvedPull } from '../simulatedCollection';
import { TieredPackService } from '../../../services/tieredPackService';
import type { PackCatalog } from '../types';
import { catalogOf, drawOf, memoryStorage, resolvedPull, warmingPool } from './fixtures';

vi.mock('../components/PackOpeningModal', () => ({
  PackOpeningModal: ({ isOpen, pack }: { isOpen: boolean; pack: { name: string } | null }) =>
    isOpen ? <div role="dialog">{pack?.name} opened</div> : null,
}));

type Answer = { status: number; body: unknown } | 'hang';

function shopService(answers: Answer[]) {
  const urls: string[] = [];
  const service = new TieredPackService({
    fetch: ((input: RequestInfo | URL, init: RequestInit = {}) => {
      urls.push(String(input));
      const answer = answers[Math.min(urls.length - 1, answers.length - 1)];
      if (answer === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        });
      }
      return Promise.resolve({
        status: answer.status,
        ok: answer.status < 400,
        json: async () => answer.body,
      } as Response);
    }) as typeof fetch,
    apiUrl: () => 'http://api.test',
    now: () => new Date('2026-12-01T10:00:00.000Z'),
    randomId: () => 'draw-shop',
    storage: () => memoryStorage(),
  });
  return { service, urls };
}

function renderShop(answers: Answer[]) {
  const { service, urls } = shopService(answers);
  const storage = memoryStorage();
  const collection = new SimulatedCollection({ storage: () => storage, account: () => null });
  const view = render(
    <MemoryRouter initialEntries={['/packs']}>
      <PackShop service={service} collection={collection} />
    </MemoryRouter>
  );
  return { service, urls, collection, ...view };
}

const ok = (catalog: PackCatalog): Answer => ({ status: 200, body: catalog });
const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the pack shop', () => {
  it('loads packs with one small request and shows exact odds with their source', async () => {
    const { urls } = renderShop([ok(catalogOf())]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Pokémon play-money packs');
    await flush();

    expect(urls).toEqual(['http://api.test/api/packs/tiered?game=pokemon']);
    const card = screen.getByRole('heading', { name: 'Starter Pack' }).closest('li');
    expect(card).not.toBeNull();
    const pack = within(card as HTMLElement);
    expect(pack.getByText('Average pull').nextElementSibling).toHaveTextContent('$24.88');
    expect(pack.getByText('Beats the price').nextElementSibling).toHaveTextContent('28.7%');
    // The cheapest and dearest cards the pool really holds, not the bracket edges.
    expect(pack.getByText('Lowest pull').nextElementSibling).toHaveTextContent('$12.43');
    expect(pack.getByText('Top pull').nextElementSibling).toHaveTextContent('$237.99');
    expect(
      pack.getByText(/Bracket chances are set by this simulator, not taken from a real product/)
    ).toBeInTheDocument();
    expect(screen.getByText(/exact for today’s pool of 1,200 cards/)).toBeInTheDocument();
  });

  it('names both simulators in its navigation', async () => {
    renderShop([ok(catalogOf())]);
    await flush();
    const nav = within(screen.getByRole('navigation', { name: 'Pack simulators' }));
    expect(nav.getByRole('link', { name: /Pokémon play-money packs/ })).toHaveAttribute(
      'href',
      '/packs'
    );
    expect(nav.getByRole('link', { name: /One Piece set simulator/ })).toHaveAttribute(
      'href',
      '/open'
    );
  });

  it('says so and offers a retry when the server never answers', async () => {
    const { urls } = renderShop(['hang', ok(catalogOf())]);
    expect(screen.getByRole('status', { name: 'Loading packs' })).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(screen.getByText('The pack shop didn’t load')).toBeInTheDocument();
    expect(screen.getByText(/No answer after 8 seconds/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    await flush();
    expect(urls).toHaveLength(2);
    expect(screen.getByRole('heading', { name: 'Starter Pack' })).toBeInTheDocument();
  });

  it('shows listed chances with unknown averages while the pool warms, then fills them in', async () => {
    const { urls } = renderShop([ok(catalogOf(warmingPool)), ok(catalogOf())]);
    await flush();

    expect(screen.getByText(/Getting the card pool ready \(25%\)/)).toBeInTheDocument();
    const card = within(screen.getByRole('heading', { name: 'Starter Pack' }).closest('li')!);
    expect(card.getByText('Average pull').nextElementSibling).toHaveTextContent('—');
    expect(card.getByText('Beats the price').nextElementSibling).toHaveTextContent('—');
    // Bracket edges are not pulls: the real lowest and top pull wait for the pool.
    expect(card.getByText('Lowest pull').nextElementSibling).toHaveTextContent('—');
    expect(card.getByText('Top pull').nextElementSibling).toHaveTextContent('—');
    expect(card.getByRole('button', { name: 'Open pack' })).toBeEnabled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(urls).toHaveLength(2);
    expect(card.getByText('Average pull').nextElementSibling).toHaveTextContent('$24.88');
    expect(card.getByText('Top pull').nextElementSibling).toHaveTextContent('$237.99');
  });

  it('marks a bracket with no cards as switched off and never hides it', async () => {
    const catalog = catalogOf();
    const mode = catalog.packs[0].modes.normal;
    mode.brackets[4] = {
      ...mode.brackets[4],
      candidates: 0,
      available: false,
      effectivePercent: 0,
      expectedValueCents: null,
    };
    // With the top bracket empty, the server's dearest card comes from a lower one.
    mode.highestCents = 9875;
    renderShop([ok(catalog)]);
    await flush();

    const card = within(screen.getByRole('heading', { name: 'Starter Pack' }).closest('li')!);
    expect(card.getByText('1 switched off')).toBeInTheDocument();
    expect(
      card.getByText(/No cards in the pool at this price \(listed at 0.4%\)/)
    ).toBeInTheDocument();
    expect(card.getByText(/a pull never comes from outside its bracket/)).toBeInTheDocument();
    // The top pull is a card that can really be pulled.
    expect(card.getByText('Top pull').nextElementSibling).toHaveTextContent('$98.75');
  });

  it('stops asking when the page goes away', async () => {
    const { urls, unmount } = renderShop([ok(catalogOf(warmingPool))]);
    await flush();
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(urls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens the pack modal for the chosen pack', async () => {
    renderShop([ok(catalogOf())]);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Open pack' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Starter Pack opened');
  });

  it('lists the simulated collection apart from the vault, with remove and clear', async () => {
    const { collection } = renderShop([ok(catalogOf())]);
    await flush();
    expect(screen.getByText('Nothing saved yet')).toBeInTheDocument();
    expect(
      screen.getByText(/never\s+count as owned cards, vault value or profit and loss/)
    ).toBeInTheDocument();

    act(() => {
      collection.add([
        fromResolvedPull(resolvedPull(drawOf('draw-a'), 3125)),
        fromResolvedPull(resolvedPull(drawOf('draw-b'), 1875)),
      ]);
    });
    const table = within(screen.getByRole('table', { name: 'Simulated collection' }));
    expect(table.getAllByRole('row')).toHaveLength(3);
    expect(screen.getByText(/simulated pulls worth/)).toHaveTextContent(
      '2 simulated pulls worth $50.00'
    );

    fireEvent.click(
      table.getAllByRole('button', {
        name: 'Remove Glimmering Testmon from the simulated collection',
      })[0]
    );
    expect(collection.list('pokemon')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(collection.list('pokemon')).toHaveLength(0);
    expect(screen.getByText('Nothing saved yet')).toBeInTheDocument();
  });
});
