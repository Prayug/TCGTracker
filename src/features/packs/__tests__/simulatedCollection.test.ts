import { describe, expect, it, vi } from 'vitest';
import {
  fromResolvedPull,
  SimulatedCollection,
  simulatedPullKey,
  simulatedTotals,
} from '../simulatedCollection';
import type { SimulatedPull, SimulatedPullInput } from '../simulatedCollection';
import { vaultService } from '../../../services/vaultService';
import { drawOf, memoryStorage, resolvedPull } from './fixtures';

const pull = (drawId: string, valueCents = 3125): SimulatedPullInput =>
  fromResolvedPull(resolvedPull(drawOf(drawId), valueCents));

function guestCollection() {
  const storage = memoryStorage();
  return {
    storage,
    collection: new SimulatedCollection({ storage: () => storage, account: () => null }),
  };
}

describe('the simulated collection', () => {
  it('keeps one entry per pull however often it is saved', () => {
    const { collection } = guestCollection();
    expect(collection.add([pull('draw-a')])).toBe(1);
    expect(collection.add([pull('draw-a')])).toBe(0);
    expect(collection.add([pull('draw-a'), pull('draw-b')])).toBe(1);
    // Newest first.
    expect(collection.list('pokemon').map((entry) => entry.drawId)).toEqual(['draw-b', 'draw-a']);
    expect(collection.has(simulatedPullKey({ drawId: 'draw-b', cardId: 'test-set-042' }))).toBe(
      true
    );
  });

  it('lives under its own storage key and never writes the vault', () => {
    localStorage.clear();
    const collection = new SimulatedCollection({
      storage: () => localStorage,
      account: () => null,
    });
    const vaultBefore = vaultService.getVaultCards('pokemon');
    const statsBefore = vaultService.getVaultStats('pokemon');

    collection.add([pull('draw-a', 100_000), pull('draw-b', 250_000)]);

    expect(Object.keys(localStorage)).toEqual(['tcg_simulated_collection_v1']);
    expect(vaultService.getVaultCards('pokemon')).toEqual(vaultBefore);
    expect(vaultService.getVaultStats('pokemon')).toEqual(statsBefore);
    expect(vaultService.getVaultStats('pokemon').currentValue).toBe(0);
    expect(vaultService.isInVault('test-set-042', 'pokemon')).toBe(false);
    localStorage.clear();
  });

  it('keeps each game apart and clears only the game asked for', () => {
    const { collection } = guestCollection();
    collection.add([pull('draw-a'), { ...pull('draw-b'), game: 'onepiece' }]);
    expect(collection.list('pokemon')).toHaveLength(1);
    expect(collection.list('onepiece')).toHaveLength(1);
    collection.clear('pokemon');
    expect(collection.list('pokemon')).toHaveLength(0);
    expect(collection.list('onepiece')).toHaveLength(1);
  });

  it('removes one pull and tells subscribers', () => {
    const { collection } = guestCollection();
    const listener = vi.fn();
    const unsubscribe = collection.subscribe(listener);
    collection.add([pull('draw-a'), pull('draw-b')]);
    collection.remove(simulatedPullKey({ drawId: 'draw-a', cardId: 'test-set-042' }));
    expect(collection.list('pokemon').map((entry) => entry.drawId)).toEqual(['draw-b']);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    collection.clear('pokemon');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('counts a pull with no price as unpriced instead of worth zero', () => {
    const entries: SimulatedPull[] = [
      { ...pull('draw-a', 3125), key: 'a' },
      { ...pull('draw-b'), valueCents: null, key: 'b' },
    ];
    expect(simulatedTotals(entries)).toEqual({ cards: 2, valueCents: 3125, unpriced: 1 });
    expect(simulatedTotals([])).toEqual({ cards: 0, valueCents: 0, unpriced: 0 });
  });

  it('reports a refused save instead of pretending it worked', () => {
    const collection = new SimulatedCollection({
      storage: () => ({
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      }),
      account: () => null,
    });
    expect(collection.add([pull('draw-a')])).toBe(0);
  });

  it('sends a signed-in account a copy through the simulated endpoint only', async () => {
    const storage = memoryStorage();
    const requests: Array<{ path: string; method?: string }> = [];
    const collection = new SimulatedCollection({
      storage: () => storage,
      account: () => (path, init) => {
        requests.push({ path, method: init.method });
        return Promise.resolve({ ok: true, json: async () => ({ pulls: [] }) } as Response);
      },
    });
    collection.add([pull('draw-a')]);
    await collection.refreshFromAccount('pokemon');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((request) => request.path.startsWith('/api/packs/simulated'))).toBe(true);
  });
});
