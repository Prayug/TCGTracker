/**
 * vaultService on the lot store: the calls existing screens make are named
 * operations on named lots, in the right game, and never a replace-all.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendVaultMutations, fetchVaultLots, user } = vi.hoisted(() => ({
  sendVaultMutations: vi.fn(),
  fetchVaultLots: vi.fn(),
  user: { current: null as { id: number } | null },
}));

vi.mock('../portfolioApiService', () => ({ sendVaultMutations, fetchVaultLots }));
vi.mock('../authService', () => ({ authService: { getUser: () => user.current } }));

import { vaultService } from '../vaultService';
import { syncVaultToServer } from '../vaultSyncService';
import { vaultClient } from '../../features/vault/sync';
import { clearLocalUserData } from '../userDataSyncService';
import { costStatus } from '../../utils/vaultCost';
import type { PokemonCard } from '../../types/pokemon';

const umbreon = {
  id: 'swsh7-215',
  name: 'Umbreon VMAX',
  images: { small: 'x.png', large: 'x.png' },
} as unknown as PokemonCard;
const luffy = {
  id: 'OP05-119',
  name: 'Monkey.D.Luffy',
  images: { small: 'y.png', large: 'y.png' },
} as unknown as PokemonCard;

describe('vaultService on lots', () => {
  beforeEach(() => {
    localStorage.clear();
    user.current = null;
    sendVaultMutations.mockReset().mockRejectedValue(new Error('offline'));
    fetchVaultLots.mockReset().mockRejectedValue(new Error('offline'));
  });

  it('keeps two purchases apart and the three cost states distinct', () => {
    const first = vaultService.addToVault(umbreon, 40, 1, 'near-mint');
    const second = vaultService.addToVault(umbreon, 55, 1, 'near-mint');
    const gift = vaultService.addToVault(umbreon, 0, 1, 'near-mint');
    const unknown = vaultService.addToVault(umbreon, null, 1, 'near-mint');
    const cards = vaultService.getVaultCards('pokemon');
    expect(cards.map((c) => c.id)).toEqual([first.id, second.id, gift.id, unknown.id]);
    expect(cards.map((c) => c.purchasePrice)).toEqual([40, 55, 0, 0]);
    expect(vaultClient.getLots().map((l) => l.cost)).toEqual([
      { state: 'known', unitCents: 4000 },
      { state: 'known', unitCents: 5500 },
      vaultClient.getLot(gift.id)?.cost,
      { state: 'unknown' },
    ]);
    expect(costStatus(cards[3])).toBe('unknown');
    expect(costStatus(cards[2])).toBe(costStatus(gift));
  });

  it('getVaultStats never fills an unknown cost in at market (brief: $40, $0 gift, unknown at $60)', () => {
    const marked = {
      ...umbreon,
      tcgplayer: { prices: { holofoil: { market: 60 } } },
    } as unknown as PokemonCard;
    vaultService.addToVault(marked, 40, 1, 'near-mint');
    vaultService.addToVault(marked, 0, 1, 'near-mint');
    vaultService.addToVault(marked, null, 1, 'near-mint');
    const stats = vaultService.getVaultStats('pokemon');
    expect(stats.currentValue).toBe(180);
    expect(stats.totalValue).toBe(40); // what was really paid, not $40 + $0 + $60
    expect(stats.profit).toBe(80); // $120 comparable market - $40 known basis
    expect(stats.profitPercentage).toBe(200);
    expect(stats.assumedCostCount).toBe(1);
  });

  it('editing or removing a Pokemon holding leaves One Piece alone, with or without a game argument', () => {
    const p = vaultService.addToVault(umbreon, 40, 2, 'raw', 'note', 'pokemon');
    const o = vaultService.addToVault(luffy, 3, 4, 'raw', undefined, 'onepiece');
    vaultService.updateVaultCard(p.id, { notes: 'edited' }, 'pokemon');
    expect(vaultService.getVaultCards('onepiece')).toHaveLength(1);
    expect(vaultService.getVaultCards('pokemon')[0]).toMatchObject({
      notes: 'edited',
      quantity: 2,
    });

    vaultService.replaceVaultCards([], 'onepiece');
    vaultService.replaceVaultCards(vaultService.getVaultCards('pokemon'), 'pokemon');
    expect(vaultService.getVaultCards('onepiece').map((c) => c.id)).toEqual([o.id]);

    const cleared = vaultService.clearVault('pokemon');
    expect(vaultService.getVaultCards('pokemon')).toHaveLength(0);
    expect(vaultService.getVaultCards('onepiece')).toHaveLength(1);
    // Clearing is a tombstone on each lot and can be undone as one change.
    expect(vaultClient.getLot(p.id)?.deletedAt).not.toBeNull();
    vaultClient.undo(cleared as string);
    expect(vaultService.getVaultCards('pokemon').map((c) => c.id)).toEqual([p.id]);

    vaultService.removeFromVault(o.id, 'onepiece');
    expect(vaultService.getVaultCards('onepiece')).toHaveLength(0);
    expect(vaultService.getVaultCards('pokemon')).toHaveLength(1);
  });

  it('syncVaultToServer with one game or an empty list sends operations, never a snapshot', async () => {
    user.current = { id: 7 };
    const p = vaultService.addToVault(umbreon, 40, 1, 'raw', undefined, 'pokemon');
    vaultService.addToVault(luffy, 3, 1, 'raw', undefined, 'onepiece');
    await syncVaultToServer(vaultService.getVaultCards('pokemon'));
    await syncVaultToServer([]);
    const sent = sendVaultMutations.mock.calls.flatMap((call) => call[0].mutations);
    expect(sent.length).toBeGreaterThan(0);
    const ops = sent.flatMap((m: { ops: Array<{ type: string }> }) => m.ops);
    expect(ops.every((op: { type: string }) => op.type === 'lot.create')).toBe(true);
    // Offline: both adds are still queued, in order, and both games are still held.
    expect(vaultClient.getOutbox().map((m) => m.seq)).toEqual([1, 2]);
    expect(vaultClient.getOutbox()[0].ops[0]).toMatchObject({
      lot: { lotId: p.id, game: 'pokemon' },
    });
    expect(vaultService.getVaultCards('onepiece')).toHaveLength(1);
  });

  it('clearing local user data on an account switch does not lose unsent changes', () => {
    user.current = { id: 7 };
    const p = vaultService.addToVault(umbreon, 40, 1, 'raw', undefined, 'pokemon');
    clearLocalUserData();
    expect(vaultService.getVaultCards('pokemon').map((c) => c.id)).toEqual([p.id]);
    user.current = { id: 8 };
    expect(vaultService.getVaultCards('pokemon')).toEqual([]);
    user.current = { id: 7 };
    expect(vaultService.getVaultCards('pokemon').map((c) => c.id)).toEqual([p.id]);
    expect(vaultClient.getOutbox()).toHaveLength(1);
  });
});
