/**
 * The sync panel as a collector meets it: signed out, and signed in to an
 * account that already holds lots while cards saved earlier wait on the device.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { VaultLot, VaultLotListResponse } from '@tcgtracker/shared';

const { sendVaultMutations, fetchVaultLots, user } = vi.hoisted(() => ({
  sendVaultMutations: vi.fn(),
  fetchVaultLots: vi.fn(),
  user: { current: null as { id: number } | null },
}));

vi.mock('../../../../services/portfolioApiService', () => ({ sendVaultMutations, fetchVaultLots }));
vi.mock('../../../../services/authService', () => ({
  authService: { getUser: () => user.current },
}));

import { vaultClient } from '../index';
import { VaultSyncPanel } from '../VaultSyncPanel';

const card = { id: 'swsh7-215', name: 'Umbreon VMAX' };
const guestLot = (lotId: string, game: 'pokemon' | 'onepiece') => ({
  lotId,
  game,
  cardId: game === 'pokemon' ? card.id : 'OP05-119',
  cardName: game === 'pokemon' ? card.name : 'Monkey.D.Luffy',
  condition: 'near-mint',
  quantity: 1,
  cost: { state: 'unknown' as const },
});

describe('VaultSyncPanel', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    user.current = null;
    sendVaultMutations.mockReset().mockRejectedValue(new Error('offline'));
    fetchVaultLots.mockReset().mockRejectedValue(new Error('offline'));
  });

  it('tells a guest the vault is on this device only and offers the export', () => {
    render(<VaultSyncPanel />);
    expect(screen.getByRole('status').textContent).toContain('Saved on this device only');
    expect(screen.getByRole('button', { name: 'Export everything' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Merge into my account' })).toBeNull();
  });

  it('shows the per-game preview before merging into an account that already has lots', async () => {
    vaultClient.addLot(guestLot('g-poke', 'pokemon'));
    vaultClient.addLot(guestLot('g-op', 'onepiece'));
    const accountLot = { ...vaultClient.getLot('g-poke'), lotId: 'acct-1', version: 1 } as VaultLot;

    user.current = { id: 7 };
    const page: VaultLotListResponse = {
      epoch: 'e1',
      version: 1,
      resyncRequired: false,
      lots: [accountLot],
      nextCursor: null,
    };
    fetchVaultLots.mockResolvedValue(page);

    render(<VaultSyncPanel />);
    const merge = await screen.findByRole('button', { name: 'Merge into my account' });
    await waitFor(() => expect((merge as HTMLButtonElement).disabled).toBe(false));

    const rows = screen.getAllByRole('row');
    expect(
      within(rows[1])
        .getAllByRole('cell')
        .map((c) => c.textContent)
    ).toEqual(['1', '0', '0']);
    expect(
      within(rows[2])
        .getAllByRole('cell')
        .map((c) => c.textContent)
    ).toEqual(['1', '0', '0']);
    // Nothing is merged or sent until the collector decides.
    expect(sendVaultMutations).not.toHaveBeenCalled();
    expect(vaultClient.getLots().map((l) => l.lotId)).toEqual(['acct-1']);

    fireEvent.click(merge);
    await waitFor(() =>
      expect(
        vaultClient
          .getLots()
          .map((l) => l.lotId)
          .sort()
      ).toEqual(['acct-1', 'g-op', 'g-poke'])
    );
    expect(screen.queryByRole('button', { name: 'Merge into my account' })).toBeNull();
    expect(vaultClient.snapshots().some((s) => s.reason === 'pre_merge')).toBe(true);
  });

  it('asks before adding lots that only this device holds', async () => {
    const entry = (id: string, cardId: string) => ({
      id,
      card: { ...card, id: cardId },
      purchasePrice: 5,
      quantity: 1,
      condition: 'near-mint',
      purchaseDate: '2025-01-02',
      game: 'pokemon',
    });
    user.current = { id: 8 };
    localStorage.setItem(
      'tcg_vault_cards_pokemon',
      JSON.stringify([entry('d1', 'sv3-1'), entry('d2', 'sv3-2')])
    );
    localStorage.setItem('tcg_vault_synced', '1');
    fetchVaultLots.mockResolvedValue({
      epoch: 'e1',
      version: 1,
      resyncRequired: false,
      lots: [],
      nextCursor: null,
    });

    render(<VaultSyncPanel />);
    const leaveOut = await screen.findByRole('button', { name: 'Leave all 2 out' });
    expect(screen.getByRole('button', { name: 'Add all 2 to my account' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add to my account' })).toHaveLength(2);
    expect(sendVaultMutations).not.toHaveBeenCalled();

    fireEvent.click(leaveOut);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Leave/ })).toBeNull());
    expect(sendVaultMutations).not.toHaveBeenCalled();
    expect(vaultClient.getLots()).toEqual([]);
  });
});
