import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PackShop } from '../components/PackShop';
import { SimulatedCollection } from '../simulatedCollection';
import {
  PACK_HISTORY_LIMIT,
  TieredPackService,
  toPackPull,
} from '../../../services/tieredPackService';
import { catalogOf, drawOf, memoryStorage, resolvedPull } from './fixtures';

// Reviewer's attack: the opening history keeps only the latest entries, so the
// summary line must not present the kept count as everything ever opened.

vi.mock('../components/PackOpeningModal', () => ({ PackOpeningModal: () => null }));

function renderWithHistory(entries: number) {
  const storage = memoryStorage();
  const pulls = Array.from({ length: entries }, (_, i) =>
    toPackPull(resolvedPull(drawOf(`history-${i}`), 2000))
  );
  storage.setItem('tcg_tiered_pack_history', JSON.stringify(pulls));
  const service = new TieredPackService({
    fetch: (() =>
      Promise.resolve({
        status: 200,
        ok: true,
        json: async () => catalogOf(),
      } as Response)) as typeof fetch,
    apiUrl: () => 'http://api.test',
    now: () => new Date('2026-12-01T10:00:00.000Z'),
    randomId: () => 'draw-history',
    storage: () => storage,
  });
  const collectionStorage = memoryStorage();
  const collection = new SimulatedCollection({
    storage: () => collectionStorage,
    account: () => null,
  });
  render(
    <MemoryRouter initialEntries={['/packs']}>
      <PackShop service={service} collection={collection} />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the opening history line', () => {
  it('counts every opening while the history holds them all', async () => {
    renderWithHistory(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const line = screen.getByText(/^\d+ simulated packs$/).closest('p');
    expect(line).toHaveTextContent('You’ve opened 3 simulated packs');
    expect(line).toHaveTextContent('$75.00 in play money for $60.00 of pulls, net -$15.00');
  });

  it('says it covers only the latest openings once the history is full', async () => {
    renderWithHistory(PACK_HISTORY_LIMIT);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const line = screen.getByText(/^\d+ simulated packs$/).closest('p');
    expect(line).toHaveTextContent(`Your last ${PACK_HISTORY_LIMIT} simulated packs`);
    expect(line).not.toHaveTextContent('You’ve opened');
  });
});
