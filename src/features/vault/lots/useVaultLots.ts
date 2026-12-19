import { useCallback, useEffect, useState } from 'react';
import type { VaultGame, VaultLot } from '@tcgtracker/shared';
import { VAULT_UPDATED_EVENT, vaultClient } from '../sync';

/** Every lot of one game for the active identity (sold ones included), kept live. */
export function useVaultLots(game: VaultGame): VaultLot[] {
  const read = useCallback(
    () => vaultClient.getAllLots().filter((l) => l.game === game && l.deletedAt === null),
    [game]
  );
  const [lots, setLots] = useState<VaultLot[]>(read);
  useEffect(() => {
    const refresh = () => setLots(read());
    refresh();
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith('tcg_vault')) refresh();
    };
    window.addEventListener(VAULT_UPDATED_EVENT, refresh);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VAULT_UPDATED_EVENT, refresh);
      window.removeEventListener('storage', onStorage);
    };
  }, [read]);
  return lots;
}
