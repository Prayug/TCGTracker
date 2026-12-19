import { useEffect, useState } from 'react';
import type { VaultGame, VaultLot } from '@tcgtracker/shared';
import { VAULT_UPDATED_EVENT, vaultClient } from '../vault/sync';

/** The device's vault lots for one game, re-read whenever the vault changes. */
export function useVaultLots(game: VaultGame): VaultLot[] {
  const [lots, setLots] = useState<VaultLot[]>(() => vaultClient.getLots(game));
  useEffect(() => {
    const read = () => setLots(vaultClient.getLots(game));
    read();
    window.addEventListener(VAULT_UPDATED_EVENT, read);
    return () => window.removeEventListener(VAULT_UPDATED_EVENT, read);
  }, [game]);
  return lots;
}
