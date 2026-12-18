import { useEffect, useState } from 'react';
import { vaultClient, VAULT_UPDATED_EVENT } from '../../vault/sync';
import { vaultService } from '../../../services/vaultService';
import { cardWishlistService } from '../../../services/cardWishlistService';
import { printScopeKeys, type ScopeSets } from '../lib/overview';

type Game = 'pokemon' | 'onepiece';

function read(game: Game): ScopeSets {
  const vault = vaultService.getVaultCards(game).filter((v) => v.quantity > 0);
  const owned = new Set(vault.map((v) => v.card.id));
  const startedSets = new Set(
    vault.map((v) => v.card.set?.id).filter((id): id is string => Boolean(id))
  );
  // The lots name each copy's finish and grade, so My cards can match the exact print.
  const ownedPrints = new Set(
    vaultClient
      .getLots(game)
      .flatMap((lot) =>
        printScopeKeys({ cardId: lot.cardId, finish: lot.variant, grade: lot.grade })
      )
  );
  const wants = cardWishlistService.getItems(game).filter((item) => !item.acquired);
  const wanted = new Set(wants.map((item) => item.card.id));
  const wantedPrints = new Set(
    wants.flatMap((item) => printScopeKeys({ cardId: item.card.id, finish: item.finish ?? null }))
  );
  return { owned, wanted, startedSets, ownedPrints, wantedPrints };
}

/** The collector's cards, wants and started sets for one game, kept current as they change. */
export function useCollectorScope(game: Game): ScopeSets {
  const [sets, setSets] = useState<ScopeSets>(() => read(game));
  useEffect(() => {
    const refresh = () => setSets(read(game));
    refresh();
    window.addEventListener(VAULT_UPDATED_EVENT, refresh);
    window.addEventListener('tcg:wishlist-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(VAULT_UPDATED_EVENT, refresh);
      window.removeEventListener('tcg:wishlist-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [game]);
  return sets;
}
