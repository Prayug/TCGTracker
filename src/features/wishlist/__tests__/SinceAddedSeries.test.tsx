import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

/**
 * Price history since adding: the observed series for the want's exact
 * finish, from the day it was added, with no zero or pre-add points.
 */

const history = vi.fn();
vi.mock('../../../services/priceHistoryApi', () => ({
  PriceHistoryApi: { getPokemonCardPriceHistory: (...a: unknown[]) => history(...a) },
}));
vi.mock('../../../components/exchange/MiniSeries', () => ({
  MiniSeries: (p: { points: Array<{ date: string }>; emptyText: string; label: string }) => (
    <div data-testid="series" aria-label={p.label}>
      {p.points.length ? p.points.map((x) => x.date).join(',') : p.emptyText}
    </div>
  ),
}));

import { SinceAddedSeries } from '../components/SinceAddedSeries';
import { toWant } from '../wantModel';

const want = toWant({
  id: 'w1',
  card: {
    id: 'swsh7-205',
    name: 'Leafeon VMAX',
    number: '205',
    set: { id: 'swsh7', name: 'Evolving Skies' },
  } as never,
  addedAt: '2026-12-01T10:00:00Z',
  priority: 'high',
  game: 'pokemon',
  finish: 'holofoil',
});

describe('SinceAddedSeries', () => {
  beforeEach(() => history.mockReset());

  it('reads the exact finish and keeps only observed prices since the day it was added', async () => {
    history.mockResolvedValue([
      { date: '2026-11-20', price: 300 },
      { date: '2026-12-01', price: 305 },
      { date: '2026-12-10', price: 0 },
      { date: '2026-12-15', price: 320 },
    ]);
    render(<SinceAddedSeries want={want} />);
    expect((await screen.findByTestId('series')).textContent).toBe('2026-12-01,2026-12-15');
    expect(history.mock.calls[0][0]).toMatchObject({ id: 'swsh7-205', variant: 'holofoil' });
    expect(screen.getByText(/Observed since added, Dec 1, 2026 · Holofoil/)).toBeTruthy();
  });

  it('says when nothing was observed since adding, and recovers from a failed load', async () => {
    history.mockRejectedValueOnce(new Error('offline'));
    history.mockResolvedValueOnce([{ date: '2026-11-20', price: 300 }]);
    render(<SinceAddedSeries want={want} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect((await screen.findByTestId('series')).textContent).toMatch(
      /No price has been observed for this print since it was added on Dec 1, 2026/
    );
  });
});
