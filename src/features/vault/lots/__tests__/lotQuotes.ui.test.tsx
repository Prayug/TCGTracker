/**
 * Lots with no saved price (a CSV import, a lot created over the API) get the
 * live quote for their exact print, and the ledger rows, the ledger totals,
 * the shelf and the insurance inventory all show the same figures: the
 * server's $4,446.00 for three Umbreon VMAX copies on the seed.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { BatchQuoteItem } from '../../../card-research/quote';

const { sendVaultMutations, fetchVaultLots, fetchCardQuotes } = vi.hoisted(() => ({
  sendVaultMutations: vi.fn(),
  fetchVaultLots: vi.fn(),
  fetchCardQuotes: vi.fn(),
}));
vi.mock('../../../../services/portfolioApiService', () => ({ sendVaultMutations, fetchVaultLots }));
vi.mock('../../../../services/authService', () => ({ authService: { getUser: () => null } }));
vi.mock('../../../card-research/quote', () => ({ fetchCardQuotes }));
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

import { vaultClient } from '../../sync';
import { LotLedger } from '../LotLedger';
import { VaultShelf } from '../../shelf/VaultShelf';
import { clearLotQuoteCache, useLotQuotes, waitingCopies } from '../useLotQuotes';

type Item = { cardId: string; game: string; finish?: string | null };

function deferred() {
  let resolve!: (items: BatchQuoteItem[]) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<BatchQuoteItem[]>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function priced(cardId: string, price: number | null, finish: string): BatchQuoteItem {
  return {
    cardId,
    found: true,
    quote: {
      price,
      finish,
      finishDefaulted: false,
      kind: price === null ? null : 'market_mark',
      feed: price === null ? null : 'tcgcsv',
      freshness: price === null ? null : 'fresh',
      observedDay: price === null ? null : '2026-12-18',
      line: {} as NonNullable<BatchQuoteItem['quote']>['line'],
      traceRef: 'qt1-test',
      ...({
        amount:
          price === null ? null : { minor: Math.round(price * 100), currency: 'USD', scale: 2 },
      } as object),
    },
  };
}

/** The server's answer for whatever was asked: Umbreon holofoil at $1,482.00 only. */
function serverAnswer(items: Item[]): BatchQuoteItem[] {
  return items.map((i) =>
    i.cardId === 'swsh7-215' && i.finish === 'holofoil'
      ? priced('swsh7-215', 1482, 'holofoil')
      : priced(i.cardId, null, i.finish ?? 'normal')
  );
}

/** What a CSV import stores: names and numbers, no price. */
function importLike() {
  const card = {
    id: 'swsh7-215',
    name: 'Umbreon VMAX',
    number: '215',
    set: { id: 'swsh7', name: 'Evolving Skies' },
  };
  const base = {
    game: 'pokemon' as const,
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    variant: 'holofoil',
    condition: 'near-mint',
    card,
  };
  vaultClient.addLot({ ...base, quantity: 1, cost: { state: 'known', unitCents: 4000 } });
  vaultClient.addLot({ ...base, quantity: 1, cost: { state: 'known', unitCents: 0 } });
  vaultClient.addLot({ ...base, quantity: 1, cost: { state: 'unknown' } });
  vaultClient.addLot({
    game: 'pokemon',
    cardId: 'base1-4',
    cardName: 'Charizard',
    variant: 'unlimitedHolofoil',
    condition: 'lightly-played',
    quantity: 1,
    cost: { state: 'known', unitCents: 25000 },
    card: { id: 'base1-4', name: 'Charizard', number: '4', set: { id: 'base1', name: 'Base' } },
  });
}

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });
const ledger = () => screen.getByRole('region', { name: 'Ledger' });

let blobs: Blob[] = [];

describe('live marks for lots with no saved price', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    clearLotQuoteCache();
    sendVaultMutations.mockReset().mockRejectedValue(new Error('offline'));
    fetchVaultLots.mockReset().mockRejectedValue(new Error('offline'));
    fetchCardQuotes.mockReset();
    blobs = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:test';
    });
    URL.revokeObjectURL = vi.fn();
    // The download link is clicked; jsdom cannot navigate to a blob.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('ledger rows, totals, shelf and insurance inventory agree with the server', async () => {
    importLike();
    const pending = deferred();
    fetchCardQuotes.mockImplementation(() => pending.promise);
    render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    // One request, for the one raw Near Mint print; the LP Charizard is never asked for.
    expect(fetchCardQuotes).toHaveBeenCalledTimes(1);
    expect(fetchCardQuotes.mock.calls[0][0]).toEqual([
      { cardId: 'swsh7-215', game: 'pokemon', finish: 'holofoil' },
    ]);
    // While it is out: looking up, not unknown, not $0, and no inventory yet.
    expect(ledger()).toHaveTextContent('Market looking up');
    expect(ledger()).toHaveTextContent('looking up today’s price for 3 copies');
    expect(ledger()).not.toHaveTextContent('$0.00 ·');
    expect(screen.getByRole('button', { name: 'Insurance inventory' })).toBeDisabled();
    const umbreonHead = () =>
      [...document.querySelectorAll('[data-print-head]')].find((h) =>
        h.textContent?.includes('Umbreon')
      ) as HTMLElement;
    expect(umbreonHead()).toHaveTextContent('Looking up');

    await act(async () => pending.resolve(serverAnswer(fetchCardQuotes.mock.calls[0][0])));
    await flush();

    expect(ledger()).toHaveTextContent('Market $4,446.00');
    expect(ledger()).toHaveTextContent('1 without a quote');
    expect(ledger()).not.toHaveTextContent('looking up');
    expect(umbreonHead()).toHaveTextContent('$4,446.00');
    // Comparable copies: the $40 one and the $0 gift, both at $1,482.00.
    expect(ledger()).toHaveTextContent('+$2,924.00 on 2 comparable copies');

    fireEvent.click(screen.getByRole('button', { name: 'Insurance inventory' }));
    expect(blobs).toHaveLength(1);
    const csv = await readBlob(blobs[0]);
    expect(csv).toContain('4446.00');
    expect(csv).toContain('Total of quoted copies (3 of 4; 1 without a quote)');
    expect(csv).not.toMatch(/Charizard[^\n]*,0\.00,/);

    // The shelf reads the same answers: no second request, the same figure.
    cleanup();
    render(
      <MemoryRouter>
        <VaultShelf game="pokemon" />
      </MemoryRouter>
    );
    await flush();
    expect(fetchCardQuotes).toHaveBeenCalledTimes(1);
    const shelf = screen.getByRole('region', { name: 'Shelf' });
    expect(shelf).toHaveTextContent('$4,446.00');
    expect(shelf).toHaveTextContent('Market value of 3 of 4 copies with a quote');
  });

  it('a failed lookup shows those copies without a quote, never $0, and can be retried', async () => {
    importLike();
    fetchCardQuotes.mockRejectedValueOnce(new Error('offline'));
    render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    await flush();
    expect(ledger()).toHaveTextContent('Market unknown');
    expect(ledger()).toHaveTextContent('4 without a quote');
    expect(ledger()).toHaveTextContent(
      'Today’s prices could not be loaded, so 3 copies are shown without a quote.'
    );
    expect(ledger()).not.toHaveTextContent('Market $0.00');

    fetchCardQuotes.mockImplementation((items: Item[]) => Promise.resolve(serverAnswer(items)));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(fetchCardQuotes).toHaveBeenCalledTimes(2);
    expect(ledger()).toHaveTextContent('Market $4,446.00');
    expect(ledger()).not.toHaveTextContent('could not be loaded');
  });

  it('the shelf says prices are unavailable after a failure, not $0, and retries', async () => {
    importLike();
    fetchCardQuotes.mockRejectedValueOnce(new Error('offline'));
    render(
      <MemoryRouter>
        <VaultShelf game="pokemon" />
      </MemoryRouter>
    );
    await flush();
    const shelf = screen.getByRole('region', { name: 'Shelf' });
    expect(shelf).toHaveTextContent('Prices unavailable');
    expect(shelf).toHaveTextContent('None of the 4 copies has a quote; none is counted as $0.');
    expect(shelf).toHaveTextContent('Today’s prices could not be loaded for 3 copies.');
    expect(shelf).not.toHaveTextContent('$0.00');

    fetchCardQuotes.mockImplementation((items: Item[]) => Promise.resolve(serverAnswer(items)));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await flush();
    expect(shelf).toHaveTextContent('$4,446.00');
    expect(shelf).not.toHaveTextContent('could not be loaded');
  });

  it('a large vault asks 100 prints at a time and keeps what landed when a later part fails', async () => {
    const lots = Array.from({ length: 150 }, (_, i) =>
      vaultClient.addLot({
        game: 'pokemon',
        cardId: `swsh7-${i + 1}`,
        cardName: `Card ${i + 1}`,
        variant: 'holofoil',
        condition: 'near-mint',
        quantity: 1,
        cost: { state: 'unknown' },
      })
    );
    const dollar = (items: Item[]) =>
      Promise.resolve(items.map((it) => priced(it.cardId, 1, 'holofoil')));
    fetchCardQuotes
      .mockImplementationOnce(dollar)
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(dollar);
    const { result } = renderHook(() => useLotQuotes(lots));
    await flush();
    await flush();
    expect(fetchCardQuotes.mock.calls.map((c) => c[0].length)).toEqual([100, 50]);
    expect(result.current.status).toBe('failed');
    expect(waitingCopies(lots, result.current)).toBe(50);
    expect(lots.filter((l) => result.current.quoteFor(l)?.unitCents === 100)).toHaveLength(100);

    act(() => result.current.retry());
    await flush();
    // Only the 50 that never answered are asked again.
    expect(fetchCardQuotes.mock.calls[2][0]).toHaveLength(50);
    expect(result.current.status).toBe('ready');
    expect(lots.every((l) => result.current.quoteFor(l)?.unitCents === 100)).toBe(true);
  });

  it('a late answer for the game left behind never marks the other game', async () => {
    importLike();
    vaultClient.addLot({
      game: 'onepiece',
      cardId: 'swsh7-215',
      cardName: 'Same id, other game',
      variant: 'holofoil',
      condition: 'near-mint',
      quantity: 1,
      cost: { state: 'unknown' },
      card: { id: 'swsh7-215', name: 'Same id, other game' },
    });
    const first = deferred();
    const second = deferred();
    fetchCardQuotes.mockImplementationOnce(() => first.promise);
    fetchCardQuotes.mockImplementationOnce(() => second.promise);
    const view = render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    view.rerender(
      <MemoryRouter>
        <LotLedger game="onepiece" />
      </MemoryRouter>
    );
    await flush();
    expect(fetchCardQuotes.mock.calls[1][0]).toEqual([
      { cardId: 'swsh7-215', game: 'onepiece', finish: 'holofoil' },
    ]);
    // The Pokémon answer arrives after the switch.
    await act(async () => first.resolve(serverAnswer(fetchCardQuotes.mock.calls[0][0])));
    await flush();
    expect(ledger()).not.toHaveTextContent('$1,482.00');
    expect(ledger()).toHaveTextContent('Market looking up');
    await act(async () => second.resolve([priced('swsh7-215', null, 'holofoil')]));
    await flush();
    expect(ledger()).toHaveTextContent('Market unknown');
    expect(ledger()).toHaveTextContent('1 without a quote');
  });

  it('says the cost is not recorded instead of a $0.00 known cost', async () => {
    fetchCardQuotes.mockImplementation((items: Item[]) => Promise.resolve(serverAnswer(items)));
    vaultClient.addLot({
      game: 'pokemon',
      cardId: 'swsh7-215',
      cardName: 'Umbreon VMAX',
      variant: 'holofoil',
      condition: 'near-mint',
      quantity: 1,
      cost: { state: 'unknown' },
    });
    render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    await flush();
    expect(ledger()).toHaveTextContent('Cost not recorded for this copy');
    expect(ledger()).not.toHaveTextContent('Known cost $0.00');
    expect(ledger()).toHaveTextContent('Market $1,482.00');
    expect(ledger()).toHaveTextContent('1 copy in 1 lot');
  });
});
