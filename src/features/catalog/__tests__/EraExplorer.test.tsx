import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { PokemonSet } from '../../../types/pokemon';

const getSets = vi.fn<[], Promise<PokemonSet[]>>();
vi.mock('../../../services/pokemonApi', () => ({
  pokemonApi: { getSets: () => getSets() },
}));

import { EraExplorer } from '../EraExplorer';

const set = (id: string, releaseDate: string): PokemonSet =>
  ({ id, name: `Set ${id}`, series: 'Fixture', total: 10, releaseDate, images: {} }) as PokemonSet;

const SETS = [
  set('v1', '1999/01/09'),
  set('v2', '2002/05/01'),
  set('m1', '2005/08/22'),
  set('m2', '2010/02/10'),
  set('m3', '2015/11/04'),
  set('n1', '2021/08/27'),
];

describe('sets by era', () => {
  beforeEach(() => getSets.mockReset());

  it('shows a pending count, never 0, until the set list has loaded', async () => {
    let resolve!: (sets: PokemonSet[]) => void;
    getSets.mockReturnValue(new Promise((r) => (resolve = r)));
    render(
      <MemoryRouter>
        <EraExplorer />
      </MemoryRouter>
    );

    const eras = screen.getByRole('group', { name: 'Era' });
    expect(eras).toHaveAttribute('aria-busy', 'true');
    expect(within(eras).getAllByTestId('era-count-pending')).toHaveLength(3);
    // The reported bug: 0 / 0 / 0 on first paint, later replaced by the real totals.
    expect(eras.textContent).not.toMatch(/\d/);

    await act(async () => resolve(SETS));

    expect(eras).toHaveAttribute('aria-busy', 'false');
    expect(within(eras).queryAllByTestId('era-count-pending')).toHaveLength(0);
    expect(within(eras).getByRole('button', { name: /Vintage/ })).toHaveTextContent('2');
    expect(within(eras).getByRole('button', { name: /Mid-era/ })).toHaveTextContent('3');
    expect(within(eras).getByRole('button', { name: /Modern/ })).toHaveTextContent('1');
  });

  it('reports a measured zero as zero once the list is in', async () => {
    getSets.mockResolvedValue([set('n1', '2021/08/27')]);
    render(
      <MemoryRouter>
        <EraExplorer />
      </MemoryRouter>
    );
    const vintage = await screen.findByRole('button', { name: 'Vintage 0 sets' });
    expect(vintage).toHaveTextContent('0');
  });
});
