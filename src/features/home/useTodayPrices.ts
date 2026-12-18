import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GameType } from '../../contexts/GameContext';
import { fetchCardQuotes } from '../../features/card-research/quote';
import { cardWishlistService } from '../../services/cardWishlistService';
import type { PokemonCard, VaultCard } from '../../types/pokemon';
import {
  centsByPrint,
  printKey,
  uniquePrints,
  type PricedPrint,
  type TargetWatch,
} from './homeModel';

/** The batch quote endpoint takes at most this many cards per request. */
const BATCH = 100;

/** The exact print a holding is priced as: its recorded finish (Pokémon); One Piece takes none. */
export function holdingPrint(h: VaultCard): PricedPrint {
  if ((h.game ?? 'pokemon') !== 'pokemon') return { cardId: h.card.id, finish: null };
  const recorded = (h as VaultCard & { variant?: string | null }).variant;
  return { cardId: h.card.id, finish: recorded || h.card.preferredVariant || null };
}

/** Wanted prints with a buy target in this game; follows wishlist edits. */
export function useTargetWatches(game: GameType): TargetWatch[] {
  const read = useCallback(
    (): TargetWatch[] =>
      cardWishlistService
        .getItems(game)
        .filter((item) => item.targetPrice != null && item.targetPrice > 0)
        .map((item) => ({
          id: item.id,
          cardId: item.card.id,
          finish: game === 'pokemon' ? ((item.card as PokemonCard).preferredVariant ?? null) : null,
          name: item.card.name,
          targetCents: Math.round((item.targetPrice as number) * 100),
        })),
    [game]
  );
  const [state, setState] = useState(() => ({ game, watches: read() }));
  useEffect(() => {
    const sync = () => setState({ game, watches: read() });
    sync();
    window.addEventListener('tcg:wishlist-updated', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('tcg:wishlist-updated', sync);
      window.removeEventListener('storage', sync);
    };
  }, [game, read]);
  return state.game === game ? state.watches : read();
}

export type TodayPrices =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; cents: Map<string, number | null> }
  | { status: 'failed' };

/**
 * Today's unit price, in integer cents, for each print from the shared quote
 * contract (the same numbers the card page shows). The answer is masked to
 * the game and prints it was asked for: a late answer for another game or
 * another list reads as loading. A failure is reported, never turned into
 * unknown prices.
 */
export function useTodayPrices(
  game: GameType,
  prints: PricedPrint[]
): TodayPrices & { retry: () => void } {
  const asked = useMemo(() => uniquePrints(prints), [prints]);
  // The key names the game and every print asked for; the ref carries the list
  // itself so an equal list with a new identity does not ask again.
  const key = `${game}:${asked.map(printKey).join(',')}`;
  const askedRef = useRef(asked);
  askedRef.current = asked;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; value: TodayPrices } | null>(null);

  useEffect(() => {
    const list = askedRef.current;
    if (list.length === 0) return undefined;
    const controller = new AbortController();
    let alive = true;
    setState({ key, value: { status: 'loading' } });
    (async () => {
      const cents = new Map<string, number | null>();
      for (let i = 0; i < list.length; i += BATCH) {
        const chunk = list.slice(i, i + BATCH);
        const answers = await fetchCardQuotes(
          chunk.map((p) => ({ cardId: p.cardId, game, finish: p.finish })),
          { signal: controller.signal }
        );
        for (const [k, v] of centsByPrint(chunk, answers)) cents.set(k, v);
      }
      return cents;
    })().then(
      (cents) => alive && setState({ key, value: { status: 'ready', cents } }),
      () => alive && setState({ key, value: { status: 'failed' } })
    );
    return () => {
      alive = false;
      controller.abort();
    };
  }, [key, game, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (asked.length === 0) return { status: 'idle', retry };
  return { ...(state && state.key === key ? state.value : { status: 'loading' }), retry };
}
