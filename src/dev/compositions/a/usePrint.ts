import { useEffect, useMemo, useRef, useState } from 'react';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import { pokemonApi } from '../../../services/pokemonApi';
import { onePieceApi } from '../../../services/onepieceApi';
import { PriceHistoryApi } from '../../../services/priceHistoryApi';
import {
  finishOptions,
  isOnePieceCardLike,
  type AnyCard,
  type FinishOption,
} from '../../../features/card-research/useCardResearch';
import { env } from '../../../config/env';
import { normalizeVariantKey } from '../../../utils/normalizeVariantKey';
import {
  markCatalogRead,
  observedOnly,
  toCents,
  type Excluded,
  type FeedRow,
  type Observation,
} from './model';

export type { AnyCard, FinishOption };

/** One Piece catalog ids are `SET::IMAGE_ID::NAME`; the card number leads the image id. */
export function onePieceNumber(id: string): string | null {
  const middle = id.includes('::') ? id.split('::')[1] : id;
  const match = /^([A-Z]{1,4}\d{0,2}-\d{3})/i.exec(middle ?? '');
  return match ? match[1].toUpperCase() : null;
}

interface PrintState {
  id: string;
  card: AnyCard | null;
  /** Other prints that share this card's number (One Piece) or name (Pokémon). */
  siblings: AnyCard[];
  cardStatus: 'loading' | 'ready' | 'missing';
  history: Observation[];
  historyStatus: 'loading' | 'ready';
  /** What the feed returned that is not an observation, and so is not in `history`. */
  excluded: Excluded;
}

const NOTHING_EXCLUDED: Excluded = { carriedRows: 0, silentDays: 0 };

function initial(id: string, seed: AnyCard | null | undefined): PrintState {
  const card = seed && seed.id === id ? seed : null;
  return {
    id,
    card,
    siblings: [],
    cardStatus: card ? 'ready' : 'loading',
    history: [],
    historyStatus: 'loading',
    excluded: NOTHING_EXCLUDED,
  };
}

type HistoryRow = FeedRow & { price: number; source: string; subTypeName?: string };

/**
 * The Pokémon series for one finish. This reads the same endpoint, with the
 * same parameters, as PriceHistoryApi and hands the rows to its formatter; the
 * one difference is that rows a feed carried forward are set aside first,
 * because the service's return shape has no place for that flag.
 */
async function loadPokemonSeries(
  card: PokemonCard,
  finish: string
): Promise<{ history: Observation[]; excluded: Excluded }> {
  const variant = normalizeVariantKey(finish);
  const params = new URLSearchParams({
    cardName: card.name,
    setName: card.set.name,
    setId: card.set.id,
    cardId: card.id,
  });
  if (variant) params.append('variant', variant);
  if (card.number) params.append('cardNumber', card.number);
  if (card.rarity) params.append('rarity', card.rarity);
  if (card.tcgplayer?.productId) params.append('productId', String(card.tcgplayer.productId));
  const response = await fetch(`${env.apiUrl}/api/prices/history?${params}`);
  if (!response.ok) return { history: [], excluded: NOTHING_EXCLUDED };
  const body = (await response.json()) as { priceHistory?: HistoryRow[] };
  const { rows, excluded } = observedOnly(
    Array.isArray(body.priceHistory) ? body.priceHistory : []
  );
  return { history: PriceHistoryApi.formatPriceHistory(rows, variant), excluded };
}

async function loadOnePiece(id: string): Promise<{ card: AnyCard | null; siblings: AnyCard[] }> {
  const number = onePieceNumber(id);
  if (!number) return { card: await onePieceApi.getCardById(id), siblings: [] };
  // One search by number returns the exact print and every print that shares the number.
  const prints = (await onePieceApi.searchCards(number)).filter((c) => c.number === number);
  const card =
    prints.find((c) => c.id === id) ??
    (id.includes('::') ? null : (prints.find((c) => c.cardImageId === number) ?? prints[0])) ??
    null;
  return { card, siblings: prints };
}

/**
 * One exact print and its observed price series, through the app's own
 * services. The card and the series load independently: a slow or empty
 * series never holds the plate back, and nothing is synthesised when it is
 * empty. Pass `seed` when the caller already holds the card (a search result).
 */
export function usePrint(
  id: string | null,
  opts: {
    seed?: AnyCard | null;
    finish?: string | null;
    withSiblings?: boolean;
    /** Skip the price series (index rows only need the print). */
    history?: boolean;
    /** The caller's one reading of the clock. */
    now?: Date;
  } = {}
) {
  const { seed, withSiblings = false, history: wantHistory = true, now } = opts;
  const isOP =
    Boolean(id?.includes('::')) ||
    isOnePieceCardLike(seed && seed.id === id ? seed : null, id ?? undefined);
  const [state, setState] = useState<PrintState>(() => initial(id ?? '', seed));
  if (state.id !== (id ?? '')) setState(initial(id ?? '', seed));

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const seeded = seed && seed.id === id ? seed : null;
    if (seeded && !withSiblings) return;
    const run = async () => {
      try {
        if (isOP) {
          const { card, siblings } = await loadOnePiece(id);
          return { card: card ?? seeded, siblings };
        }
        const card = seeded ?? (await pokemonApi.getCardById(id));
        if (cancelled || !card) return { card, siblings: [] };
        // The plate must not wait for the neighbouring prints.
        setState((s) => (s.id === id ? { ...s, card, cardStatus: 'ready' } : s));
        if (!withSiblings) return { card, siblings: [] };
        const named = await pokemonApi.searchCards(card.name, undefined, 24).catch(() => []);
        const wanted = card.name.trim().toLowerCase();
        return {
          card,
          siblings: named.filter((c) => c.name.trim().toLowerCase() === wanted),
        };
      } catch {
        return { card: seeded, siblings: [] };
      }
    };
    void run().then(({ card, siblings }) => {
      if (cancelled) return;
      setState((s) =>
        s.id === id
          ? {
              ...s,
              card: card ?? s.card,
              siblings,
              cardStatus: (card ?? s.card) ? 'ready' : 'missing',
            }
          : s
      );
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed only shortcuts the first load
  }, [id, isOP, withSiblings]);

  const card = state.card;
  const finishes = useMemo(() => finishOptions(card, isOP), [card, isOP]);
  const finish = useMemo(() => {
    if (isOP || !card) return finishes[0]?.key ?? 'normal';
    const wanted = opts.finish ?? (card as PokemonCard).preferredVariant;
    const match = wanted
      ? finishes.find((f) => f.key.toLowerCase() === wanted.toLowerCase())
      : undefined;
    if (match) return match.key;
    return [...finishes].sort((a, b) => (b.market ?? 0) - (a.market ?? 0))[0]?.key ?? 'normal';
  }, [card, finishes, isOP, opts.finish]);

  const request = useRef(0);
  useEffect(() => {
    if (!card || !wantHistory) return;
    const req = ++request.current;
    setState((s) =>
      s.card?.id === card.id
        ? { ...s, history: [], historyStatus: 'loading', excluded: NOTHING_EXCLUDED }
        : s
    );
    const load: Promise<{ history: Observation[]; excluded: Excluded }> = isOP
      ? onePieceApi
          .getPriceHistory(card.id, (card as OnePieceCard).marketPrice)
          .then((rows: Observation[]) => {
            const price = (card as OnePieceCard).marketPrice;
            const catalogCents = price && price > 0 ? toCents(price) : null;
            return {
              history: now ? markCatalogRead(rows, catalogCents, now) : rows,
              excluded: NOTHING_EXCLUDED,
            };
          })
      : loadPokemonSeries(card as PokemonCard, finish);
    load
      .catch(() => ({ history: [] as Observation[], excluded: NOTHING_EXCLUDED }))
      .then(({ history, excluded }) => {
        if (req !== request.current) return;
        setState((s) =>
          s.card?.id === card.id
            ? {
                ...s,
                history: Array.isArray(history) ? history : [],
                historyStatus: 'ready',
                excluded,
              }
            : s
        );
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the print, not the object
  }, [card?.id, finish, isOP, wantHistory]);

  return { ...state, isOP, finishes, finish };
}
