/**
 * The ledger as a collector uses it: separate lots under one print, a partial
 * sale with its realized result, Undo, and a gift recorded as a real $0.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { sendVaultMutations, fetchVaultLots, fetchCardQuotes } = vi.hoisted(() => ({
  sendVaultMutations: vi.fn(),
  fetchVaultLots: vi.fn(),
  fetchCardQuotes: vi.fn(),
}));

vi.mock('../../../../services/portfolioApiService', () => ({ sendVaultMutations, fetchVaultLots }));
vi.mock('../../../card-research/quote', () => ({ fetchCardQuotes }));
vi.mock('../../../../services/authService', () => ({ authService: { getUser: () => null } }));
// focus-trap needs a layout engine to find tabbable nodes; jsdom has none.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

import { vaultClient } from '../../sync';
import { LotLedger } from '../LotLedger';
import { clearLotQuoteCache } from '../useLotQuotes';

const umbreon = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  number: '215',
  set: { id: 'swsh7', name: 'Evolving Skies' },
  tcgplayer: {
    updatedAt: '2026/12/18',
    prices: { holofoil: { market: 60, low: 50, mid: 60, high: 70 } },
  },
};

function seed() {
  const base = {
    game: 'pokemon' as const,
    cardId: umbreon.id,
    cardName: umbreon.name,
    variant: 'holofoil',
    condition: 'near-mint',
    card: umbreon,
  };
  const bought = vaultClient.addLot({
    ...base,
    quantity: 3,
    cost: { state: 'known', unitCents: 4000 },
    acquiredAt: '2026-03-02',
  });
  const gift = vaultClient.addLot({
    ...base,
    quantity: 1,
    cost: { state: 'unknown' },
    acquiredAt: '2026-04-15',
  });
  return { bought, gift };
}

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe('LotLedger', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sendVaultMutations.mockReset().mockRejectedValue(new Error('offline'));
    fetchVaultLots.mockReset().mockRejectedValue(new Error('offline'));
    // Offline: every mark below is the price saved with the card.
    fetchCardQuotes.mockReset().mockRejectedValue(new Error('offline'));
    clearLotQuoteCache();
  });

  it('keeps two acquisitions as two lots under one print and totals them honestly', async () => {
    seed();
    render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    const head = document.querySelector('[data-print-head]') as HTMLElement;
    expect(head).toHaveTextContent('Umbreon VMAX');
    expect(head).toHaveTextContent('2 lots');
    // Four copies quoted at $60; known cost covers only the three bought copies.
    expect(head).toHaveTextContent('$240.00');
    expect(screen.getByText(/^Market/)).toHaveTextContent('Market $240.00');
    expect(screen.getByText(/Known cost/)).toHaveTextContent('$120.00 · 3 of 4 copies');
    expect(screen.getByText(/Unrealized/)).toHaveTextContent('+$60.00 on 3 comparable copies');
    expect(screen.getAllByRole('listitem').filter((li) => li.closest('ol'))).toHaveLength(2);
  });

  it('records a partial sale with its realized result, then undoes it', async () => {
    const { bought } = seed();
    render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    const lots = screen.getByRole('list', { name: 'Lots of Umbreon VMAX' });
    const boughtRow = within(lots).getByText('$40.00 each').closest('li') as HTMLElement;
    fireEvent.click(within(boughtRow).getByRole('button', { name: /Record a sale/ }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Copies sold'), { target: { value: '2' } });
    fireEvent.change(within(dialog).getByLabelText('Price per copy'), { target: { value: '90' } });
    fireEvent.change(within(dialog).getByLabelText('Fees and shipping, total'), {
      target: { value: '12' },
    });
    fireEvent.change(within(dialog).getByLabelText('Sold on'), { target: { value: '2026-08-01' } });
    // 2 x $90 - $12 fees - 2 x $40 cost
    expect(dialog).toHaveTextContent('Realized result +$88.00');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record sale' }));
    await flush();

    expect(vaultClient.getLot(bought.lotId)?.quantity).toBe(1);
    expect(screen.getByRole('list', { name: 'Sales from this lot' })).toHaveTextContent('+$88.00');
    expect(screen.getByText(/Realized/)).toHaveTextContent('+$88.00');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await flush();
    expect(vaultClient.getLot(bought.lotId)?.quantity).toBe(3);
    expect(vaultClient.getLot(bought.lotId)?.sales.filter((s) => s.voidedAt === null)).toHaveLength(
      0
    );
    expect(screen.queryByRole('list', { name: 'Sales from this lot' })).toBeNull();
  });

  it('edits a lot into a gift at an explicit $0, not unknown', async () => {
    const { gift } = seed();
    render(
      <MemoryRouter>
        <LotLedger game="pokemon" />
      </MemoryRouter>
    );
    const lots = screen.getByRole('list', { name: 'Lots of Umbreon VMAX' });
    const giftRow = within(lots).getByText('Cost not recorded').closest('li') as HTMLElement;
    fireEvent.click(within(giftRow).getByRole('button', { name: /Edit lot/ }));

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /Paid/ }));
    fireEvent.change(within(dialog).getByLabelText('Amount per copy'), { target: { value: '0' } });
    fireEvent.change(within(dialog).getByLabelText('How acquired'), { target: { value: 'gift' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save lot' }));
    await flush();

    expect(vaultClient.getLot(gift.lotId)?.cost).toEqual({ state: 'known', unitCents: 0 });
    expect(vaultClient.getLot(gift.lotId)?.acquisition).toBe('gift');
    expect(screen.getByText('$0.00, a gift')).toBeInTheDocument();
    expect(screen.getByText(/Known cost/)).toHaveTextContent('$120.00 · 4 of 4 copies');
  });
});
