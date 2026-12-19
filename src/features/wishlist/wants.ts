import { useEffect, useMemo, useState } from 'react';
import { cardWishlistService, type WantCurrency } from '../../services/cardWishlistService';
import { getCardQuote } from '../../utils/cardPrice';
import { targetFor, toWant, type Want } from './wantModel';

/** Fired on window whenever the stored wishlist changes. */
export const WISHLIST_UPDATED_EVENT = 'tcg:wishlist-updated';

type Game = 'pokemon' | 'onepiece';

/** The price on the stored card record for the want's own finish, for legacy entries. */
function snapshotCents(item: Parameters<typeof toWant>[0]): number | null {
  return getCardQuote(item.card, item.finish ?? null).cents;
}

/**
 * Every want for one game (both when omitted). Acquired wants are history and
 * are left out unless asked for.
 */
export function listWants(game?: Game, options: { includeAcquired?: boolean } = {}): Want[] {
  const games: Game[] = game ? [game] : ['pokemon', 'onepiece'];
  const wants = games.flatMap((g) =>
    cardWishlistService.getItems(g).map((item) => toWant(item, snapshotCents(item)))
  );
  return options.includeAcquired ? wants : wants.filter((w) => !w.acquired);
}

export interface WantTarget {
  wantId: string;
  /** Integer minor units in `currency`; null when the want has no target yet. */
  cents: number | null;
  currency: WantCurrency;
  priority: Want['priority'];
  condition: Want['condition'];
  /** The finish the want names; null when it applies to any finish of the card. */
  finish: string | null;
}

/**
 * The saved target for an exact print, for Home, Deals, Card Show Mode and
 * card research. A want for that finish wins over a want that never named a
 * finish; null when the collector does not want this print.
 */
export function getWantTarget(print: {
  cardId: string;
  game: Game;
  finish?: string | null;
}): WantTarget | null {
  const want = targetFor(listWants(print.game), print);
  if (!want) return null;
  return {
    wantId: want.id,
    cents: want.target?.cents ?? null,
    currency: want.target?.currency ?? 'USD',
    priority: want.priority,
    condition: want.condition,
    finish: want.finish,
  };
}

function useWishlistVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    const onStorage = (e: StorageEvent) => {
      if (e.key == null || e.key.startsWith('tcg_card_wishlist_')) bump();
    };
    window.addEventListener(WISHLIST_UPDATED_EVENT, bump);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(WISHLIST_UPDATED_EVENT, bump);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return version;
}

/** Live list of wants; re-reads when the wishlist changes here or in another tab. */
export function useWants(game?: Game, options: { includeAcquired?: boolean } = {}): Want[] {
  const version = useWishlistVersion();
  const includeAcquired = options.includeAcquired ?? false;
  // Derived in render, not copied into state by an effect: after a game switch
  // the very next render already reads the new game's wants.
  return useMemo(() => {
    void version; // bumped whenever storage changes: re-read
    return listWants(game, { includeAcquired });
  }, [game, includeAcquired, version]);
}

/** Live saved target for one exact print (see `getWantTarget`). */
export function useWantTarget(
  print: { cardId: string; game: Game; finish?: string | null } | null
): WantTarget | null {
  const version = useWishlistVersion();
  const cardId = print?.cardId ?? null;
  const game = print?.game ?? 'pokemon';
  const finish = print?.finish ?? null;
  // Derived in render: switching print or finish never shows the previous
  // print's target for a frame.
  return useMemo(() => {
    void version; // bumped whenever storage changes: re-read
    return cardId ? getWantTarget({ cardId, game, finish }) : null;
  }, [cardId, game, finish, version]);
}
