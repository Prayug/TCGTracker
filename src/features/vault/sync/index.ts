/**
 * The vault client other features should use.
 *
 *   import { vaultClient } from '../features/vault/sync';
 *   const { mutationId } = vaultClient.applyTransaction({ kind: 'bundle', label, ops });
 *   vaultClient.undo(mutationId);
 */
import { authService } from '../../../services/authService';
import { fetchVaultLots, sendVaultMutations } from '../../../services/portfolioApiService';
import { VaultClient } from './vaultClient';
import type { VaultStorage } from './vaultClient';

export * from './vaultClient';

/** Fired on `window` whenever local vault state, sync status or conflicts change. */
export const VAULT_UPDATED_EVENT = 'tcg:vault-updated';

const memory = new Map<string, string>();
const fallbackStorage: VaultStorage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

function browserStorage(): VaultStorage {
  return {
    getItem: (key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return fallbackStorage.getItem(key);
      }
    },
    setItem: (key, value) => localStorage.setItem(key, value),
    removeItem: (key) => {
      try {
        localStorage.removeItem(key);
      } catch {
        fallbackStorage.removeItem(key);
      }
    },
  };
}

export const vaultClient = new VaultClient({
  storage: browserStorage(),
  api: {
    sendMutations: (request) => sendVaultMutations(request),
    fetchLots: (query) => fetchVaultLots(query),
  },
  getAccountId: () => authService.getUser()?.id ?? null,
  onChange: () => {
    if (typeof window === 'undefined') return;
    queueMicrotask(() => window.dispatchEvent(new CustomEvent(VAULT_UPDATED_EVENT)));
  },
});

let started = false;

/** Sync now and keep syncing when the device comes back online. Call once the app is up. */
export function startVaultSync(): void {
  if (typeof window === 'undefined') return;
  if (!started) {
    started = true;
    window.addEventListener('online', () => void vaultClient.sync());
    window.addEventListener('focus', () => void vaultClient.sync());
  }
  void vaultClient.sync();
}
