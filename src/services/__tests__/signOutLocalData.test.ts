import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Signing out on a shared device: local-only data tied to the signed-in
 * collector (show table, grading queue, saved-from-grading marks, simulated
 * pulls, trade drafts) gives way to the guest's own copy, or to nothing.
 */

const session = { user: null as null | { id: number } };
vi.mock('../authService', () => ({
  authService: { getUser: () => session.user, getToken: () => null },
}));
vi.mock('../vaultSyncService', () => ({ syncVaultOnLogin: vi.fn(async () => {}) }));
vi.mock('../../features/vault/sync', () => ({
  vaultClient: { ensureProjection: vi.fn() },
  VaultLocalError: class extends Error {},
}));
vi.mock('../watchlistSyncService', () => ({ syncWatchlistsOnLogin: vi.fn(async () => 'skipped') }));
vi.mock('../alertService', () => ({
  alertServiceFrontend: { getAlerts: vi.fn(async () => []), createAlert: vi.fn() },
}));
vi.mock('../priceTrackingService', () => ({
  priceTrackingService: { getAlerts: () => [], replaceTrackedFromRemote: vi.fn() },
}));

import { handleLogoutLocalData, saveGuestSnapshot } from '../userDataSyncService';

const PRIVATE_KEYS = [
  'tcg.show.table.v1',
  'tcg_psa_submission_queue',
  'tcg_grade_saved_to_vault_v1',
  'tcg_simulated_collection_v1',
  'tcg_trade_draft_pokemon',
  'tcg_trade_draft_onepiece',
];

beforeEach(() => {
  localStorage.clear();
  session.user = null;
});

describe('sign-out on a shared device', () => {
  it('puts back the guest copy of local-only collector data', () => {
    localStorage.setItem('tcg.show.table.v1', '{"budget":"guest"}');
    saveGuestSnapshot();

    session.user = { id: 7 };
    for (const key of PRIVATE_KEYS) localStorage.setItem(key, `{"owner":"account 7"}`);

    session.user = null;
    handleLogoutLocalData();
    expect(localStorage.getItem('tcg.show.table.v1')).toBe('{"budget":"guest"}');
    for (const key of PRIVATE_KEYS.slice(1)) expect(localStorage.getItem(key)).toBeNull();
  });

  it('with no guest copy, leaves none of the account’s local-only data behind', () => {
    session.user = { id: 7 };
    for (const key of PRIVATE_KEYS) localStorage.setItem(key, `{"owner":"account 7"}`);

    session.user = null;
    handleLogoutLocalData();
    for (const key of PRIVATE_KEYS) expect(localStorage.getItem(key)).toBeNull();
  });
});
