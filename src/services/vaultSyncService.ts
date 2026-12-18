import { VaultCard } from '../types/pokemon';
import { authService } from './authService';
import { vaultClient } from '../features/vault/sync';

/**
 * Called after sign-in. Sends this device's pending changes for the account,
 * pulls what changed on the server and merges it lot by lot. Local lots are
 * never replaced because the account has rows, and a guest vault is never
 * merged into an account that already holds lots without the collector's
 * decision (see `vaultClient.guestImportPreview`).
 */
export async function syncVaultOnLogin(): Promise<void> {
  if (!authService.getUser()) return;
  vaultClient.ensureProjection();
  const status = await vaultClient.sync();
  if (status.lastError) throw new Error(status.lastError);
}

/**
 * Kept for callers that used to push a whole array. The array is ignored: a
 * list of cards can be one game's holdings, so it can never mean "this is the
 * whole vault". Changes reach the server as the operations recorded by
 * `vaultService` / `vaultClient`.
 */
export async function syncVaultToServer(_cards?: VaultCard[]): Promise<void> {
  if (!authService.getUser()) return;
  await vaultClient.sync();
}
