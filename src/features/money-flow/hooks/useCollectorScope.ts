import { useEffect, useState } from 'react';
import { vaultService } from '../../../services/vaultService';
import { cardWishlistService } from '../../../services/cardWishlistService';
import type { ScopeSets } from '../lib/overview';

type Game = 'pokemon' | 'onepiece';

function read(game: Game): ScopeSets {
  const vault = vaultService.getVaultCards(game).filter((v) => v.quantity > 0);
  const owned = new Set(vault.map((v) => v.card.id));
  const startedSets = new Set(
    vault.map((v) => v.card.set?.id).filter((id): id is string => Boolean(id))
  );
  const wanted = new Set(cardWishlistService.getItems(game).map((item) => item.card.id));
  return { owned, wanted, startedSets };
}

/** The collector's cards, wants and started sets for one game, kept current as they change. */
export function useCollectorScope(game: Game): ScopeSets {
  const [sets, setSets] = useState<ScopeSets>(() => read(game));
  useEffect(() => {
    const refresh = () => setSets(read(game));
    refresh();
    window.addEventListener('tcg:vault-updated', refresh);
    window.addEventListener('tcg:wishlist-updated', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('tcg:vault-updated', refresh);
      window.removeEventListener('tcg:wishlist-updated', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [game]);
  return sets;
}
