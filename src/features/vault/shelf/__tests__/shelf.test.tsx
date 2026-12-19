/**
 * The shelf is the ledger's lots shown as art: same groups and quotes, filed
 * by set, era or language, lots one tap away, values and copy details hideable
 * for a screenshot. The example preview never touches real storage.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { sendVaultMutations, fetchVaultLots, fetchCardQuotes } = vi.hoisted(() => ({
  sendVaultMutations: vi.fn(),
  fetchVaultLots: vi.fn(),
  fetchCardQuotes: vi.fn(),
}));
vi.mock('../../../../services/portfolioApiService', () => ({ sendVaultMutations, fetchVaultLots }));
vi.mock('../../../card-research/quote', () => ({ fetchCardQuotes }));
vi.mock('../../../../services/authService', () => ({ authService: { getUser: () => null } }));
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));

import { vaultClient } from '../../sync';
import { groupLotsByPrint } from '../../lots/lotModel';
import { shelfSections } from '../shelfModel';
import { VaultShelf } from '../VaultShelf';
import { FirstUse } from '../FirstUse';
import { exampleLots } from '../exampleLots';
import { clearLotQuoteCache } from '../../lots/useLotQuotes';

const evs = {
  id: 'swsh7',
  name: 'Evolving Skies',
  series: 'Sword & Shield',
  releaseDate: '2021/08/27',
};
const card = (id: string, name: string, number: string, set: object, extra: object = {}) => ({
  id,
  name,
  number,
  set,
  tcgplayer: { updatedAt: '2026/12/18', prices: { holofoil: { market: 60 } } },
  ...extra,
});

function seed() {
  vaultClient.addLot({
    game: 'pokemon',
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    variant: 'holofoil',
    condition: 'near-mint',
    quantity: 2,
    cost: { state: 'known', unitCents: 4000 },
    acquiredAt: '2026-03-02',
    card: card('swsh7-215', 'Umbreon VMAX', '215', evs),
  });
  vaultClient.addLot({
    game: 'pokemon',
    cardId: 'sv2a-201',
    cardName: 'リザードンex',
    variant: 'holofoil',
    condition: 'near-mint',
    quantity: 1,
    cost: { state: 'unknown' },
    acquiredAt: '2026-05-01',
    grade: { company: 'PSA', grade: '10', certNumber: '12345678' },
    card: card(
      'sv2a-201',
      'リザードンex',
      '201',
      {
        id: 'sv2a',
        name: 'Pokémon Card 151',
        series: 'Scarlet & Violet',
        releaseDate: '2023/06/16',
      },
      { language: 'ja' }
    ),
  });
}

describe('shelf sections', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    sendVaultMutations.mockReset().mockRejectedValue(new Error('offline'));
    fetchVaultLots.mockReset().mockRejectedValue(new Error('offline'));
    // Offline: every mark below is the price saved with the card.
    fetchCardQuotes.mockReset().mockRejectedValue(new Error('offline'));
    clearLotQuoteCache();
  });

  it('files the same print groups by set, era and language, newest first', () => {
    seed();
    const groups = groupLotsByPrint(vaultClient.getLots('pokemon'));
    const bySet = shelfSections(groups, 'set');
    expect(bySet.map((s) => [s.code, s.name, s.copies])).toEqual([
      ['sv2a', 'Pokémon Card 151', 1],
      ['swsh7', 'Evolving Skies', 2],
    ]);
    // The slab has no raw quote: the section is not valued at $0.
    expect(bySet[0].valueCents).toBeNull();
    expect(bySet[1].valueCents).toBe(12000);
    expect(shelfSections(groups, 'era').map((s) => s.name)).toEqual([
      'Scarlet & Violet',
      'Sword & Shield',
    ]);
    expect(
      shelfSections(groups, 'language')
        .map((s) => s.name)
        .sort()
    ).toEqual(['English', 'Japanese']);
  });

  it('opens a print’s lots in one tap and hides values and copy details for a screenshot', () => {
    seed();
    render(
      <MemoryRouter>
        <VaultShelf game="pokemon" />
      </MemoryRouter>
    );
    const shelf = screen.getByRole('region', { name: 'Shelf' });
    expect(shelf).toHaveTextContent('$120.00');
    expect(shelf).toHaveTextContent('Market value of 2 of 3 copies with a quote');
    fireEvent.click(screen.getByRole('button', { name: /Umbreon VMAX, Holofoil: show its lots/ }));
    const slip = screen.getByRole('region', { name: 'Lots of Umbreon VMAX' });
    expect(slip).toHaveTextContent('2 × Near Mint');
    expect(slip).toHaveTextContent('$40.00 each');
    expect(within(slip).getByRole('link')).toHaveAttribute(
      'href',
      `/vault?mode=ledger&print=${encodeURIComponent('pokemon|swsh7-215|holofoil')}`
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide values' }));
    expect(shelf).not.toHaveTextContent('$');
    expect(slip).toHaveTextContent('Value hidden');
    // Art and names stay.
    expect(shelf).toHaveTextContent('Umbreon VMAX');

    fireEvent.click(screen.getByRole('button', { name: 'Hide copy details' }));
    expect(shelf).not.toHaveTextContent('PSA 10');
    expect(shelf).not.toHaveTextContent('×2');
    expect(slip).not.toHaveTextContent('2026-03-02');
  });

  it('shows example data only when asked, labelled, and never writes it to the vault', () => {
    render(
      <MemoryRouter>
        <FirstUse game="pokemon" />
      </MemoryRouter>
    );
    expect(screen.queryByText(/Example data/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Import a spreadsheet (CSV)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview the vault with example cards' }));
    expect(screen.getByRole('status')).toHaveTextContent('Example data.');
    expect(screen.getByRole('region', { name: 'Example shelf' })).toHaveTextContent('Umbreon VMAX');
    fireEvent.click(screen.getByRole('button', { name: /Charizard.*show its lots/ }));
    expect(screen.getByText('Example lots: nothing here is saved.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /ledger/ })).toBeNull();
    // Nothing reached storage or any total.
    expect(vaultClient.getAllLots()).toHaveLength(0);
    expect(
      Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? '').includes('example-'))
    ).toBe(false);
    expect(exampleLots('onepiece').every((l) => l.game === 'onepiece')).toBe(true);
    // Nor did it ask the network for prices.
    expect(fetchCardQuotes).not.toHaveBeenCalled();
  });
});
